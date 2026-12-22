import { randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { test } from '@japa/runner'
import type { Group } from '@japa/runner/core'
import db from '@adonisjs/lucid/services/db'
import { hmacKeys } from '#config/crypto'
import { chatEmailsState, chatTokenHash, signStopLink } from '#modules/messaging/queries'
import { partiesOf, setsBlock } from '#tests/support/chat_blocks'
import { chatCookies, cookieValue, forgetChatGuests } from '#tests/support/chat_guests'
import {
  accountScene,
  fields,
  guestScene,
  linkScene,
  listen,
  memberOf,
  snapshot,
  verifiedScene,
  type Party,
  type Scene,
} from '#tests/support/chat_photo_sends'
import { forgetMade } from '#tests/support/checkout'
import { send, signIn } from '#tests/support/courier_http'
import { queued, useJobBoss } from '#tests/support/jobs'
import { chatSwitchedOn, switchChatOff } from '#tests/support/live'
import { fakeObjectStorage, type MemoryObjectStorage } from '#tests/support/object_storage'
import { accountChat, insertUser } from '#tests/support/schema_rows'
import { createOwnerShop, setShopStatus } from '#tests/support/shops'

/*
 * T-NOT-009, the two email switches inside chat (`setConversationEmails`, `setShopChatEmails`;
 * docs/06 §13.8 "Stopping the emails", "From inside chat"; 04a §14.9, §15.3; chat part C6): what
 * each changes and nothing else, that each sets the state that the link in an email sets, and the
 * refusals. What a stopped state does to a check or an email is `T-NOT-006` and `T-NOT-008`.
 */

const LINK = '/api/v1/conversations/emails'

function useWorld(group: Group) {
  const world = {} as { storage: MemoryObjectStorage }
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.setup(() => {
    const made = fakeObjectStorage()
    world.storage = made.fake
    return () => made.restore()
  })
  group.each.teardown(async () => {
    await forgetMade()
    await forgetChatGuests()
  })
  return world
}

const switchPath = (party: Party, id: string) => `${party.conversations}/${id}/emails`
const setOne = (party: Party, id: string, stopped: unknown) =>
  party.request('POST', switchPath(party, id), { stopped })
const setAll = (shop: Party, stopped: unknown) =>
  shop.request('POST', `${shop.conversations}/emails`, { stopped })

// The stop of one conversation as stored, as text so that the microseconds count.
async function stoppedAt(id: string) {
  const result = await db.rawQuery(
    'SELECT customer_emails_stopped_at::text AS at FROM conversations WHERE id = ?',
    [id]
  )
  return result.rows[0].at as string | null
}

// Where the conversation's row lies: any write moves it, also one that stores the same values, which
// a time cannot show, since `now()` stands still in a test's transaction.
async function placeOf(id: string) {
  const result = await db.rawQuery('SELECT ctid::text AS place FROM conversations WHERE id = ?', [
    id,
  ])
  return result.rows[0].place as string
}

async function shopRow(shopId: string) {
  const result = await db.rawQuery(
    'SELECT ctid::text AS place, stopped_at::text AS stopped FROM shop_chat_emails WHERE shop_id = ?',
    [shopId]
  )
  return result.rows[0] as { place: string; stopped: string | null } | undefined
}

const audits = (shopId: string) =>
  db.from('audit_logs').where({ action: 'shop.chat_emails_set', shop_id: shopId })

async function itemOf(party: Party, id: string) {
  const list = await party.request('GET', party.conversations)
  if (list.status !== 200) throw new Error(`the list answered ${list.status}: ${list.text}`)
  return (list.body.data as Record<string, unknown>[]).find((item) => item.id === id)
}

const eventCount = async () => {
  const events = await queued('notifications.dispatch')
  return events.length
}

// What the page of an emailed stop link says of the emails.
async function stoppedOf(target: Parameters<typeof signStopLink>[1]) {
  const state = await chatEmailsState(target)
  return state?.stopped
}

// The press on the stop link of an email, which needs no caller: `party` only carries it.
const pressLink = (party: Party, target: Parameters<typeof signStopLink>[1], stopped: boolean) =>
  party.request('POST', LINK, {
    token: signStopLink(hmacKeys.chatLink.release(), target),
    stopped,
  })

const withoutRequestId = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([member]) => member !== 'request_id'))

