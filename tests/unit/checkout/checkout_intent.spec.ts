import { test } from '@japa/runner'
import {
  canonicalJson,
  createIntentStore,
  GUEST_OWNER,
  INTENT_MAX_AGE_MS,
  intentSlot,
  sameBody,
  type IntentStorage,
} from '#shared/ui/checkout_intent'
import {
  clearIntentSlots,
  INTENT_SLOT_PREFIX,
  intentSlot as slotOf,
  slotOwner,
} from '#shared/ui/checkout_intent_slots'
import type { PlaceOrderBody } from '#shared/ui/checkout_review'

/*
 * T-UI-017 (the client part): the checkout intent (docs/08 §11.4 "The checkout
 * intent", rules 1 to 5; 06 §7.1, §7.2; 01 AC-FR-CHK-003-3, -4; R1-S part
 * 4g-ii). One `Idempotency-Key` for each thing the customer means to order,
 * kept in `sessionStorage`: the same body keeps its key while `ready`, a changed
 * body gets a new one, a `sent` intent is never re-keyed, `backToReady` keeps
 * the key, `clearIntent` removes it, an entry older than 72 hours is ignored,
 * an entry whose body has no total in whole paisa is not an intent (R1-S part
 * 4g-iii-a: the panel prints it), storage that throws never throws out of the
 * store, and two owners have two slots. The store is given a Map-based fake of `Storage`. The browser half of
 * the "Checking your order…" flow is the browser test of T-UI-017.
 */
class FakeStorage implements IntentStorage {
  data = new Map<string, string>()
  get length() {
    return this.data.size
  }
  key(index: number) {
    return [...this.data.keys()][index] ?? null
  }
  getItem(key: string) {
    return this.data.get(key) ?? null
  }
  setItem(key: string, value: string) {
    this.data.set(key, value)
  }
  removeItem(key: string) {
    this.data.delete(key)
  }
}

// A storage that refuses everything, as a browser with storage blocked does.
const blocked: IntentStorage = {
  get length(): number {
    throw new Error('blocked')
  },
  key(): string | null {
    throw new Error('blocked')
  },
  getItem(): string | null {
    throw new Error('blocked')
  },
  setItem() {
    throw new Error('blocked')
  },
  removeItem() {
    throw new Error('blocked')
  },
}

const ADDRESS_ID = '01929a70-aaaa-7bbb-8ccc-000000000001'

function body(total = 634800, customerNote?: string): PlaceOrderBody {
  return {
    address_id: ADDRESS_ID,
    payment_method: 'cod',
    expected_grand_total_minor: total,
    cart_version: 14,
    ...(customerNote === undefined ? {} : { customer_note: customerNote }),
  }
}

const guestBody = (): PlaceOrderBody => ({
  guest: { name: 'Sita Shrestha', phone: '+9779841234567', age_confirmed: true },
  address: {
    province_code: '3',
    district_code: '306',
    local_level_code: '30608',
    ward_no: 5,
    area_tole: 'Thamel',
  },
  payment_method: 'cod',
  expected_grand_total_minor: 634800,
  cart_version: 14,
})

// A store over `storage` whose keys are k1, k2, … and whose clock the test moves.
function made(storage: IntentStorage | null = new FakeStorage()) {
  let sequence = 0
  const clock = { time: 1_000_000 }
  const store = createIntentStore(storage, {
    now: () => clock.time,
    newKey: () => {
      sequence += 1
      return `k${sequence}`
    },
  })
  return { ...store, clock }
}

