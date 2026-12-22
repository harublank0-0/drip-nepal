import { randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { test } from '@japa/runner'
import type { Group } from '@japa/runner/core'
import db from '@adonisjs/lucid/services/db'
import { checkMessageWaiting } from '#modules/messaging/jobs/message_waiting'
import {
  conversationChannel,
  messagesWaitingEmail,
  shopInboxChannel,
  shopUnreadConversations,
} from '#modules/messaging/queries'
import { inOrder, partiesOf, setsBlock } from '#tests/support/chat_blocks'
import { ageChat } from '#tests/support/chat_emails'
import { forgetChatGuests } from '#tests/support/chat_guests'
import {
  accountScene,
  listen,
  memberOf,
  messagesOf,
  sendBody,
  shopParty,
  type Party,
  type Scene,
} from '#tests/support/chat_photo_sends'
import { forgetMade } from '#tests/support/checkout'
import { send, signIn } from '#tests/support/courier_http'
import { queued, useJobBoss } from '#tests/support/jobs'
import { chatSwitchedOn, switchChatOff } from '#tests/support/live'
import { accountChat, insertUser } from '#tests/support/schema_rows'
import { createOwnerShop, setShopStatus } from '#tests/support/shops'

/*
 * T-SHOP-023, "mark as unread" (`markShopConversationUnread`; docs/06 §13.8 "Mark as unread",
 * "Signals" and "Order of checks on a write"; 04a §14.4; chat part C6), over HTTP: what the mark
 * changes for the shop and what it leaves alone for the customer, what clears it, that no email
 * comes of it, and the refusals.
 */

function useWorld(group: Group) {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.teardown(async () => {
    await forgetMade()
    await forgetChatGuests()
  })
}

const unreadPath = (shop: Party, id: string) => `${shop.conversations}/${id}/unread`
const mark = (shop: Party, id: string) => shop.request('POST', unreadPath(shop, id))
// A problem body without its `request_id`, which differs per request.
const withoutRequestId = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([member]) => member !== 'request_id'))

const readMark = (party: Party, id: string, messageId: string) =>
  party.request('POST', `${party.conversations}/${id}/read`, { last_message_id: messageId })

// The marker and the shop's read time, as text so that the microseconds count.
async function marks(id: string) {
  const result = await db.rawQuery(
    `SELECT shop_marked_unread_at::text AS marked, shop_read_at::text AS read
       FROM conversations WHERE id = ?`,
    [id]
  )
  return result.rows[0] as { marked: string | null; read: string | null }
}

async function itemOf(party: Party, id: string, query = '') {
  const list = await party.request('GET', `${party.conversations}${query}`)
  if (list.status !== 200) throw new Error(`the list answered ${list.status}: ${list.text}`)
  return (list.body.data as Record<string, unknown>[]).find((item) => item.id === id)
}

const jobs = async () => {
  const checks = await queued('messaging.message_waiting')
  const events = await queued('notifications.dispatch')
  return { checks: checks.length, events: events.length }
}

const inbox = (shopId: string, type: 'unread' | 'read', id: string) => ({
  channel: shopInboxChannel(shopId),
  payload: { type, conversation_id: id },
})

// An account's chat that the shop has read, so that only a mark can make it unread.
async function readScene() {
  const scene: Scene = await accountScene()
  const { customer, shop } = partiesOf(scene)
  const id = scene.conversationId
  const [first] = await messagesOf(id)
  const answer = await readMark(shop, id, first.id)
  if (answer.status !== 204) throw new Error(`the read mark answered ${answer.status}`)
  return { scene, customer, shop, id, shopId: scene.shopId, firstId: first.id as string }
}