// The browser of a scene enters a right code for `email`, as its row then says.
const verifies = (scene: Scene, email: string) =>
  db
    .from('chat_visitors')
    .where('id', scene.visitorId!)
    .update({ verified_email: email, verified_at: db.raw('now()') })

const addressOf = async (scene: Scene): Promise<string> => {
  const chat = await db.from('conversations').where('id', scene.conversationId).firstOrFail()
  return chat.guest_email
}

// A guest browser that started a chat and has verified the address it typed there.
async function shownScene(): Promise<Scene> {
  const scene = await guestScene()
  await verifies(scene, await addressOf(scene))
  return scene
}

const opens = (scene: Scene, conversationId: string, ends: string) =>
  db.table('chat_visitor_openings').insert({
    visitor_id: scene.visitorId,
    conversation_id: conversationId,
    expires_at: db.raw(ends),
  })

test.group('T-NOT-009 the customer’s switch', (group) => {
  const w = useWorld(group)

  test(
    'T-NOT-009 {name} stops and starts the one chat: the answer and `emails_stopped` say the state, a repeat keeps the first time, nothing else moves and the shop learns nothing'
  )
    .with([
      { name: 'an account', make: accountScene },
      { name: 'a guest whose browser has verified the address', make: shownScene },
      { name: 'a guest through an emailed link', make: linkScene },
      { name: 'a guest with a verified email', make: verifiedScene },
    ])
    .run(async ({ assert }, { make }) => {
      const scene: Scene = await make()
      const { customer, shop } = partiesOf(scene)
      const id = scene.conversationId
      const other = await accountChat(scene.shopId, await insertUser())
      const before = await snapshot([scene.shopId], w.storage)
      const shopSees = await itemOf(shop, id)
      const events = await eventCount()
      assert.include(await itemOf(customer, id), { emails_stopped: false })

      const { seen, stop } = listen()
      try {
        const answer = await setOne(customer, id, true)
        assert.equal(answer.status, 200, answer.text)
        assert.deepEqual(answer.body, { data: { stopped: true } })
        const cookies = chatCookies(answer)
        if (scene.visitorId === null) {
          assert.lengthOf(cookies, 0)
        } else {
          const visitor = await db.from('chat_visitors').where('id', scene.visitorId).firstOrFail()
          assert.lengthOf(cookies, 1)
          assert.deepEqual(chatTokenHash(cookieValue(cookies[0])), visitor.token_hash)
        }
        const first = await stoppedAt(id)
        assert.isNotNull(first)
        assert.isNull(await stoppedAt(other.id), 'no other chat')
        assert.include(await itemOf(customer, id), { emails_stopped: true })

        const place = await placeOf(id)
        const again = await setOne(customer, id, true)
        assert.equal(again.status, 200, again.text)
        assert.equal(await stoppedAt(id), first)
        assert.equal(await placeOf(id), place, 'a repeat writes nothing')

        assert.deepEqual(await itemOf(shop, id), shopSees)
        const back = await setOne(customer, id, false)
        assert.deepEqual(back.body, { data: { stopped: false } })
        assert.isNull(await stoppedAt(id))
        assert.include(await itemOf(customer, id), { emails_stopped: false })
        await nextTurn()
        assert.lengthOf(seen, 0, 'no signal')
      } finally {
        stop()
      }
      // Nothing was taken over or proved, and no job was sent.
      assert.deepEqual(await snapshot([scene.shopId], w.storage), before)
      assert.equal(await eventCount(), events)
    })

  test('T-NOT-009 the link in an email and the switch set one state: what one stops the other starts', async ({
    assert,
  }) => {
    const scene = await shownScene()
    const { customer } = partiesOf(scene)
    const id = scene.conversationId
    const target = { side: 'customer' as const, conversationId: id }

    const pressed = await pressLink(customer, target, true)
    assert.equal(pressed.status, 200, pressed.text)
    assert.include(await itemOf(customer, id), { emails_stopped: true })
    await setOne(customer, id, false)
    assert.equal(await stoppedOf(target), false)

    await setOne(customer, id, true)
    assert.equal(await stoppedOf(target), true)
    await pressLink(customer, target, false)
    assert.include(await itemOf(customer, id), { emails_stopped: false })
  })

  test('T-NOT-009 a browser that only typed the address stops the emails and cannot start them again, whoever stopped them; what shows the address of this chat lets it', async ({
    assert,
  }) => {
    const scene = await guestScene()
    const { customer } = partiesOf(scene)
    const id = scene.conversationId
    const target = { side: 'customer' as const, conversationId: id }

    // Emails that go already: nothing to start, so nothing is asked and nothing is written.
    const place = await placeOf(id)
    const going = await setOne(customer, id, false)
    assert.equal(going.status, 200, going.text)
    assert.equal(await placeOf(id), place)

    const refused = async (why: string) => {
      const before = [await stoppedAt(id), await placeOf(id)]
      const answer = await setOne(customer, id, false)
      assert.equal(answer.status, 403, `${why}: ${answer.text}`)
      assert.include(answer.body, { code: 'EMAIL_NOT_VERIFIED' })
      assert.lengthOf(chatCookies(answer), 0, why)
      assert.deepEqual([await stoppedAt(id), await placeOf(id)], before, why)
      assert.isNotNull(before[0], why)
    }

    // The address's owner presses the link in the email; then the browser itself stops them.
    await pressLink(customer, target, true)
    await refused('the owner stopped them')
    await pressLink(customer, target, false)
    const own = await setOne(customer, id, true)
    assert.equal(own.status, 200, own.text)
    await refused('its own stop')
    const repeated = await setOne(customer, id, true)
    assert.equal(repeated.status, 200, `a stop asks for nothing: ${repeated.text}`)

    // The owner's proof is not this browser's, and neither is another address or another chat's link.
    await db
      .from('conversations')
      .where('id', id)
      .update({ guest_email_proved_at: db.raw('now()') })
    await refused('the address is proved by somebody else')
    await verifies(scene, `other-${randomUUID()}@example.com`)
    await refused('another address')
    const other = await guestScene()
    await opens(scene, other.conversationId, `now() + interval '1 day'`)
    await refused('the link of another chat')

    // A link that opened this chat here, though its time has passed, and then a right code.
    await opens(scene, id, `now() - interval '1 minute'`)
    const opened = await setOne(customer, id, false)
    assert.equal(opened.status, 200, opened.text)
    assert.isNull(await stoppedAt(id))

    await db.from('chat_visitor_openings').where('visitor_id', scene.visitorId!).delete()
    await setOne(customer, id, true)
    await refused('without the opening')
    await verifies(scene, await addressOf(scene))
    const verified = await setOne(customer, id, false)
    assert.equal(verified.status, 200, verified.text)
    assert.isNull(await stoppedAt(id))
  })

  test('T-NOT-009 another customer’s chat and another guest’s are 404 with the body of an unknown ID, and nothing changes [T-SEC-006] [T-SEC-046]', async ({
    assert,
  }) => {
    const account = await accountScene()
    const guest = await guestScene()
    const theirs = await accountScene()
    for (const [caller, target] of [
      [account, theirs],
      [account, guest],
      [guest, account],
      [guest, await guestScene()],
    ]) {
      const { customer } = partiesOf(caller)
      const foreign = await setOne(customer, target.conversationId, true)
      const unknown = await setOne(customer, randomUUID(), true)
      assert.equal(foreign.status, 404, foreign.text)
      assert.deepEqual(withoutRequestId(foreign.body), withoutRequestId(unknown.body))
      assert.lengthOf(chatCookies(foreign), 0)
      assert.isNull(await stoppedAt(target.conversationId))
    }
  })

  test('T-NOT-009 a blocked chat’s emails are stopped as any other’s; a bad body is 422 and chat off 503, where the link still works', async ({
    assert,
  }) => {
    const scene = await shownScene()
    const { customer, shop } = partiesOf(scene)
    const id = scene.conversationId
    await setsBlock(shop, id)
    const blocked = await setOne(customer, id, true)
    assert.equal(blocked.status, 200, blocked.text)
    await setOne(customer, id, false)

    for (const body of [{}, { stopped: 'true' }, { stopped: 1 }, { stopped: null }]) {
      const answer = await customer.request('POST', switchPath(customer, id), body)
      assert.equal(answer.status, 422, `${JSON.stringify(body)}: ${answer.text}`)
      assert.equal(fields(answer.body)[0][0], 'stopped')
    }
    const extra = await customer.request('POST', switchPath(customer, id), {
      stopped: true,
      conversation_id: id,
    })
    assert.equal(extra.status, 422, extra.text)
    assert.deepEqual(fields(extra.body), [['conversation_id', 'unknown_field']])
    assert.isNull(await stoppedAt(id))

    await switchChatOff()
    const off = await setOne(customer, id, true)
    assert.equal(off.status, 503, off.text)
    assert.isNull(await stoppedAt(id))
    const pressed = await pressLink(customer, { side: 'customer', conversationId: id }, true)
    assert.equal(pressed.status, 200, pressed.text)
    assert.isNotNull(await stoppedAt(id))
  })
})