test.group('T-UI-017 the checkout intent: keys', () => {
  test('T-UI-017 the same body gets the same key [AC-FR-CHK-003-4, 08 §11.4 rule 1]', ({
    assert,
  }) => {
    const { intentFor } = made()
    const first = intentFor('u1', body())
    const again = intentFor('u1', body())
    assert.equal(first.key, 'k1')
    assert.equal(again.key, first.key)
    assert.equal(first.state, 'ready')
    assert.isNull(first.sent_at)
  })

  test('T-UI-017 a body that holds the same members in another order is the same body', ({
    assert,
  }) => {
    const { intentFor } = made()
    const first = intentFor('u1', body(634800, 'Ring twice'))
    const reordered: PlaceOrderBody = {
      customer_note: 'Ring twice',
      cart_version: 14,
      expected_grand_total_minor: 634800,
      payment_method: 'cod',
      address_id: ADDRESS_ID,
    }
    assert.equal(intentFor('u1', reordered).key, first.key)
    assert.isTrue(sameBody(body(), { ...body() }))
    assert.equal(
      canonicalJson({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: undefined } }),
      '{"a":{"d":[2,{"x":2,"y":1}]},"b":1}'
    )
  })

  test('T-UI-017 a changed body while ready gets a new key: a new total, a note, a guest body [AC-J05-06]', ({
    assert,
  }) => {
    const { intentFor } = made()
    const first = intentFor('u1', body(634800))
    const newTotal = intentFor('u1', body(654800))
    assert.notEqual(newTotal.key, first.key)
    const edited = intentFor('u1', body(654800, 'Ring twice'))
    assert.notEqual(edited.key, newTotal.key)
    // A guest's body is one of its own, and keeps its key while it does not change.
    const guest = intentFor(GUEST_OWNER, guestBody())
    assert.notEqual(guest.key, edited.key)
    assert.equal(intentFor(GUEST_OWNER, guestBody()).key, guest.key)
  })

  test('T-UI-017 a sent intent is never re-keyed, even for a new body [08 §11.4 rule 2]', ({
    assert,
  }) => {
    const { intentFor, markSent } = made()
    const ready = intentFor('u1', body(634800))
    const sent = markSent('u1', ready)
    assert.equal(sent.state, 'sent')
    assert.equal(sent.key, ready.key)
    const other = intentFor('u1', body(999900))
    assert.equal(other.key, ready.key)
    assert.equal(other.state, 'sent')
    // The frozen body is the one that was sent.
    assert.deepEqual(other.body, body(634800))
  })

  test('T-UI-017 marking sent stamps the first send and keeps that time through later sends', ({
    assert,
  }) => {
    const { intentFor, markSent, clock } = made()
    const ready = intentFor('u1', body())
    clock.time = 2_000_000
    const first = markSent('u1', ready)
    assert.equal(first.sent_at, 2_000_000)
    clock.time = 3_000_000
    assert.equal(markSent('u1', first).sent_at, 2_000_000)
  })

  test('T-UI-017 backToReady keeps the key, and an edit then re-keys it [08 §11.4 outcomes]', ({
    assert,
  }) => {
    const { intentFor, markSent, backToReady } = made()
    const sent = markSent('u1', intentFor('u1', body()))
    const back = backToReady('u1', sent)
    assert.equal(back.key, sent.key)
    assert.equal(back.state, 'ready')
    assert.isNull(back.sent_at)
    assert.equal(intentFor('u1', body()).key, sent.key)
    assert.notEqual(intentFor('u1', body(1)).key, sent.key)
  })

  test('T-UI-017 clearIntent removes the entry, so the next body gets a new key [08 §11.4 rule 3]', ({
    assert,
  }) => {
    const storage = new FakeStorage()
    const { intentFor, markSent, clearIntent, readIntent } = made(storage)
    const sent = markSent('u1', intentFor('u1', body()))
    assert.isNotNull(storage.getItem(intentSlot('u1')))
    clearIntent('u1')
    assert.isNull(storage.getItem(intentSlot('u1')))
    assert.isNull(readIntent('u1'))
    const next = intentFor('u1', body())
    assert.notEqual(next.key, sent.key)
    assert.equal(next.state, 'ready')
  })
})