test.group('T-SHOP-023 the mark', (group) => {
  useWorld(group)

  test('T-SHOP-023 a read chat turns unread in the list, the filter and the count; "Seen" and the customer’s answers do not change, the signal is the inbox’s alone, no job is sent and a repeat writes nothing', async ({
    assert,
  }) => {
    const { customer, shop, id, shopId } = await readScene()
    assert.deepInclude(await itemOf(shop, id), { unread: false })
    assert.isUndefined(await itemOf(shop, id, '?filter=unread'))
    assert.equal(await shopUnreadConversations(shopId), 0)
    const before = await marks(id)
    const seenByCustomer = await itemOf(customer, id)
    assert.isString(seenByCustomer?.shop_read_at, '"Seen" is there to lose')
    const thread = await customer.request('GET', customer.messages)
    const sentBefore = await jobs()

    const { seen, stop } = listen()
    try {
      const answer = await mark(shop, id)
      assert.equal(answer.status, 204, answer.text)
      assert.equal(answer.text, '')
      const marked = await marks(id)
      assert.isNotNull(marked.marked)
      assert.equal(marked.read, before.read, 'the read time stays')
      await nextTurn()
      assert.deepEqual(inOrder(seen), [inbox(shopId, 'unread', id)])

      const again = await mark(shop, id)
      assert.equal(again.status, 204, again.text)
      assert.deepEqual(await marks(id), marked, 'the first time stays')
      await nextTurn()
      assert.lengthOf(seen, 1, 'a repeat sends nothing')
    } finally {
      stop()
    }

    assert.deepInclude(await itemOf(shop, id), { unread: true })
    assert.deepInclude(await itemOf(shop, id, '?filter=unread'), { unread: true })
    assert.equal(await shopUnreadConversations(shopId), 1)
    assert.deepEqual(await itemOf(customer, id), seenByCustomer)
    const threadAfter = await customer.request('GET', customer.messages)
    assert.deepEqual(threadAfter.body, thread.body)
    assert.deepEqual(await jobs(), sentBefore)
  })

  test('T-SHOP-023 the shop’s read mark clears it, also with the message read already: the read time stays and `read` goes to the inbox alone; a mark that changes nothing sends nothing', async ({
    assert,
  }) => {
    const { shop, id, shopId, firstId } = await readScene()
    await mark(shop, id)
    const marked = await marks(id)
    assert.isNotNull(marked.marked)

    const refused = await readMark(shop, id, randomUUID())
    assert.equal(refused.status, 422, refused.text)
    assert.deepEqual(await marks(id), marked, 'a refused mark clears nothing')

    const { seen, stop } = listen()
    try {
      const answer = await readMark(shop, id, firstId)
      assert.equal(answer.status, 204, answer.text)
      assert.deepEqual(await marks(id), { marked: null, read: marked.read })
      await nextTurn()
      assert.deepEqual(inOrder(seen), [inbox(shopId, 'read', id)])

      await readMark(shop, id, firstId)
      await nextTurn()
      assert.lengthOf(seen, 1, 'nothing was left to change')
    } finally {
      stop()
    }
    assert.deepInclude(await itemOf(shop, id), { unread: false })
  })

  test('T-SHOP-023 a read mark that moves the time clears it too and signals both channels; the customer’s message and read mark leave it', async ({
    assert,
  }) => {
    const { customer, shop, id, shopId } = await readScene()
    await mark(shop, id)
    const { marked } = await marks(id)
    const sent = await customer.request('POST', customer.messages, sendBody())
    assert.equal(sent.status, 201, sent.text)
    const theirs = await readMark(customer, id, sent.body.data.id)
    assert.equal(theirs.status, 204, theirs.text)
    const standing = await marks(id)
    assert.equal(standing.marked, marked)

    const { seen, stop } = listen()
    try {
      const answer = await readMark(shop, id, sent.body.data.id)
      assert.equal(answer.status, 204, answer.text)
      const after = await marks(id)
      assert.isNull(after.marked)
      assert.notEqual(after.read, standing.read)
      await nextTurn()
      const payload = { type: 'read', conversation_id: id }
      assert.deepEqual(
        inOrder(seen),
        inOrder([
          { channel: shopInboxChannel(shopId), payload },
          { channel: conversationChannel(id), payload },
        ])
      )
    } finally {
      stop()
    }
  })

  test('T-SHOP-023 a message of the shop clears it; the retry of an earlier message does not', async ({
    assert,
  }) => {
    const { shop, id } = await readScene()
    const body = sendBody()
    const first = await shop.request('POST', shop.messages, body)
    assert.equal(first.status, 201, first.text)
    await mark(shop, id)
    const marked = await marks(id)
    assert.isNotNull(marked.marked)

    const retry = await shop.request('POST', shop.messages, body)
    assert.equal(retry.status, 200, retry.text)
    assert.deepEqual(await marks(id), marked)

    const next = await shop.request('POST', shop.messages, sendBody())
    assert.equal(next.status, 201, next.text)
    const after = await marks(id)
    assert.isNull(after.marked)
    assert.deepInclude(await itemOf(shop, id), { unread: false })
  })

  test('T-SHOP-023 a chat that is only marked is neither counted nor listed in the shop’s email, and makes none go', async ({
    assert,
  }) => {
    const { shop, id, shopId } = await readScene()
    await mark(shop, id)
    await ageChat(id, 11)
    const claimed = await db.rawQuery(
      `INSERT INTO shop_chat_emails (shop_id, emailed_at) VALUES (?, now() - interval '1 hour')
       RETURNING emailed_at::text AS at`,
      [shopId]
    )
    const claimedAt = claimed.rows[0].at as string

    const alone = await messagesWaitingEmail(shopId, claimedAt)
    assert.include(alone, { waiting: false, count: 0 })
    assert.lengthOf(alone.chats, 0)

    // Beside a chat that does wait, only that one is in the email, though the sidebar counts both.
    await accountChat(shopId, await insertUser())
    const both = await messagesWaitingEmail(shopId, claimedAt)
    assert.include(both, { waiting: true, count: 1 })
    assert.lengthOf(both.chats, 1)
    assert.equal(await shopUnreadConversations(shopId), 2)

    // The job asks its own comparison and not the sidebar's: this guards a later change to it.
    assert.equal(await checkMessageWaiting(id, 'shop', null), 'nothing_waiting')
  })

  test(
    'T-SHOP-023 a chat that the {side} has blocked is marked with 204 and cleared by the read mark as any other'
  )
    .with([{ side: 'customer' as const }, { side: 'shop' as const }])
    .run(async ({ assert }, { side }) => {
      const { customer, shop, id, firstId } = await readScene()
      await setsBlock(side === 'customer' ? customer : shop, id)
      const answer = await mark(shop, id)
      assert.equal(answer.status, 204, answer.text)
      const marked = await marks(id)
      assert.isNotNull(marked.marked)
      const read = await readMark(shop, id, firstId)
      assert.equal(read.status, 204, read.text)
      const after = await marks(id)
      assert.isNull(after.marked)
    })
})