test.group('T-NOT-009 the shop’s switch', (group) => {
  useWorld(group)

  test('T-NOT-009 a member stops and starts the shop’s emails: one audit row for each change, none for a repeat or for a first call that changes nothing, no signal and no other shop’s row', async ({
    assert,
  }) => {
    const scene = await accountScene()
    const { customer, shop } = partiesOf(scene)
    const other = await createOwnerShop()
    await db.table('shop_chat_emails').insert({ shop_id: other.shopId })
    const untouched = await shopRow(other.shopId)
    const customerSees = await itemOf(customer, scene.conversationId)
    const events = await eventCount()

    const { seen, stop } = listen()
    try {
      const nothing = await setAll(shop, false)
      assert.equal(nothing.status, 200, nothing.text)
      assert.deepEqual(nothing.body, { data: { stopped: false } })
      const made = await shopRow(scene.shopId)
      assert.isNull(made?.stopped, 'the row is made, and says that the emails go')
      assert.lengthOf(await audits(scene.shopId), 0)

      const stopped = await setAll(shop, true)
      assert.deepEqual(stopped.body, { data: { stopped: true } })
      const row = await shopRow(scene.shopId)
      assert.isNotNull(row?.stopped)
      const [audit, ...more] = await audits(scene.shopId)
      assert.lengthOf(more, 0)
      assert.include(audit, {
        actor_type: 'shop_member',
        actor_user_id: shop.userId,
        actor_role: `shop:${scene.shopId}:manager`,
        subject_type: 'shop',
        subject_id: scene.shopId,
        shop_id: scene.shopId,
      })
      assert.deepEqual(audit.changes, { stopped: true })
      assert.lengthOf(audit.ip_hash, 32)
      assert.isNotNull(audit.request_id)

      const again = await setAll(shop, true)
      assert.equal(again.status, 200, again.text)
      assert.deepEqual(await shopRow(scene.shopId), row, 'a repeat writes nothing')
      assert.lengthOf(await audits(scene.shopId), 1)

      await setAll(shop, false)
      const after = await shopRow(scene.shopId)
      assert.isNull(after?.stopped)
      const rows = await audits(scene.shopId)
      assert.sameDeepMembers(
        rows.map((entry) => entry.changes),
        [{ stopped: true }, { stopped: false }]
      )
      await nextTurn()
      assert.lengthOf(seen, 0, 'no signal')
    } finally {
      stop()
    }
    assert.deepEqual(await shopRow(other.shopId), untouched)
    assert.deepEqual(await itemOf(customer, scene.conversationId), customerSees)
    assert.equal(await eventCount(), events)
  })

  test('T-NOT-009 a first call that stops makes the row and writes its audit row', async ({
    assert,
  }) => {
    const scene = await accountScene()
    const { shop } = partiesOf(scene)
    const answer = await setAll(shop, true)
    assert.equal(answer.status, 200, answer.text)
    const row = await shopRow(scene.shopId)
    assert.isNotNull(row?.stopped)
    assert.lengthOf(await audits(scene.shopId), 1)
  })

  test('T-NOT-009 the link in the shop’s email and the switch set one state', async ({
    assert,
  }) => {
    const scene = await accountScene()
    const { customer, shop } = partiesOf(scene)
    const target = { side: 'shop' as const, shopId: scene.shopId }

    await setAll(shop, true)
    assert.equal(await stoppedOf(target), true)
    await pressLink(customer, target, false)
    const started = await shopRow(scene.shopId)
    assert.isNull(started?.stopped)
    await pressLink(customer, target, true)
    const answer = await setAll(shop, false)
    assert.equal(answer.status, 200, answer.text)
    assert.equal(await stoppedOf(target), false)
    // The switch's two changes, the first and the last: a press on a link writes no audit row.
    assert.lengthOf(await audits(scene.shopId), 2)
  })

  test('T-NOT-009 the owner and an order fulfiller may; a viewer and a catalog editor get 403 and nothing is written', async ({
    assert,
  }) => {
    const owned = await createOwnerShop()
    const path = `/api/v1/seller/shops/${owned.slug}/conversations/emails`
    for (const role of ['viewer', 'catalog_editor']) {
      const member = await memberOf(owned, role)
      const answer = await member.request('POST', path, { stopped: true })
      assert.equal(answer.status, 403, `${role}: ${answer.text}`)
      assert.equal(answer.body.code, 'FORBIDDEN', role)
    }
    assert.isUndefined(await shopRow(owned.shopId))
    assert.lengthOf(await audits(owned.shopId), 0)

    const fulfiller = await memberOf(owned, 'order_fulfiller')
    const theirs = await fulfiller.request('POST', path, { stopped: true })
    assert.equal(theirs.status, 200, theirs.text)
    const browser = await signIn(owned.ownerId)
    const owners = await send(browser, 'POST', path, { stopped: false })
    assert.equal(owners.status, 200, owners.text)
  })

  test('T-NOT-009 a suspended shop may; a closed one is 403 SHOP_NOT_ACTIVE; another shop’s slug is 404 [T-SEC-001]; a bad body 422 and chat off 503', async ({
    assert,
  }) => {
    for (const mode of ['fulfill_existing', 'frozen'] as const) {
      const scene = await accountScene()
      await setShopStatus(scene.shopId, 'suspended', mode)
      const answer = await setAll(partiesOf(scene).shop, true)
      assert.equal(answer.status, 200, `${mode}: ${answer.text}`)
    }

    const closed = await accountScene()
    await setShopStatus(closed.shopId, 'closed')
    const refused = await setAll(partiesOf(closed).shop, true)
    assert.equal(refused.status, 403, refused.text)
    assert.equal(refused.body.code, 'SHOP_NOT_ACTIVE')
    assert.isUndefined(await shopRow(closed.shopId))

    const scene = await accountScene()
    const { shop } = partiesOf(scene)
    const other = await createOwnerShop()
    const foreign = await shop.request(
      'POST',
      `/api/v1/seller/shops/${other.slug}/conversations/emails`,
      { stopped: true }
    )
    assert.equal(foreign.status, 404, foreign.text)
    assert.isUndefined(await shopRow(other.shopId))

    for (const body of [{}, { stopped: 'false' }, { stopped: 0 }, { stopped: null }]) {
      const answer = await shop.request('POST', `${shop.conversations}/emails`, body)
      assert.equal(answer.status, 422, `${JSON.stringify(body)}: ${answer.text}`)
      assert.equal(fields(answer.body)[0][0], 'stopped')
    }
    const extra = await shop.request('POST', `${shop.conversations}/emails`, {
      stopped: true,
      shop_id: other.shopId,
    })
    assert.equal(extra.status, 422, extra.text)
    assert.deepEqual(fields(extra.body), [['shop_id', 'unknown_field']])
    assert.isUndefined(await shopRow(scene.shopId))

    await switchChatOff()
    const off = await setAll(shop, true)
    assert.equal(off.status, 503, off.text)
    assert.equal(off.body.code, 'PROVIDER_UNAVAILABLE')
    assert.isUndefined(await shopRow(scene.shopId))
  })
})