test.group('T-UI-017 the checkout intent: storage', () => {
  test('T-UI-017 the slots are dn.checkout.intent.<user id> and dn.checkout.intent.guest', ({
    assert,
  }) => {
    const storage = new FakeStorage()
    const { intentFor } = made(storage)
    intentFor('u1', body())
    intentFor(GUEST_OWNER, guestBody())
    assert.sameMembers(
      [...storage.data.keys()],
      ['dn.checkout.intent.u1', 'dn.checkout.intent.guest']
    )
    const stored = JSON.parse(storage.getItem('dn.checkout.intent.u1')!)
    assert.deepEqual(stored, {
      key: 'k1',
      body: body(),
      state: 'ready',
      created_at: 1_000_000,
      sent_at: null,
    })
  })

  test('T-UI-017 two owners have two slots, and clearing one leaves the other', ({ assert }) => {
    const { intentFor, clearIntent, readIntent } = made()
    const user = intentFor('u1', body())
    const other = intentFor('u2', body())
    assert.notEqual(user.key, other.key)
    assert.equal(readIntent('u1')?.key, user.key)
    assert.equal(readIntent('u2')?.key, other.key)
    clearIntent('u1')
    assert.isNull(readIntent('u1'))
    assert.equal(readIntent('u2')?.key, other.key)
  })

  test('T-UI-017 a stored intent survives a reload: a new store over the same storage finds it', ({
    assert,
  }) => {
    const storage = new FakeStorage()
    const first = made(storage)
    const sent = first.markSent('u1', first.intentFor('u1', body()))
    const reloaded = made(storage)
    const found = reloaded.readIntent('u1')
    assert.equal(found?.key, sent.key)
    assert.equal(found?.state, 'sent')
    // A sent intent of an earlier page is still not re-keyed.
    assert.equal(reloaded.intentFor('u1', body(1)).key, sent.key)
  })

  test('T-UI-017 a guest intent keeps the name and place it was shown with, through sending, a reload and a changed note', ({
    assert,
  }) => {
    const storage = new FakeStorage()
    const first = made(storage)
    const shown = { name: 'Sita Shrestha', place: 'Thamel, Kathmandu, ward 5' }
    const ready = first.intentFor(GUEST_OWNER, guestBody(), shown)
    assert.deepEqual(ready.shown, shown)
    // The same body asked for again, with or without `shown`, is the stored intent as it was.
    assert.deepEqual(first.intentFor(GUEST_OWNER, guestBody()).shown, shown)
    const sent = first.markSent(GUEST_OWNER, ready)
    assert.deepEqual(sent.shown, shown)
    assert.deepEqual(first.backToReady(GUEST_OWNER, sent).shown, shown)
    const reloaded = made(storage)
    assert.deepEqual(reloaded.readIntent(GUEST_OWNER)?.shown, shown)
    // `shown` is not part of the body: a signed-in body has none, and the body's JSON has no such member.
    assert.notProperty(first.intentFor('u1', body()), 'shown')
    assert.notProperty(ready.body, 'shown')
    assert.notInclude(JSON.stringify(ready.body), '"shown"')
    // An entry whose `shown` is not a name and a place is not an intent.
    storage.setItem(intentSlot('u9'), JSON.stringify({ ...ready, shown: { name: 5, place: null } }))
    assert.isNull(reloaded.readIntent('u9'))
  })

  test('T-UI-017 an entry older than 72 hours is ignored, and dropped [A-32]', ({ assert }) => {
    const storage = new FakeStorage()
    const { intentFor, readIntent, clock } = made(storage)
    const old = intentFor('u1', body())
    clock.time += INTENT_MAX_AGE_MS - 1
    assert.equal(readIntent('u1')?.key, old.key)
    clock.time += 1
    assert.isNull(readIntent('u1'))
    assert.isNull(storage.getItem(intentSlot('u1')))
    // A new body then has a new key.
    assert.notEqual(intentFor('u1', body()).key, old.key)
  })

  test('T-UI-017 an old sent entry is ignored too, not frozen for ever', ({ assert }) => {
    const { intentFor, markSent, clock } = made()
    const sent = markSent('u1', intentFor('u1', body()))
    clock.time += INTENT_MAX_AGE_MS
    const next = intentFor('u1', body())
    assert.notEqual(next.key, sent.key)
    assert.equal(next.state, 'ready')
  })

  test('T-UI-017 an entry that is not an intent is ignored: {label}')
    .with([
      { label: 'not JSON', raw: '{nope' },
      { label: 'JSON of another shape', raw: '"just a string"' },
      { label: 'no key', raw: '{"state":"ready","body":{},"created_at":1,"sent_at":null}' },
      {
        label: 'an unknown state',
        raw: '{"key":"x","state":"done","body":{},"created_at":1,"sent_at":null}',
      },
      {
        label: 'a body with no total',
        raw: '{"key":"x","state":"sent","body":{},"created_at":1,"sent_at":2}',
      },
      {
        label: 'a total that is text',
        raw: '{"key":"x","state":"sent","body":{"expected_grand_total_minor":"634800"},"created_at":1,"sent_at":2}',
      },
      {
        label: 'a total that is null',
        raw: '{"key":"x","state":"sent","body":{"expected_grand_total_minor":null},"created_at":1,"sent_at":2}',
      },
      {
        label: 'a total that is not whole paisa',
        raw: '{"key":"x","state":"sent","body":{"expected_grand_total_minor":12.5},"created_at":1,"sent_at":2}',
      },
    ])
    .run(({ assert }, { raw }) => {
      const storage = new FakeStorage()
      storage.setItem(intentSlot('u1'), raw)
      const { readIntent, intentFor } = made(storage)
      assert.isNull(readIntent('u1'))
      assert.equal(intentFor('u1', body()).state, 'ready')
    })

  test('T-UI-017 an entry whose total is not a number never reaches the panel: it is dropped when read, so no "Rs NaN" [08 §11.4]', ({
    assert,
  }) => {
    const storage = new FakeStorage()
    const first = made(storage)
    first.markSent('u1', first.intentFor('u1', body(634800)))
    // The stored entry is edited by hand: the total is no longer a number.
    const edited = JSON.parse(storage.getItem(intentSlot('u1'))!)
    edited.body.expected_grand_total_minor = 'NaN'
    storage.setItem(intentSlot('u1'), JSON.stringify(edited))
    const reloaded = made(storage)
    assert.isNull(reloaded.readIntent('u1'))
    assert.isNull(storage.getItem(intentSlot('u1')))
  })

  test('T-UI-017 clearAllIntents removes every owner and nothing else [08 §11.4 rule 3, logOut]', ({
    assert,
  }) => {
    const storage = new FakeStorage()
    storage.setItem('dn.draft.checkout.u1', 'keep')
    const { intentFor, clearAllIntents, readIntent } = made(storage)
    intentFor('u1', body())
    intentFor(GUEST_OWNER, guestBody())
    clearAllIntents()
    assert.deepEqual([...storage.data.keys()], ['dn.draft.checkout.u1'])
    assert.isNull(readIntent('u1'))
    assert.isNull(readIntent(GUEST_OWNER))
  })

  test('T-UI-017 each store has a slot of its own, and clearGuestIntents removes a guest from every one and nobody else [AC-FR-SHOP-016-7]', ({
    assert,
  }) => {
    const storage = new FakeStorage()
    const { intentFor, clearGuestIntents, readIntent } = made(storage)
    const inStore = slotOwner(GUEST_OWNER, 'thulo-pasal')
    const mine = slotOwner('u1', 'thulo-pasal')
    assert.equal(slotOwner('u1', null), 'u1')
    assert.lengthOf([...new Set([GUEST_OWNER, inStore, 'u1', mine])], 4)
    for (const owner of [GUEST_OWNER, inStore]) intentFor(owner, guestBody())
    for (const owner of ['u1', mine]) intentFor(owner, body())
    storage.setItem('dn.draft.checkout.guest', 'keep')
    clearGuestIntents()
    assert.isNull(readIntent(GUEST_OWNER))
    assert.isNull(readIntent(inStore))
    assert.isNotNull(readIntent('u1'))
    assert.isNotNull(readIntent(mine))
    assert.equal(storage.getItem('dn.draft.checkout.guest'), 'keep')
    // Without storage it works from memory.
    const memory = made(blocked)
    memory.intentFor(inStore, guestBody())
    memory.intentFor(mine, body())
    memory.clearGuestIntents()
    assert.isNull(memory.readIntent(inStore))
    assert.isNotNull(memory.readIntent(mine))
  })

  test('T-UI-017 storage that throws never throws out of the store, and the key holds for the page', ({
    assert,
  }) => {
    const { intentFor, markSent, backToReady, clearIntent, clearAllIntents, readIntent } =
      made(blocked)
    const first = intentFor('u1', body())
    assert.equal(intentFor('u1', body()).key, first.key)
    assert.notEqual(intentFor('u1', body(1)).key, first.key)
    const sent = markSent('u1', intentFor('u1', body(2)))
    assert.equal(readIntent('u1')?.state, 'sent')
    assert.equal(intentFor('u1', body(3)).key, sent.key)
    assert.equal(backToReady('u1', sent).state, 'ready')
    assert.doesNotThrow(() => clearAllIntents())
    assert.doesNotThrow(() => clearIntent('u1'))
    assert.isNull(readIntent('u1'))
  })

  test('T-UI-017 storage that fails on a write falls back to memory from then on', ({ assert }) => {
    const storage = new FakeStorage()
    storage.setItem = () => {
      throw new Error('quota')
    }
    const { intentFor, markSent, readIntent } = made(storage)
    const sent = markSent('u1', intentFor('u1', body()))
    assert.equal(readIntent('u1')?.key, sent.key)
    assert.equal(readIntent('u1')?.state, 'sent')
  })

  test('T-UI-017 no storage at all works from memory', ({ assert }) => {
    const { intentFor, readIntent } = made(null)
    const first = intentFor('u1', body())
    assert.equal(intentFor('u1', body()).key, first.key)
    assert.equal(readIntent('u1')?.key, first.key)
  })
})