test.group('T-SHOP-023 who may mark', (group) => {
  useWorld(group)

  test('T-SHOP-023 the owner, a manager and an order fulfiller mark; a viewer and a catalog editor get 403 and nothing is marked', async ({
    assert,
  }) => {
    const { scene, id, shopId } = await readScene()
    for (const role of ['viewer', 'catalog_editor']) {
      const member = await memberOf({ shopId }, role)
      const party = shopParty(member.request, scene.shopSlug, id, member.userId)
      const answer = await mark(party, id)
      assert.equal(answer.status, 403, `${role}: ${answer.text}`)
      assert.equal(answer.body.code, 'FORBIDDEN', role)
      const after = await marks(id)
      assert.isNull(after.marked, role)
    }
    for (const role of ['manager', 'order_fulfiller']) {
      const member = await memberOf({ shopId }, role)
      const party = shopParty(member.request, scene.shopSlug, id, member.userId)
      const answer = await mark(party, id)
      assert.equal(answer.status, 204, `${role}: ${answer.text}`)
    }
    const owned = await createOwnerShop()
    const chat = await accountChat(owned.shopId, await insertUser())
    const browser = await signIn(owned.ownerId)
    const owner = shopParty(
      (method, path, body) => send(browser, method, path, body),
      owned.slug,
      chat.id,
      owned.ownerId
    )
    const answer = await mark(owner, chat.id)
    assert.equal(answer.status, 204, answer.text)
  })

  test('T-SHOP-023 a suspended shop marks in either mode; a closed one is 403 SHOP_NOT_ACTIVE', async ({
    assert,
  }) => {
    for (const mode of ['fulfill_existing', 'frozen'] as const) {
      const { shop, id, shopId } = await readScene()
      await setShopStatus(shopId, 'suspended', mode)
      const answer = await mark(shop, id)
      assert.equal(answer.status, 204, `${mode}: ${answer.text}`)
    }
    const { shop, id, shopId } = await readScene()
    await setShopStatus(shopId, 'closed')
    const answer = await mark(shop, id)
    assert.equal(answer.status, 403, answer.text)
    assert.equal(answer.body.code, 'SHOP_NOT_ACTIVE')
    const after = await marks(id)
    assert.isNull(after.marked)
  })

  test('T-SHOP-023 another shop’s chat is 404 with the body of an unknown ID, and nothing is marked or signalled [T-SEC-001]', async ({
    assert,
  }) => {
    const mine = await readScene()
    const theirs = await readScene()
    const { seen, stop } = listen()
    try {
      const foreign = await mark(mine.shop, theirs.id)
      const unknown = await mark(mine.shop, randomUUID())
      assert.equal(foreign.status, 404, foreign.text)
      assert.deepEqual(withoutRequestId(foreign.body), withoutRequestId(unknown.body))
      const after = await marks(theirs.id)
      assert.isNull(after.marked)
      await nextTurn()
      assert.lengthOf(seen, 0)
    } finally {
      stop()
    }
  })

  test('T-SHOP-023 chat off is 503, a query 400 and a body with a member 422; `{}` is taken', async ({
    assert,
  }) => {
    const { shop, id } = await readScene()
    const query = await shop.request('POST', `${unreadPath(shop, id)}?all=1`)
    assert.equal(query.status, 400, query.text)
    const extra = await shop.request('POST', unreadPath(shop, id), { unread: true })
    assert.equal(extra.status, 422, extra.text)
    assert.equal(extra.body.errors[0].code, 'unknown_field')
    const after = await marks(id)
    assert.isNull(after.marked)

    const empty = await shop.request('POST', unreadPath(shop, id), {})
    assert.equal(empty.status, 204, empty.text)

    const other = await readScene()
    await switchChatOff()
    const off = await mark(other.shop, other.id)
    assert.equal(off.status, 503, off.text)
    assert.equal(off.body.code, 'PROVIDER_UNAVAILABLE')
    const untouched = await marks(other.id)
    assert.isNull(untouched.marked)
  })
})
