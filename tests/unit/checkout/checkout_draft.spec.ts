import { test } from '@japa/runner'
import {
  clearDraft,
  DRAFT_MAX_AGE_MS,
  DRAFT_SLOT_PREFIX,
  draftSlot,
  readDraft,
  writeDraft,
  type DraftStorage,
} from '#shared/ui/checkout_draft'
import {
  clearCheckoutSlots,
  clearIntentSlots,
  INTENT_SLOT_PREFIX,
  intentSlot,
} from '#shared/ui/checkout_intent_slots'

/*
 * T-UI-017 (the client part): the checkout draft a signed-in customer's ended
 * session leaves (docs/08 §7.1 "Session expiry", §11.4 rule 4; 07 §3.3, §5.3; 02
 * AC-J00-02; R1-S part 4g-iii-b). The draft is `{ address_id, note, saved_at }` in
 * `dn.draft.checkout.<user id>` and nothing else; it is read with a 24-hour expiry,
 * written, cleared, and no storage error ever throws out of the module. The
 * sign-out sweep removes every `dn.checkout.intent.*` and `dn.draft.checkout.*`
 * entry and nothing else. The module is given a Map-based fake of `Storage`.
 */
class FakeStorage implements DraftStorage {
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
const blocked: DraftStorage = {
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
const NOW = 1_800_000_000_000

test.group('T-UI-017 the checkout draft: write and read', () => {
  test('T-UI-017 the slot is dn.draft.checkout.<user id>', ({ assert }) => {
    assert.equal(DRAFT_SLOT_PREFIX, 'dn.draft.checkout.')
    assert.equal(draftSlot('u1'), 'dn.draft.checkout.u1')
    assert.equal(DRAFT_MAX_AGE_MS, 24 * 60 * 60 * 1000)
  })

  test('T-UI-017 a written draft reads back as the address, the note as typed and the time [08 §7.1]', ({
    assert,
  }) => {
    const storage = new FakeStorage()
    writeDraft(storage, 'u1', { address_id: ADDRESS_ID, note: '  Ring twice\n' }, NOW)
    assert.deepEqual(readDraft(storage, 'u1', NOW + 1000), {
      address_id: ADDRESS_ID,
      note: '  Ring twice\n',
      saved_at: NOW,
    })
  })

  test('T-UI-017 the draft holds the address, the note and the time and nothing else, whatever the caller passes', ({
    assert,
  }) => {
    const storage = new FakeStorage()
    // A caller that hands in more (a password field, say) is not believed: only the two choices are kept.
    const careless = { address_id: null, note: '', password: 'secret', age_confirmed: true }
    writeDraft(storage, 'u1', careless, NOW)
    const raw = JSON.parse(storage.getItem(draftSlot('u1')) ?? 'null') as Record<string, unknown>
    assert.deepEqual(Object.keys(raw).sort(), ['address_id', 'note', 'saved_at'])
    assert.deepEqual(raw, { address_id: null, note: '', saved_at: NOW })
  })

  test('T-UI-017 no chosen address is null, and reads back as null', ({ assert }) => {
    const storage = new FakeStorage()
    writeDraft(storage, 'u1', { address_id: null, note: 'Leave with the guard' }, NOW)
    assert.deepEqual(readDraft(storage, 'u1', NOW), {
      address_id: null,
      note: 'Leave with the guard',
      saved_at: NOW,
    })
  })

  test('T-UI-017 two customers have two slots, and a later write replaces the earlier one', ({
    assert,
  }) => {
    const storage = new FakeStorage()
    writeDraft(storage, 'u1', { address_id: ADDRESS_ID, note: 'one' }, NOW)
    writeDraft(storage, 'u2', { address_id: null, note: 'two' }, NOW)
    assert.equal(readDraft(storage, 'u1', NOW)?.note, 'one')
    assert.equal(readDraft(storage, 'u2', NOW)?.note, 'two')
    writeDraft(storage, 'u1', { address_id: null, note: 'again' }, NOW + 5)
    assert.deepEqual(readDraft(storage, 'u1', NOW + 5), {
      address_id: null,
      note: 'again',
      saved_at: NOW + 5,
    })
    assert.sameMembers([...storage.data.keys()], [draftSlot('u1'), draftSlot('u2')])
  })

  test('T-UI-017 a user with no draft reads null', ({ assert }) => {
    assert.isNull(readDraft(new FakeStorage(), 'u1', NOW))
  })
})

test.group('T-UI-017 the checkout draft: the 24-hour expiry [08 §7.1]', () => {
  test('T-UI-017 a draft one millisecond short of 24 hours is read, and is still stored', ({
    assert,
  }) => {
    const storage = new FakeStorage()
    writeDraft(storage, 'u1', { address_id: ADDRESS_ID, note: 'x' }, NOW)
    assert.isNotNull(readDraft(storage, 'u1', NOW + DRAFT_MAX_AGE_MS - 1))
    assert.isNotNull(storage.getItem(draftSlot('u1')))
  })

  test('T-UI-017 a draft of 24 hours or more is ignored and removed when read', ({ assert }) => {
    const storage = new FakeStorage()
    writeDraft(storage, 'u1', { address_id: ADDRESS_ID, note: 'x' }, NOW)
    assert.isNull(readDraft(storage, 'u1', NOW + DRAFT_MAX_AGE_MS))
    assert.isNull(storage.getItem(draftSlot('u1')))
  })

  test('T-UI-017 an entry that is not a draft is ignored and removed: {raw}')
    .with([
      { raw: 'not json' },
      { raw: 'null' },
      { raw: '"text"' },
      { raw: '[]' },
      { raw: '{}' },
      { raw: JSON.stringify({ address_id: 7, note: '', saved_at: NOW }) },
      { raw: JSON.stringify({ address_id: null, note: 3, saved_at: NOW }) },
      { raw: JSON.stringify({ address_id: null, note: '' }) },
      { raw: JSON.stringify({ address_id: null, note: '', saved_at: '1800000000000' }) },
      { raw: JSON.stringify({ address_id: null, note: '', saved_at: null }) },
    ])
    .run(({ assert }, { raw }) => {
      const storage = new FakeStorage()
      storage.setItem(draftSlot('u1'), raw)
      assert.isNull(readDraft(storage, 'u1', NOW))
      assert.isNull(storage.getItem(draftSlot('u1')))
    })

  test('T-UI-017 a read draft carries no member beyond the three, though the entry held more', ({
    assert,
  }) => {
    const storage = new FakeStorage()
    storage.setItem(
      draftSlot('u1'),
      JSON.stringify({ address_id: ADDRESS_ID, note: 'x', saved_at: NOW, password: 'secret' })
    )
    assert.deepEqual(readDraft(storage, 'u1', NOW), {
      address_id: ADDRESS_ID,
      note: 'x',
      saved_at: NOW,
    })
  })
})

test.group('T-UI-017 the checkout draft: clear, and storage that throws', () => {
  test("T-UI-017 clearDraft removes that customer's draft and no other", ({ assert }) => {
    const storage = new FakeStorage()
    writeDraft(storage, 'u1', { address_id: null, note: 'one' }, NOW)
    writeDraft(storage, 'u2', { address_id: null, note: 'two' }, NOW)
    clearDraft(storage, 'u1')
    assert.isNull(readDraft(storage, 'u1', NOW))
    assert.equal(readDraft(storage, 'u2', NOW)?.note, 'two')
    // Clearing what is not there is nothing.
    clearDraft(storage, 'u1')
  })

  test('T-UI-017 a storage that throws never throws out of write, read or clear', ({ assert }) => {
    assert.doesNotThrow(() => writeDraft(blocked, 'u1', { address_id: null, note: 'x' }, NOW))
    assert.isNull(readDraft(blocked, 'u1', NOW))
    assert.doesNotThrow(() => clearDraft(blocked, 'u1'))
  })

  test('T-UI-017 a storage that is missing keeps and reads nothing, without throwing', ({
    assert,
  }) => {
    assert.doesNotThrow(() => writeDraft(null, 'u1', { address_id: null, note: 'x' }, NOW))
    assert.isNull(readDraft(null, 'u1', NOW))
    assert.doesNotThrow(() => clearDraft(null, 'u1'))
  })

  test('T-UI-017 a storage that is full on write keeps nothing and does not throw', ({
    assert,
  }) => {
    const storage = new FakeStorage()
    storage.setItem = () => {
      throw new Error('QuotaExceededError')
    }
    assert.doesNotThrow(() => writeDraft(storage, 'u1', { address_id: null, note: 'x' }, NOW))
    assert.isNull(readDraft(storage, 'u1', NOW))
  })

  test('T-UI-017 a storage that throws when a stale entry is removed still reads null', ({
    assert,
  }) => {
    const storage = new FakeStorage()
    storage.setItem(draftSlot('u1'), 'not json')
    storage.removeItem = () => {
      throw new Error('blocked')
    }
    assert.isNull(readDraft(storage, 'u1', NOW))
  })
})

test.group(
  'T-UI-017 sign-out removes the checkout intents and drafts and nothing else [08 §7.1, §11.4 rule 3]',
  () => {
    test('T-UI-017 clearCheckoutSlots removes every intent and draft slot, whoever owns it', ({
      assert,
    }) => {
      const storage = new FakeStorage()
      storage.setItem(intentSlot('u1'), 'intent')
      storage.setItem(intentSlot('u2'), 'intent')
      storage.setItem(intentSlot('guest'), 'intent')
      writeDraft(storage, 'u1', { address_id: ADDRESS_ID, note: 'one' }, NOW)
      writeDraft(storage, 'u2', { address_id: null, note: 'two' }, NOW)
      storage.setItem('theme', 'keep')
      storage.setItem('dn.checkout', 'keep')
      storage.setItem('dn.checkout.intent', 'keep')
      storage.setItem('dn.draft.checkout', 'keep')
      storage.setItem('dn.draft.product.u1', 'keep')
      storage.setItem('other.dn.draft.checkout.u1', 'keep')
      clearCheckoutSlots(storage)
      assert.sameMembers(
        [...storage.data.keys()],
        [
          'theme',
          'dn.checkout',
          'dn.checkout.intent',
          'dn.draft.checkout',
          'dn.draft.product.u1',
          'other.dn.draft.checkout.u1',
        ]
      )
    })

    test('T-UI-017 the prefixes are the ones the store and the draft use', ({ assert }) => {
      assert.equal(INTENT_SLOT_PREFIX, 'dn.checkout.intent.')
      assert.equal(DRAFT_SLOT_PREFIX, 'dn.draft.checkout.')
      assert.isTrue(intentSlot('u1').startsWith(INTENT_SLOT_PREFIX))
      assert.isTrue(draftSlot('u1').startsWith(DRAFT_SLOT_PREFIX))
    })

    test('T-UI-017 the intent sweep of the intent store leaves drafts alone', ({ assert }) => {
      const storage = new FakeStorage()
      storage.setItem(intentSlot('u1'), 'intent')
      writeDraft(storage, 'u1', { address_id: null, note: 'one' }, NOW)
      clearIntentSlots(storage)
      assert.deepEqual([...storage.data.keys()], [draftSlot('u1')])
    })

    test('T-UI-017 clearCheckoutSlots on an empty storage does nothing', ({ assert }) => {
      const storage = new FakeStorage()
      clearCheckoutSlots(storage)
      assert.lengthOf([...storage.data.keys()], 0)
    })
  }
)