test.group('T-UI-017 the checkout intent slots (what sign-out clears)', () => {
  test('T-UI-017 the store and the sign-out share one slot prefix: dn.checkout.intent.', ({
    assert,
  }) => {
    assert.equal(INTENT_SLOT_PREFIX, 'dn.checkout.intent.')
    assert.equal(slotOf('u1'), 'dn.checkout.intent.u1')
    assert.equal(slotOf(GUEST_OWNER), 'dn.checkout.intent.guest')
    // The store writes the very slots the sign-out removes.
    assert.equal(intentSlot('u1'), slotOf('u1'))
    const storage = new FakeStorage()
    made(storage).intentFor('u1', body())
    assert.deepEqual([...storage.data.keys()], [slotOf('u1')])
  })

  test('T-UI-017 clearIntentSlots removes every owner and guest slot and nothing else [08 §11.4 rule 3, logOut]', ({
    assert,
  }) => {
    const storage = new FakeStorage()
    storage.setItem('dn.draft.checkout.u1', 'keep')
    storage.setItem('dn.checkout', 'keep')
    storage.setItem('theme', 'keep')
    const { intentFor } = made(storage)
    intentFor('u1', body())
    intentFor('u2', body())
    intentFor(GUEST_OWNER, guestBody())
    assert.lengthOf([...storage.data.keys()], 6)
    clearIntentSlots(storage)
    assert.sameMembers([...storage.data.keys()], ['dn.draft.checkout.u1', 'dn.checkout', 'theme'])
  })

  test('T-UI-017 clearIntentSlots on an empty storage does nothing', ({ assert }) => {
    const storage = new FakeStorage()
    clearIntentSlots(storage)
    assert.lengthOf([...storage.data.keys()], 0)
  })
})
