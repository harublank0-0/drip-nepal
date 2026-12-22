import { randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import transmit from '@adonisjs/transmit/services/main'
import { mediaPublicUrl } from '#config/storefront'
import { UserFactory } from '#database/factories/user_factory'
import { shopUnreadConversations } from '#modules/messaging/queries'
import { imageSources } from '#shared/ui/image_sources'
import { verifiedVisitor } from '#tests/support/chat_guests'
import { call, customer, forgetMade, insertAccountOrder, setSetting } from '#tests/support/checkout'
import { send, signIn } from '#tests/support/courier_http'
import { useJobBoss } from '#tests/support/jobs'
import { listed, type Listed, type Shop } from '#tests/support/listings'
import {
  guestMessageValues,
  insertConversation,
  insertGuestConversation,
  insertUser,
  messageValues,
  type ConversationRef,
} from '#tests/support/schema_rows'
import { addMember, createOwnerShop, setShopStatus } from '#tests/support/shops'

/*
 * The shop's chat over the JSON API (docs/06 §13.8; 04a §14.4, §14.5; 07 §4.4, §4.5, §5.2; 01
 * FR-SHOP-015, 02 J-21; chat part C2): `listShopConversations` (`GET /api/v1/seller/shops/{shopSlug}/
 * conversations`), `listShopConversationMessages` (`GET …/{conversationId}/messages`),
 * `sendShopMessage` (`POST …/{conversationId}/messages`) and `markShopConversationRead`
 * (`POST …/{conversationId}/read`). The customer's side of the same conversations is
 * tests/functional/messaging/start_and_send.spec.ts and customer_reads.spec.ts, and the display
 * name member by member tests/unit/messaging/display_name.spec.ts.
 *
 * A conversation of the tests is written straight into the tables, as `startConversation` writes
 * one (the customer's first message, the conversation's times moved to it), so that the times are
 * the test's; the shop's own messages go through the API. A read mark moves in microseconds that a
 * JavaScript time cannot hold, so the tests compare the stored times in SQL or as text.
 *
 * - T-SHOP-017, the permission and the gates: the owner, a manager and an order fulfiller of an
 *   `active` shop list, read, mark and send; a catalog editor and a viewer get 403 `FORBIDDEN` on
 *   all four, whatever the query string, the body or the switch; a `suspended` shop reads and
 *   marks while `sendShopMessage` is 403 `SHOP_NOT_ACTIVE`, a `closed` one refuses all four.
 * - T-SHOP-017, `listShopConversations`: newest message first, 20 a page and the cursor, `filter`
 *   `unread` (a customer message newer than `shop_read_at`, to the microsecond), the display name,
 *   `started_from`, the newest card with its live values (an order card links the shop's own
 *   order page), none for a start from the cart or the checkout. A guest's conversation is listed
 *   with the name they typed, exactly as typed, and `is_guest` true, an account's with `false`; the
 *   list, its `unread` filter and `shopUnreadConversations` count the same conversations (chat part
 *   C3).
 * - T-SHOP-017, `listShopConversationMessages`: newest first, 30 a page, the cursor, the card, and
 *   no author; `written_as_guest` (chat part C3) is true on a customer message with no author in a
 *   conversation that has an account, false on the account's own, the shop's (`sendShopMessage`'s
 *   answer too) and every message of a chat that is still a guest's, and the customer's answers
 *   never have it.
 * - T-SHOP-017, `sendShopMessage`: the message, the times it moves, the signals, a repeated
 *   `client_message_id`, the body's refusals, and the customer's `unread`.
 * - T-SHOP-017, `markShopConversationRead`: the mark moves to the message's own `created_at`, only
 *   forward, with a signal only when it moved; an item card's ID moves it to the card's own
 *   `created_at`; a message of another conversation is 422.
 * - T-SHOP-017, `chat_enabled` off: the reads answer, the writes are 503 "Chat is paused.", after
 *   the permission and the gate and before the body.
 * - T-SHOP-017, privacy: the text of every seller answer and of every signal holds neither the
 *   customer's email, user ID, phone or name nor another order's number, nor a member's user ID;
 *   for a guest, neither their email, nor their browser's ID or token, nor the email the browser
 *   has verified.
 * - T-SEC-001: another shop's conversation answers 404 with the body of an unknown ID on all four,
 *   and a read mark of its real message changes nothing and sends no signal; a stranger gets the
 *   404 of an unknown shop.
 *
 * The limiter store commits on its own connection, so each test deletes the keys its customers
 * made (`forgetMade`, docs/10 §3.3).
 */

const LIST = (slug: string) => `/api/v1/seller/shops/${slug}/conversations`
const messagesPath = (slug: string, conversationId: string) =>
  `${LIST(slug)}/${conversationId}/messages`
const readPath = (slug: string, conversationId: string) => `${LIST(slug)}/${conversationId}/read`
const CUSTOMER_LIST = '/api/v1/conversations'

type Signal = { channel: string; payload: unknown }

// The chat signals Transmit broadcasts from now on; call `stop` in a `finally`.
function listen() {
  const seen: Signal[] = []
  const stop = transmit.on('broadcast', (message) => {
    if (message.channel.startsWith('chat/')) seen.push(message)
  })
  return { seen, stop }
}

const fields = (body: { errors?: { field: string; code: string }[] }) =>
  (body.errors ?? []).map((item) => [item.field, item.code])

// A problem body without its `request_id`, which differs per request.
const withoutRequestId = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([member]) => member !== 'request_id'))

// Every key of a JSON value, at any depth.
function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysOf)
  if (typeof value !== 'object' || value === null) return []
  return Object.entries(value).flatMap(([key, member]) => [key, ...keysOf(member)])
}

const ids = (body: { data: { id: string }[] }) => body.data.map((item) => item.id)

// A shop of its own, with its owner signed in.
async function sellerShop() {
  const made = await createOwnerShop()
  const shop: Shop = { id: made.shopId, slug: made.slug, name: made.name }
  return { shop, ownerId: made.ownerId, owner: await signIn(made.ownerId) }
}

// An active member of the shop with `role`, signed in.
async function memberOf(shopId: string, role: string) {
  const userId = await addMember(shopId, role)
  return { userId, browser: await signIn(userId) }
}

// A signed-in customer with the name the shop is to see as "Ram T.".
async function chatCustomer(fullName = 'Ram Bahadur Thapa') {
  const made = await customer()
  await db.from('users').where('id', made.user.id).update({ full_name: fullName })
  return made
}

// The ID of a new signed-in customer, for a conversation of their own.
async function newCustomerId() {
  const { user } = await chatCustomer()
  return user.id
}

// The database's own clock, as a JavaScript time (milliseconds), so that tests do not mix two clocks.
async function dbNow() {
  const result = await db.rawQuery('SELECT clock_timestamp() AS now')
  return result.rows[0].now as Date
}

type Started = ConversationRef & { messageId: string }

type StartOptions = {
  at?: Date
  startedFrom?: 'product' | 'order' | 'cart' | 'checkout'
  text?: string
}

/*
 * A conversation of `userId` with `shop`, as a start leaves it: the customer's first message at
 * `at`, the conversation's times moved to it, and nothing read by the shop.
 */
async function conversationOf(shop: Shop, userId: string, options: StartOptions = {}) {
  const at = options.at ?? (await dbNow())
  const conversation = await insertConversation(shop.id, {
    customer_user_id: userId,
    started_from: options.startedFrom ?? 'cart',
    last_message_at: at,
    last_customer_message_at: at,
    customer_read_at: at,
  })
  const [row] = await db
    .table('conversation_messages')
    .insert(
      messageValues(conversation, {
        body: options.text ?? 'Can you deliver to Pokhara by Friday?',
        created_at: at,
      })
    )
    .returning('id')
  const started: Started = { ...conversation, messageId: row.id as string }
  return started
}

type GuestStartOptions = StartOptions & { name?: string; email?: string; visitorId?: string }

/*
 * A guest's conversation with `shop`, as `conversationOf` makes an account's: the guest's first
 * message at `at`, the conversation's times moved to it, and nothing read by the shop. The guest
 * is the name they typed, and the browser `visitorId` when a test names one.
 */
async function guestConversationOf(shop: Shop, options: GuestStartOptions = {}) {
  const at = options.at ?? (await dbNow())
  const conversation = await insertGuestConversation(shop.id, {
    guest_name: options.name ?? 'Sita Shrestha',
    ...(options.email === undefined ? {} : { guest_email: options.email }),
    ...(options.visitorId === undefined ? {} : { started_visitor_id: options.visitorId }),
    started_from: options.startedFrom ?? 'cart',
    last_message_at: at,
    last_customer_message_at: at,
    customer_read_at: at,
  })
  const [row] = await db
    .table('conversation_messages')
    .insert(
      guestMessageValues(conversation, {
        body: options.text ?? 'Can you deliver to Pokhara by Friday?',
        created_at: at,
      })
    )
    .returning('id')
  return { ...conversation, messageId: row.id as string }
}

// A message of the customer after the start, written as `appendMessage` writes one.
async function customerSays(conversation: ConversationRef, text: string) {
  const [row] = await db
    .table('conversation_messages')
    .insert(messageValues(conversation, { body: text }))
    .returning('id')
  await db.rawQuery(
    `UPDATE conversations c
        SET last_message_at = m.created_at, last_customer_message_at = m.created_at,
            customer_read_at = m.created_at
       FROM conversation_messages m
      WHERE m.id = ? AND c.id = ?`,
    [row.id, conversation.id]
  )
  return row.id as string
}

// An item card in `conversation`, at `at`: a product or a shop order.
async function cardIn(
  conversation: ConversationRef,
  at: Date,
  reference: { product_id: string } | { shop_order_id: string }
) {
  const [row] = await db
    .table('conversation_messages')
    .insert(
      messageValues(conversation, {
        kind: 'item',
        body: null,
        client_message_id: null,
        created_at: at,
        ...reference,
      })
    )
    .returning('id')
  return row.id as string
}

// The shop has read up to a message: `shop_read_at` is that message's own `created_at`.
async function shopHasRead(conversationId: string, messageId: string) {
  await db.rawQuery(
    `UPDATE conversations c SET shop_read_at = m.created_at
       FROM conversation_messages m WHERE m.id = ? AND c.id = ?`,
    [messageId, conversationId]
  )
}

// The times of a conversation as text, so that the microseconds JavaScript drops are compared too.
async function timesOf(conversationId: string) {
  const result = await db.rawQuery(
    `SELECT last_message_at::text AS last_message, last_customer_message_at::text AS last_customer,
            last_shop_message_at::text AS last_shop, customer_read_at::text AS customer_read,
            shop_read_at::text AS shop_read
       FROM conversations WHERE id = ?`,
    [conversationId]
  )
  return result.rows[0] as Record<string, string | null>
}

// What the shop's chat holds: how many conversations and messages.
async function written(shopId: string) {
  const result = await db.rawQuery(
    `SELECT (SELECT count(*) FROM conversations WHERE shop_id = ?)::int AS conversations,
            (SELECT count(*) FROM conversation_messages WHERE shop_id = ?)::int AS messages`,
    [shopId, shopId]
  )
  return result.rows[0] as { conversations: number; messages: number }
}

// Whether the shop's mark is exactly the message's own `created_at`.
async function shopMarkIsAt(conversationId: string, messageId: string) {
  const result = await db.rawQuery(
    `SELECT c.shop_read_at = m.created_at AS same
       FROM conversations c, conversation_messages m WHERE c.id = ? AND m.id = ?`,
    [conversationId, messageId]
  )
  return result.rows[0].same as boolean
}

const sendBody = (text: string, clientMessageId = randomUUID()) => ({
  client_message_id: clientMessageId,
  body: text,
})

// The four operations of the shop on one conversation, as `[label, method, path, body]`.
function fourOperations(slug: string, conversationId: string, messageId: string) {
  return [
    ['listShopConversations', 'GET', LIST(slug), undefined],
    ['listShopConversationMessages', 'GET', messagesPath(slug, conversationId), undefined],
    ['sendShopMessage', 'POST', messagesPath(slug, conversationId), sendBody('Hello')],
    [
      'markShopConversationRead',
      'POST',
      readPath(slug, conversationId),
      { last_message_id: messageId },
    ],
  ] as const
}

// The card of a listed product in stock, as the shop reads it.
function liveCard(product: Listed, alt: string) {
  return {
    type: 'product',
    title: product.title,
    url: `/p/${product.slug}-${product.publicId.toLowerCase()}`,
    image: {
      src: imageSources({ 320: `p/${product.productId}/abc-320.webp` }, mediaPublicUrl).src,
      alt,
    },
    price: { amount_minor: 129900, currency: 'NPR' },
    availability: 'live',
  }
}

type Client = Awaited<ReturnType<typeof customer>>['client']

// One conversation of the customer's own list, as the customer's page reads it.
async function customersView(client: Client, id: string) {
  const response = await call(client, 'GET', CUSTOMER_LIST)
  const items = response.body.data as {
    id: string
    unread: boolean
    shop_read_at: string | null
  }[]
  return items.find((item) => item.id === id)
}

// The signals of one kind, as `[channel, payload]`, sorted by channel.
const signalsOf = (seen: Signal[]) =>
  seen
    .map((signal) => [signal.channel, signal.payload])
    .sort(([a], [b]) => String(a).localeCompare(String(b)))

test.group('T-SHOP-017 shop conversations: who may', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })
  group.each.teardown(forgetMade)

  test('T-SHOP-017 the {role} of an active shop lists, reads, marks and sends')
    .with([{ role: 'owner' }, { role: 'manager' }, { role: 'order_fulfiller' }])
    .run(async ({ assert }, { role }) => {
      const { shop, ownerId, owner } = await sellerShop()
      let browser = owner
      let userId = ownerId
      if (role !== 'owner') {
        const member = await memberOf(shop.id, role)
        browser = member.browser
        userId = member.userId
      }
      const { user, client } = await chatCustomer()
      const conversation = await conversationOf(shop, user.id)

      const list = await send(browser, 'GET', LIST(shop.slug))
      assert.equal(list.status, 200, list.text)
      assert.equal(list.headers.get('cache-control'), 'private, no-store')
      assert.deepEqual(ids(list.body), [conversation.id])
      assert.isTrue(list.body.data[0].unread)

      const read = await send(browser, 'GET', messagesPath(shop.slug, conversation.id))
      assert.equal(read.status, 200, read.text)
      assert.deepEqual(ids(read.body), [conversation.messageId])

      const marked = await send(browser, 'POST', readPath(shop.slug, conversation.id), {
        last_message_id: conversation.messageId,
      })
      assert.equal(marked.status, 204, marked.text)
      assert.equal(marked.text, '')
      assert.isTrue(await shopMarkIsAt(conversation.id, conversation.messageId))
      const afterMark = await send(browser, 'GET', LIST(shop.slug))
      assert.isFalse(afterMark.body.data[0].unread)

      const sent = await send(browser, 'POST', messagesPath(shop.slug, conversation.id), {
        client_message_id: randomUUID(),
        body: 'Yes, we can.',
      })
      assert.equal(sent.status, 201, sent.text)
      assert.equal(sent.body.data.side, 'shop')
      assert.equal(sent.body.data.body, 'Yes, we can.')
      // The author is stored, as the member who wrote, and never answered.
      const stored = await db.from('conversation_messages').where('id', sent.body.data.id).first()
      assert.equal(stored.author_user_id, userId)
      assert.equal(stored.author_side, 'shop')
      assert.notInclude(sent.text, userId)
      const view = await customersView(client, conversation.id)
      assert.isTrue(view?.unread)
    })

  test('T-SHOP-017 a catalog_editor and a viewer get 403 FORBIDDEN on all four, whatever the query string, the body or the switch, and nothing is written [T-SEC-001]', async ({
    assert,
  }) => {
    const { shop } = await sellerShop()
    const { user } = await chatCustomer()
    const conversation = await conversationOf(shop, user.id)
    const before = { counts: await written(shop.id), times: await timesOf(conversation.id) }
    const { seen, stop } = listen()
    try {
      for (const role of ['catalog_editor', 'viewer']) {
        const { browser } = await memberOf(shop.id, role)
        for (const chatEnabled of [true, false]) {
          await setSetting('chat_enabled', chatEnabled)
          for (const [label, method, path, body] of fourOperations(
            shop.slug,
            conversation.id,
            conversation.messageId
          )) {
            // The permission is checked before the switch, the query string and the body.
            const attempts: [string, unknown][] = [
              [path, body],
              [`${path}?x=1`, body],
            ]
            if (body !== undefined) attempts.push([path, { shop_id: randomUUID() }])
            for (const [attempt, sent] of attempts) {
              const response = await send(browser, method, attempt, sent)
              const where = `${role} ${label} ${attempt} chat ${chatEnabled}`
              assert.equal(response.status, 403, `${where}: ${response.text}`)
              assert.equal(response.body.code, 'FORBIDDEN', where)
            }
          }
        }
      }
      assert.deepEqual(await written(shop.id), before.counts)
      assert.deepEqual(await timesOf(conversation.id), before.times)
      await nextTurn()
      assert.lengthOf(seen, 0)
    } finally {
      stop()
    }
  })

  test('T-SHOP-017 another shop’s conversation is 404 with the body of an unknown ID on all four, a mark with its real message changes nothing, and no signal goes [T-SEC-001]', async ({
    assert,
  }) => {
    const mine = await sellerShop()
    const theirs = await sellerShop()
    const manager = await memberOf(mine.shop.id, 'manager')
    const foreign = await conversationOf(theirs.shop, await newCustomerId())
    // Mine has a conversation of its own, which its list shows and the foreign one never.
    const own = await conversationOf(mine.shop, await newCustomerId())
    const before = { counts: await written(theirs.shop.id), times: await timesOf(foreign.id) }
    const { seen, stop } = listen()
    try {
      for (const browser of [mine.owner, manager.browser]) {
        const list = await send(browser, 'GET', LIST(mine.shop.slug))
        assert.deepEqual(ids(list.body), [own.id])
        assert.notInclude(list.text, foreign.id)

        const operations = [
          ['listShopConversationMessages', 'GET', messagesPath, undefined],
          ['sendShopMessage', 'POST', messagesPath, sendBody('Hello from another shop')],
          ['markShopConversationRead', 'POST', readPath, { last_message_id: foreign.messageId }],
        ] as const
        for (const [label, method, path, body] of operations) {
          const response = await send(browser, method, path(mine.shop.slug, foreign.id), body)
          const unknown = await send(browser, method, path(mine.shop.slug, randomUUID()), body)
          assert.equal(response.status, 404, `${label}: ${response.text}`)
          assert.equal(response.body.code, 'NOT_FOUND', label)
          assert.deepEqual(withoutRequestId(response.body), withoutRequestId(unknown.body), label)
          assert.notInclude(response.text, foreign.id)
        }
        // A value that is not a UUID matches no route.
        const malformed = await send(browser, 'GET', messagesPath(mine.shop.slug, 'not-a-uuid'))
        assert.equal(malformed.status, 404)
      }
      assert.deepEqual(await written(theirs.shop.id), before.counts)
      assert.deepEqual(await timesOf(foreign.id), before.times)
      const after = await timesOf(foreign.id)
      assert.isNull(after.shop_read, 'the other shop’s mark is unchanged')
      assert.deepEqual(await written(mine.shop.id), { conversations: 1, messages: 1 })
      await nextTurn()
      assert.lengthOf(seen, 0)
    } finally {
      stop()
    }
  })

  test('T-SHOP-017 a stranger gets the 404 of an unknown shop on all four [T-SEC-001]', async ({
    assert,
  }) => {
    const { shop } = await sellerShop()
    const { user } = await chatCustomer()
    const conversation = await conversationOf(shop, user.id)
    const strangerUser = await UserFactory.create()
    const stranger = await signIn(strangerUser.id)
    for (const [label, method, path, body] of fourOperations(
      shop.slug,
      conversation.id,
      conversation.messageId
    )) {
      const response = await send(stranger, method, path, body)
      const unknown = await send(
        stranger,
        method,
        path.replace(`/shops/${shop.slug}/`, '/shops/no-such-shop/'),
        body
      )
      assert.equal(response.status, 404, `${label}: ${response.text}`)
      assert.deepEqual(withoutRequestId(response.body), withoutRequestId(unknown.body), label)
    }
    assert.deepEqual(await written(shop.id), { conversations: 1, messages: 1 })
  })
})

test.group('T-SHOP-017 listShopConversations', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })
  group.each.teardown(forgetMade)

  test('T-SHOP-017 the shop’s conversations, newest message first, member by member, with the display name and where each started', async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const elsewhere = await sellerShop()
    const ram = await chatCustomer('Ram Bahadur Thapa')
    const cher = await chatCustomer('Cher')
    const devanagari = await chatCustomer('राम थापा')
    const old = await conversationOf(shop, ram.user.id, {
      at: new Date(Date.UTC(2026, 10, 1, 9)),
      startedFrom: 'product',
      text: 'Is M true to size?',
    })
    const middle = await conversationOf(shop, cher.user.id, {
      at: new Date(Date.UTC(2026, 10, 1, 10)),
      startedFrom: 'checkout',
    })
    const newest = await conversationOf(shop, devanagari.user.id, {
      at: new Date(Date.UTC(2026, 10, 1, 11)),
      startedFrom: 'cart',
      text: 'x'.repeat(150),
    })
    await conversationOf(elsewhere.shop, ram.user.id)

    const response = await send(owner, 'GET', LIST(shop.slug))
    assert.equal(response.status, 200, response.text)
    assert.deepEqual(Object.keys(response.body), ['data', 'meta'])
    assert.deepEqual(response.body.meta, { limit: 20, next_cursor: null })
    assert.deepEqual(ids(response.body), [newest.id, middle.id, old.id])
    const [first, second, third] = response.body.data
    assert.deepEqual(Object.keys(first), [
      'id',
      'customer',
      'started_from',
      'last_message_at',
      'last_message_preview',
      'last_message_photo_count',
      'unread',
      'customer_read_at',
      'latest_item',
      'blocked_by_customer',
      'blocked_by_shop',
    ])
    assert.deepEqual(third, {
      id: old.id,
      customer: { display_name: 'Ram T.', is_guest: false },
      started_from: 'product',
      last_message_at: '2026-11-01T09:00:00.000Z',
      last_message_preview: 'Is M true to size?',
      last_message_photo_count: 0,
      unread: true,
      customer_read_at: '2026-11-01T09:00:00.000Z',
      latest_item: null,
      blocked_by_customer: false,
      blocked_by_shop: false,
    })
    assert.deepEqual(second.customer, { display_name: 'Cher', is_guest: false })
    assert.equal(second.started_from, 'checkout')
    assert.deepEqual(first.customer, { display_name: 'राम था.', is_guest: false })
    // The preview is the first 120 characters.
    assert.equal(first.last_message_preview, 'x'.repeat(120))
    // Only the display name of the customer: nothing else of their account.
    for (const hidden of ['Bahadur', 'Thapa', 'थापा', ram.user.email, ram.user.id, cher.user.id]) {
      assert.notInclude(response.text, hidden)
    }
  })

  test('T-SHOP-017 a guest’s conversation is listed with the name as typed and is_guest true, an account’s with false, and the list, the unread filter and the shop’s count hold the same conversations', async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const ram = await chatCustomer('Ram Bahadur Thapa')
    const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 12, minute))
    const account = await conversationOf(shop, ram.user.id, { at: at(1) })
    // Names that `customerDisplayName` would shorten: a guest's is shown as typed.
    const typed = await guestConversationOf(shop, { at: at(2), name: 'Sita Kumari Shrestha' })
    const devanagari = await guestConversationOf(shop, { at: at(3), name: 'सीता कुमारी श्रेष्ठ' })
    const read = await guestConversationOf(shop, { at: at(4), name: 'Gita' })
    await shopHasRead(read.id, read.messageId)

    const all = await send(owner, 'GET', LIST(shop.slug))
    assert.equal(all.status, 200, all.text)
    assert.deepEqual(ids(all.body), [read.id, devanagari.id, typed.id, account.id])
    assert.deepEqual(
      all.body.data.map((item: { customer: unknown }) => item.customer),
      [
        { display_name: 'Gita', is_guest: true },
        { display_name: 'सीता कुमारी श्रेष्ठ', is_guest: true },
        { display_name: 'Sita Kumari Shrestha', is_guest: true },
        { display_name: 'Ram T.', is_guest: false },
      ]
    )
    // A guest's row has the same eight members as an account's.
    assert.deepEqual(Object.keys(all.body.data[0]), Object.keys(all.body.data[3]))

    // The unread filter and the count the shared `chat` prop reads agree with the list.
    const unread = await send(owner, 'GET', `${LIST(shop.slug)}?filter=unread`)
    assert.equal(unread.status, 200, unread.text)
    assert.deepEqual(ids(unread.body), [devanagari.id, typed.id, account.id])
    assert.equal(await shopUnreadConversations(shop.id), 3)
    const listedUnread = all.body.data.filter((item: { unread: boolean }) => item.unread)
    assert.lengthOf(listedUnread, 3)

    // The thread of a guest's conversation reads, and the open conversation's own row is the list's.
    const thread = await send(owner, 'GET', messagesPath(shop.slug, typed.id))
    assert.equal(thread.status, 200, thread.text)
    assert.deepEqual(ids(thread.body), [typed.messageId])
  })

  test('T-SHOP-017 filter=unread keeps the conversations with a customer message newer than shop_read_at, to the microsecond', async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 12, minute))
    const never = await conversationOf(shop, await newCustomerId(), { at: at(1) })
    const read = await conversationOf(shop, await newCustomerId(), { at: at(2) })
    const behind = await conversationOf(shop, await newCustomerId(), { at: at(3) })
    const later = await conversationOf(shop, await newCustomerId(), { at: at(4) })
    // `read`: the shop's mark is the customer's last message. `behind`: one microsecond before it.
    await shopHasRead(read.id, read.messageId)
    await db.rawQuery(
      `UPDATE conversations SET shop_read_at = last_customer_message_at - interval '1 microsecond'
        WHERE id = ?`,
      [behind.id]
    )
    // `later`: the shop read it, then the customer wrote again.
    await shopHasRead(later.id, later.messageId)
    const newer = await customerSays(later, 'Are you there?')

    const all = await send(owner, 'GET', LIST(shop.slug))
    assert.deepEqual(
      all.body.data.map((item: { id: string; unread: boolean }) => [item.id, item.unread]),
      [
        [later.id, true],
        [behind.id, true],
        [read.id, false],
        [never.id, true],
      ]
    )
    const explicitAll = await send(owner, 'GET', `${LIST(shop.slug)}?filter=all`)
    assert.deepEqual(explicitAll.body, all.body)

    const unread = await send(owner, 'GET', `${LIST(shop.slug)}?filter=unread`)
    assert.equal(unread.status, 200, unread.text)
    assert.deepEqual(ids(unread.body), [later.id, behind.id, never.id])
    assert.isTrue(unread.body.data.every((item: { unread: boolean }) => item.unread))

    // Marking the newest message read clears the conversation from the filter.
    const marked = await send(owner, 'POST', readPath(shop.slug, later.id), {
      last_message_id: newer,
    })
    assert.equal(marked.status, 204, marked.text)
    const after = await send(owner, 'GET', `${LIST(shop.slug)}?filter=unread`)
    assert.deepEqual(ids(after.body), [behind.id, never.id])
  })

  test('T-SHOP-017 20 a page by default, the cursor gives the rest without repeats and is tied to its filter, and every other parameter is 400', async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const created: string[] = []
    // 21 conversations a minute apart (the pair is not unique, 04a §14.4).
    for (let minute = 0; minute < 21; minute++) {
      const at = new Date(Date.UTC(2026, 10, 1, 12, minute))
      const conversation = await insertConversation(shop.id, {
        last_message_at: at,
        last_customer_message_at: at,
      })
      created.push(conversation.id)
    }
    const newestFirst = [...created].reverse()

    const first = await send(owner, 'GET', LIST(shop.slug))
    assert.equal(first.status, 200, first.text)
    assert.deepEqual(ids(first.body), newestFirst.slice(0, 20))
    assert.equal(first.body.meta.limit, 20)
    assert.isString(first.body.meta.next_cursor)
    const cursor = encodeURIComponent(first.body.meta.next_cursor)
    const second = await send(owner, 'GET', `${LIST(shop.slug)}?cursor=${cursor}`)
    assert.equal(second.status, 200, second.text)
    assert.deepEqual(ids(second.body), [created[0]])
    assert.isNull(second.body.meta.next_cursor)

    // `limit` sets the page size.
    const small = await send(owner, 'GET', `${LIST(shop.slug)}?limit=5`)
    assert.lengthOf(small.body.data, 5)
    assert.equal(small.body.meta.limit, 5)

    // A cursor made for another filter is refused, and a filter's own cursor pages.
    const unreadFirst = await send(owner, 'GET', `${LIST(shop.slug)}?filter=unread&limit=5`)
    const unreadCursor = encodeURIComponent(unreadFirst.body.meta.next_cursor)
    const unreadSecond = await send(
      owner,
      'GET',
      `${LIST(shop.slug)}?filter=unread&limit=5&cursor=${unreadCursor}`
    )
    assert.equal(unreadSecond.status, 200, unreadSecond.text)
    assert.deepEqual(ids(unreadSecond.body), newestFirst.slice(5, 10))
    for (const query of [`cursor=${unreadCursor}`, `filter=all&cursor=${unreadCursor}`]) {
      const refused = await send(owner, 'GET', `${LIST(shop.slug)}?${query}`)
      assert.equal(refused.status, 400, query)
      assert.equal(refused.body.code, 'INVALID_QUERY_PARAMETER')
    }

    for (const query of [
      'filter=bogus',
      'filter=',
      'filter=ALL',
      'filter=all&filter=unread',
      'foo=1',
      'shop_slug=x',
      'limit=0',
      'limit=101',
      'limit=x',
      'limit=5.5',
      'cursor=garbage',
    ]) {
      const refused = await send(owner, 'GET', `${LIST(shop.slug)}?${query}`)
      assert.equal(refused.status, 400, `${query}: ${refused.text}`)
      assert.equal(refused.body.code, 'INVALID_QUERY_PARAMETER', query)
    }
  })

  test('T-SHOP-017 the latest card is read live: an order card links the shop’s own order page, a product card shows its listing, and a start from the cart or the checkout has none', async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const product = await listed(shop, { title: 'Linen kurta' })
    const { user } = await chatCustomer()
    const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 12, minute))

    const onProduct = await conversationOf(shop, user.id, { at: at(1), startedFrom: 'product' })
    await cardIn(onProduct, at(1), { product_id: product.productId })

    const order = await insertAccountOrder(user.id, [shop.id], { placedAt: new Date() })
    const number = order.shopOrders[0].number
    const onOrder = await conversationOf(shop, user.id, { at: at(2), startedFrom: 'order' })
    await cardIn(onOrder, at(2), { shop_order_id: order.shopOrders[0].id })

    // The newest card wins: a product card, then an order card, and the order is what the list shows.
    const both = await conversationOf(shop, user.id, { at: at(3), startedFrom: 'product' })
    await cardIn(both, at(3), { product_id: product.productId })
    await cardIn(both, new Date(at(3).getTime() + 1000), { shop_order_id: order.shopOrders[0].id })

    const fromCart = await conversationOf(shop, user.id, { at: at(4), startedFrom: 'cart' })
    const fromCheckout = await conversationOf(shop, user.id, { at: at(5), startedFrom: 'checkout' })

    const response = await send(owner, 'GET', LIST(shop.slug))
    assert.equal(response.status, 200, response.text)
    const byId = new Map<string, { started_from: string; latest_item: unknown }>(
      response.body.data.map((item: { id: string }) => [item.id, item])
    )
    const orderCard = {
      type: 'order',
      shop_order_number: number,
      url: `/seller/${shop.slug}/orders/${number}`,
    }
    assert.deepEqual(byId.get(onProduct.id)?.latest_item, liveCard(product, 'Linen kurta, front'))
    assert.deepEqual(byId.get(onOrder.id)?.latest_item, orderCard)
    assert.deepEqual(byId.get(both.id)?.latest_item, orderCard)
    // No card: the page draws `started_from` as a tag.
    assert.deepEqual(
      [byId.get(fromCart.id), byId.get(fromCheckout.id)].map((item) => [
        item?.started_from,
        item?.latest_item,
      ]),
      [
        ['cart', null],
        ['checkout', null],
      ]
    )
    // The customer's own page for the order is not the shop's.
    assert.notInclude(response.text, '/account/orders')

    // The card follows the product: unlisted since, it shows its title and nothing else.
    await db.from('product_listings').where('product_id', product.productId).delete()
    const after = await send(owner, 'GET', LIST(shop.slug))
    const unlisted = after.body.data.find((item: { id: string }) => item.id === onProduct.id)
    assert.deepEqual(unlisted.latest_item, {
      type: 'product',
      title: 'Linen kurta',
      url: null,
      image: null,
      price: null,
      availability: 'unavailable',
    })
  })
})

test.group('T-SHOP-017 listShopConversationMessages', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })
  group.each.teardown(forgetMade)

  test('T-SHOP-017 newest first, 30 a page, the cursor to older ones, sides told apart, an order card for the shop, and no author', async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const { user } = await chatCustomer()
    const author = await insertUser()
    const conversation = await conversationOf(shop, user.id, {
      at: new Date(Date.UTC(2026, 10, 1, 8)),
      startedFrom: 'order',
    })
    const order = await insertAccountOrder(user.id, [shop.id], { placedAt: new Date() })
    const cardId = await cardIn(conversation, new Date(Date.UTC(2026, 10, 1, 8, 0, 1)), {
      shop_order_id: order.shopOrders[0].id,
    })
    // 31 more messages a second apart, every fifth the shop's (4, 9, 14, 19, 24, 29).
    const made: string[] = []
    for (let second = 0; second < 31; second++) {
      const fromShop = second % 5 === 4
      const [row] = await db
        .table('conversation_messages')
        .insert(
          messageValues(conversation, {
            body: `Message ${second}`,
            created_at: new Date(Date.UTC(2026, 10, 1, 9, 0, second)),
            ...(fromShop ? { author_side: 'shop', author_user_id: author } : {}),
          })
        )
        .returning('id')
      made.push(row.id as string)
    }
    // The newest messages first, then the card, then the start: 33 rows in all.
    const expected = [...made].reverse().concat([cardId, conversation.messageId])

    const first = await send(owner, 'GET', messagesPath(shop.slug, conversation.id))
    assert.equal(first.status, 200, first.text)
    assert.equal(first.headers.get('cache-control'), 'private, no-store')
    assert.deepEqual(ids(first.body), expected.slice(0, 30))
    assert.equal(first.body.meta.limit, 30)
    assert.deepEqual(Object.keys(first.body.data[0]), [
      'id',
      'side',
      'kind',
      'body',
      'item',
      'photo_count',
      'photos',
      'created_at',
      'written_as_guest',
    ])
    const sides = first.body.data
      .slice(0, 5)
      .map((item: { side: string; body: string }) => [item.side, item.body])
    assert.deepEqual(sides, [
      ['customer', 'Message 30'],
      ['shop', 'Message 29'],
      ['customer', 'Message 28'],
      ['customer', 'Message 27'],
      ['customer', 'Message 26'],
    ])

    const cursor = encodeURIComponent(first.body.meta.next_cursor)
    const older = `${messagesPath(shop.slug, conversation.id)}?cursor=${cursor}`
    const second = await send(owner, 'GET', older)
    assert.equal(second.status, 200, second.text)
    assert.deepEqual(ids(second.body), expected.slice(30))
    assert.isNull(second.body.meta.next_cursor)
    // The order card is the shop's own page, and no author is named anywhere.
    const card = second.body.data[1]
    assert.equal(card.kind, 'item')
    assert.isNull(card.body)
    assert.deepEqual(card.item, {
      type: 'order',
      shop_order_number: order.shopOrders[0].number,
      url: `/seller/${shop.slug}/orders/${order.shopOrders[0].number}`,
    })
    const text = first.text + second.text
    assert.notInclude(text, author)
    assert.notInclude(text, user.id)
    assert.notInclude(text, 'author')

    // The parameter list is closed, and a cursor is tied to the conversation it was made for.
    const other = await conversationOf(shop, user.id)
    for (const query of ['limit=0', 'limit=101', 'foo=1', 'filter=all', 'cursor=garbage']) {
      const refused = await send(
        owner,
        'GET',
        `${messagesPath(shop.slug, conversation.id)}?${query}`
      )
      assert.equal(refused.status, 400, query)
      assert.equal(refused.body.code, 'INVALID_QUERY_PARAMETER')
    }
    const crossed = await send(
      owner,
      'GET',
      `${messagesPath(shop.slug, other.id)}?cursor=${cursor}`
    )
    assert.equal(crossed.status, 400, crossed.text)
    assert.equal(crossed.body.code, 'INVALID_QUERY_PARAMETER')
  })

  test('T-SHOP-017 written_as_guest is true on a customer message with no author in a conversation that has an account, false on everything else, and the customer’s answers never have it', async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const { user, client } = await chatCustomer()
    const at = (second: number) => new Date(Date.UTC(2026, 10, 1, 9, 0, second))

    // A guest's chat that moved into the account: what the guest wrote has no author, what the account's holder writes has one.
    const moved = await conversationOf(shop, user.id, {
      at: at(0),
      text: 'The account’s own first',
    })
    await db
      .table('conversation_messages')
      .insert(guestMessageValues(moved, { body: 'Written before the move', created_at: at(1) }))
    const order = await insertAccountOrder(user.id, [shop.id], { placedAt: new Date() })
    await db.table('conversation_messages').insert(
      guestMessageValues(moved, {
        kind: 'item',
        body: null,
        client_message_id: null,
        shop_order_id: order.shopOrders[0].id,
        created_at: at(2),
      })
    )
    await customerSays(moved, 'Written after the move')
    // A chat that is still a guest's: every message has no author, and none is "written as a guest" in particular.
    const still = await guestConversationOf(shop, { at: at(0) })
    await db
      .table('conversation_messages')
      .insert(guestMessageValues(still, { body: 'Still a guest', created_at: at(1) }))

    const shopSays = await send(
      owner,
      'POST',
      messagesPath(shop.slug, moved.id),
      sendBody('Yes, we can.')
    )
    assert.equal(shopSays.status, 201, shopSays.text)
    // The shop's own answer carries the member, false.
    assert.isFalse(shopSays.body.data.written_as_guest)

    const bodies = (body: {
      data: { body: string | null; kind: string; written_as_guest: boolean }[]
    }) => body.data.map((item) => [item.body ?? item.kind, item.written_as_guest])
    const movedRead = await send(owner, 'GET', messagesPath(shop.slug, moved.id))
    assert.equal(movedRead.status, 200, movedRead.text)
    assert.deepEqual(bodies(movedRead.body), [
      ['Yes, we can.', false],
      ['Written after the move', false],
      ['item', true],
      ['Written before the move', true],
      ['The account’s own first', false],
    ])
    const stillRead = await send(owner, 'GET', messagesPath(shop.slug, still.id))
    assert.equal(stillRead.status, 200, stillRead.text)
    assert.deepEqual(bodies(stillRead.body), [
      ['Still a guest', false],
      ['Can you deliver to Pokhara by Friday?', false],
    ])

    // The customer's own answers on the same conversation have the eight members and no mention of it.
    const customerRead = await call(client, 'GET', `${CUSTOMER_LIST}/${moved.id}/messages`)
    assert.equal(customerRead.status, 200, customerRead.text)
    for (const item of customerRead.body.data) {
      assert.deepEqual(Object.keys(item), [
        'id',
        'side',
        'kind',
        'body',
        'item',
        'photo_count',
        'photos',
        'created_at',
      ])
    }
    assert.notInclude(customerRead.text, 'written_as_guest')
    const customerSend = await call(client, 'POST', `${CUSTOMER_LIST}/${moved.id}/messages`, {
      client_message_id: randomUUID(),
      body: 'Thanks',
    })
    assert.equal(customerSend.status, 201, customerSend.text)
    assert.notInclude(customerSend.text, 'written_as_guest')
  })
})

test.group('T-SHOP-017 sendShopMessage', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })
  group.each.teardown(forgetMade)

  test('T-SHOP-017 a new message: 201 without its author, the three times on its created_at, a signal on both channels, and the customer’s unread', async ({
    assert,
  }) => {
    const { shop } = await sellerShop()
    const manager = await memberOf(shop.id, 'manager')
    const { user, client } = await chatCustomer()
    const conversation = await conversationOf(shop, user.id)
    const unreadAtStart = await customersView(client, conversation.id)
    assert.isFalse(unreadAtStart?.unread)
    const clientMessageId = randomUUID()
    const { seen, stop } = listen()
    try {
      const response = await send(
        manager.browser,
        'POST',
        messagesPath(shop.slug, conversation.id),
        {
          client_message_id: clientMessageId,
          body: '  Yes, we can deliver by Friday.  ',
        }
      )
      assert.equal(response.status, 201, response.text)
      assert.deepEqual(Object.keys(response.body), ['data'])
      const message = response.body.data
      assert.deepEqual(Object.keys(message), [
        'id',
        'side',
        'kind',
        'body',
        'item',
        'photo_count',
        'photos',
        'created_at',
        'written_as_guest',
      ])
      // The shop's own message is nobody's guest message.
      assert.isFalse(message.written_as_guest)
      assert.equal(message.side, 'shop')
      assert.equal(message.kind, 'message')
      assert.equal(message.body, 'Yes, we can deliver by Friday.')
      assert.isNull(message.item)
      assert.notInclude(response.text, manager.userId)

      const stored = await db.from('conversation_messages').where('id', message.id).firstOrFail()
      assert.equal(stored.author_user_id, manager.userId)
      assert.equal(stored.author_side, 'shop')
      assert.equal(stored.shop_id, shop.id)
      assert.equal(stored.conversation_id, conversation.id)
      assert.equal(stored.client_message_id, clientMessageId)
      assert.equal(message.created_at, stored.created_at.toISOString())

      // The conversation's last message, the shop's last message and the shop's read mark are the message's own time.
      const result = await db.rawQuery(
        `SELECT c.last_message_at = m.created_at AS last_message,
                c.last_shop_message_at = m.created_at AS last_shop,
                c.shop_read_at = m.created_at AS shop_read,
                c.last_customer_message_at < m.created_at AS customer_older,
                c.customer_read_at < m.created_at AS customer_unread
           FROM conversations c, conversation_messages m WHERE c.id = ? AND m.id = ?`,
        [conversation.id, message.id]
      )
      assert.deepEqual(result.rows[0], {
        last_message: true,
        last_shop: true,
        shop_read: true,
        customer_older: true,
        customer_unread: true,
      })

      await nextTurn()
      const signal = { type: 'message', conversation_id: conversation.id, message_id: message.id }
      assert.deepEqual(signalsOf(seen), [
        [`chat/conversations/${conversation.id}`, signal],
        [`chat/shops/${shop.id}`, signal],
      ])
      assert.notInclude(JSON.stringify(seen), manager.userId)
      assert.notInclude(JSON.stringify(seen), 'Friday')

      // The customer's page: a shop message newer than their mark, and the shop has read to it.
      const view = await customersView(client, conversation.id)
      assert.isTrue(view?.unread)
      assert.isNotNull(view?.shop_read_at)
    } finally {
      stop()
    }
  })

  test('T-SHOP-017 the same client_message_id again, by the same member or another, is 200 with the first message, and nothing is written or sent', async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const fulfiller = await memberOf(shop.id, 'order_fulfiller')
    const { user } = await chatCustomer()
    const conversation = await conversationOf(shop, user.id)
    const clientMessageId = randomUUID()
    const { seen, stop } = listen()
    try {
      const first = await send(
        owner,
        'POST',
        messagesPath(shop.slug, conversation.id),
        sendBody('Do you want it in black?', clientMessageId)
      )
      assert.equal(first.status, 201, first.text)
      await nextTurn()
      assert.lengthOf(seen, 2)
      const before = { counts: await written(shop.id), times: await timesOf(conversation.id) }

      for (const [browser, text] of [
        [owner, 'Do you want it in black?'],
        [owner, 'A different text'],
        [fulfiller.browser, 'Another member, the same key'],
      ] as const) {
        const again = await send(
          browser,
          'POST',
          messagesPath(shop.slug, conversation.id),
          sendBody(text, clientMessageId)
        )
        assert.equal(again.status, 200, again.text)
        assert.deepEqual(again.body, first.body)
      }
      assert.deepEqual(await written(shop.id), before.counts)
      assert.deepEqual(await timesOf(conversation.id), before.times)
      await nextTurn()
      assert.lengthOf(seen, 2, 'no signal for a repeat')
    } finally {
      stop()
    }
  })

  test('T-SHOP-017 a body, a client_message_id or an extra member that is refused is 422 on its field, before the conversation, and a query parameter is 400 [T-SEC-003]', async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const { user } = await chatCustomer()
    const conversation = await conversationOf(shop, user.id)
    const path = messagesPath(shop.slug, conversation.id)
    const before = { counts: await written(shop.id), times: await timesOf(conversation.id) }
    const valid = sendBody('Hello again')
    const cases: [string, Record<string, unknown>, string[][]][] = [
      ['an empty text', { ...valid, body: '' }, [['body', 'required']]],
      ['spaces only', { ...valid, body: '  \n ' }, [['body', 'required']]],
      ['2,001 characters', { ...valid, body: 'a'.repeat(2001) }, [['body', 'max_length']]],
      ['a NUL', { ...valid, body: 'a\u0000' }, [['body', 'invalid_character']]],
      [
        'a key that is not a UUID',
        { ...valid, client_message_id: '123' },
        [['client_message_id', 'uuid']],
      ],
      ['no key', { body: 'Hello' }, [['client_message_id', 'required']]],
      ['a shop_id', { ...valid, shop_id: randomUUID() }, [['shop_id', 'unknown_field']]],
      [
        'an author_user_id',
        { ...valid, author_user_id: randomUUID() },
        [['author_user_id', 'unknown_field']],
      ],
      ['a side', { ...valid, side: 'customer' }, [['side', 'unknown_field']]],
      [
        'a conversation_id',
        { ...valid, conversation_id: randomUUID() },
        [['conversation_id', 'unknown_field']],
      ],
    ]
    for (const [label, body, expected] of cases) {
      const response = await send(owner, 'POST', path, body)
      assert.equal(response.status, 422, `${label}: ${response.text}`)
      assert.equal(response.body.code, 'VALIDATION_FAILED', label)
      assert.deepEqual(fields(response.body), expected, label)
      // The body is read before the conversation, so another's is the same 422.
      const unknown = await send(owner, 'POST', messagesPath(shop.slug, randomUUID()), body)
      assert.equal(unknown.status, 422, label)
    }
    assert.deepEqual(await written(shop.id), before.counts)
    assert.deepEqual(await timesOf(conversation.id), before.times)

    // The 2,000th character is still welcome.
    const edge = await send(owner, 'POST', path, { ...valid, body: 'a'.repeat(2000) })
    assert.equal(edge.status, 201, edge.text)
    assert.equal(edge.body.data.body, 'a'.repeat(2000))

    const query = await send(owner, 'POST', `${path}?as=customer`, sendBody('Hello'))
    assert.equal(query.status, 400, query.text)
    assert.equal(query.body.code, 'INVALID_QUERY_PARAMETER')
  })
})

test.group('T-SHOP-017 markShopConversationRead', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })
  group.each.teardown(forgetMade)

  test('T-SHOP-017 the mark moves to the message’s own created_at and only forward, a signal goes on both channels only when it moved, and the customer sees the shop has read', async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const { user, client } = await chatCustomer()
    const conversation = await conversationOf(shop, user.id)
    const second = await customerSays(conversation, 'Second')
    const third = await customerSays(conversation, 'Third')
    const mark = (messageId: string) =>
      send(owner, 'POST', readPath(shop.slug, conversation.id), { last_message_id: messageId })
    const { seen, stop } = listen()
    try {
      const moved = await mark(second)
      assert.equal(moved.status, 204, moved.text)
      assert.isTrue(await shopMarkIsAt(conversation.id, second))
      await nextTurn()
      const signal = { type: 'read', conversation_id: conversation.id }
      assert.deepEqual(signalsOf(seen), [
        [`chat/conversations/${conversation.id}`, signal],
        [`chat/shops/${shop.id}`, signal],
      ])
      // The third message is newer than the mark, so the conversation is still unread.
      const list = await send(owner, 'GET', LIST(shop.slug))
      assert.isTrue(list.body.data[0].unread)

      // An older mark, and the same mark again, move nothing and send nothing.
      const times = await timesOf(conversation.id)
      for (const messageId of [conversation.messageId, second]) {
        const refused = await mark(messageId)
        assert.equal(refused.status, 204, refused.text)
        assert.isTrue(await shopMarkIsAt(conversation.id, second))
      }
      assert.deepEqual(await timesOf(conversation.id), times)
      await nextTurn()
      assert.lengthOf(seen, 2)

      const newest = await mark(third)
      assert.equal(newest.status, 204, newest.text)
      assert.isTrue(await shopMarkIsAt(conversation.id, third))
      await nextTurn()
      assert.lengthOf(seen, 4)
      const after = await send(owner, 'GET', LIST(shop.slug))
      assert.isFalse(after.body.data[0].unread)
      assert.isNotNull(after.body.data[0].customer_read_at)

      // The customer's page: what the shop has read up to, which "Seen" is drawn from.
      const seenByCustomer = await customersView(client, conversation.id)
      assert.isNotNull(seenByCustomer?.shop_read_at)
    } finally {
      stop()
    }
  })

  test('T-SHOP-017 an item card’s ID is a mark too: the mark moves to the card’s own created_at, and the message after the card stays unread', async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const product = await listed(shop, { title: 'Linen kurta' })
    const { user } = await chatCustomer()
    // A start from the product page, as `startConversation` writes it: the card, then the message.
    const at = await dbNow()
    const conversation = await conversationOf(shop, user.id, { at, startedFrom: 'product' })
    const card = await cardIn(conversation, new Date(at.getTime() - 1), {
      product_id: product.productId,
    })
    const mark = (messageId: string) =>
      send(owner, 'POST', readPath(shop.slug, conversation.id), { last_message_id: messageId })
    const { seen, stop } = listen()
    try {
      const marked = await mark(card)
      assert.equal(marked.status, 204, marked.text)
      assert.isTrue(await shopMarkIsAt(conversation.id, card))
      await nextTurn()
      const signal = { type: 'read', conversation_id: conversation.id }
      assert.deepEqual(signalsOf(seen), [
        [`chat/conversations/${conversation.id}`, signal],
        [`chat/shops/${shop.id}`, signal],
      ])
      // The customer's message is newer than the card, so the conversation is still unread.
      const list = await send(owner, 'GET', LIST(shop.slug))
      assert.isTrue(list.body.data[0].unread)

      // The message itself moves the mark on and clears it.
      const read = await mark(conversation.messageId)
      assert.equal(read.status, 204, read.text)
      assert.isTrue(await shopMarkIsAt(conversation.id, conversation.messageId))
      const after = await send(owner, 'GET', LIST(shop.slug))
      assert.isFalse(after.body.data[0].unread)
    } finally {
      stop()
    }
  })

  test('T-SHOP-017 a message of another conversation or an unknown one is 422 on last_message_id, a bad body is 422, and nothing changes or is sent', async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const elsewhere = await sellerShop()
    const { user } = await chatCustomer()
    const conversation = await conversationOf(shop, user.id)
    const sibling = await conversationOf(shop, user.id)
    const foreign = await conversationOf(elsewhere.shop, user.id)
    const path = readPath(shop.slug, conversation.id)
    const before = await timesOf(conversation.id)
    const { seen, stop } = listen()
    try {
      const ofSibling = await send(owner, 'POST', path, { last_message_id: sibling.messageId })
      const ofForeign = await send(owner, 'POST', path, { last_message_id: foreign.messageId })
      const unknown = await send(owner, 'POST', path, { last_message_id: randomUUID() })
      for (const response of [ofSibling, ofForeign, unknown]) {
        assert.equal(response.status, 422, response.text)
        assert.equal(response.body.code, 'VALIDATION_FAILED')
        assert.deepEqual(fields(response.body), [['last_message_id', 'invalid']])
      }
      // The answer is the same for all three, so it reveals nothing.
      assert.deepEqual(withoutRequestId(ofSibling.body), withoutRequestId(unknown.body))
      assert.deepEqual(withoutRequestId(ofForeign.body), withoutRequestId(unknown.body))

      const cases: [string, Record<string, unknown>, string[][]][] = [
        ['no message', {}, [['last_message_id', 'required']]],
        ['not a UUID', { last_message_id: '123' }, [['last_message_id', 'uuid']]],
        [
          'an extra member',
          { last_message_id: conversation.messageId, body: 'Hi' },
          [['body', 'unknown_field']],
        ],
      ]
      for (const [label, body, expected] of cases) {
        const response = await send(owner, 'POST', path, body)
        assert.equal(response.status, 422, `${label}: ${response.text}`)
        assert.deepEqual(fields(response.body), expected, label)
      }
      const query = await send(owner, 'POST', `${path}?x=1`, {
        last_message_id: conversation.messageId,
      })
      assert.equal(query.status, 400, query.text)
      assert.equal(query.body.code, 'INVALID_QUERY_PARAMETER')

      assert.deepEqual(await timesOf(conversation.id), before)
      const unmoved = await timesOf(conversation.id)
      assert.isNull(unmoved.shop_read)
      await nextTurn()
      assert.lengthOf(seen, 0)
    } finally {
      stop()
    }
  })
})

test.group('T-SHOP-017 the shop’s status and the chat switch', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })
  group.each.teardown(forgetMade)

  test(
    'T-SHOP-017 a suspended shop in {mode} mode reads and marks read, and sendShopMessage is 403 SHOP_NOT_ACTIVE with its status'
  )
    .with([{ mode: 'fulfill_existing' as const }, { mode: 'frozen' as const }])
    .run(async ({ assert }, { mode }) => {
      const { shop, owner } = await sellerShop()
      const fulfiller = await memberOf(shop.id, 'order_fulfiller')
      const { user } = await chatCustomer()
      const conversation = await conversationOf(shop, user.id)
      await setShopStatus(shop.id, 'suspended', mode)
      const { seen, stop } = listen()
      try {
        for (const browser of [owner, fulfiller.browser]) {
          const list = await send(browser, 'GET', LIST(shop.slug))
          assert.equal(list.status, 200, list.text)
          assert.deepEqual(ids(list.body), [conversation.id])
          const read = await send(browser, 'GET', messagesPath(shop.slug, conversation.id))
          assert.equal(read.status, 200, read.text)
          assert.deepEqual(ids(read.body), [conversation.messageId])
          const refused = await send(
            browser,
            'POST',
            messagesPath(shop.slug, conversation.id),
            sendBody('Are you there?')
          )
          assert.equal(refused.status, 403, refused.text)
          assert.equal(refused.body.code, 'SHOP_NOT_ACTIVE')
          assert.equal(refused.body.shop_status, 'suspended')
          assert.equal(refused.body.suspension_mode, mode)
        }
        assert.deepEqual(await written(shop.id), { conversations: 1, messages: 1 })
        await nextTurn()
        assert.lengthOf(seen, 0)

        // A mark changes only the shop's own read state, so a suspended shop's members still clear the dot (ruling R10).
        const marked = await send(fulfiller.browser, 'POST', readPath(shop.slug, conversation.id), {
          last_message_id: conversation.messageId,
        })
        assert.equal(marked.status, 204, marked.text)
        assert.isTrue(await shopMarkIsAt(conversation.id, conversation.messageId))
        await nextTurn()
        assert.lengthOf(seen, 2)
      } finally {
        stop()
      }
    })

  test('T-SHOP-017 a closed shop refuses all four, and a shop in review is open to its owner only, and not to send', async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const manager = await memberOf(shop.id, 'manager')
    const { user } = await chatCustomer()
    const conversation = await conversationOf(shop, user.id)

    await setShopStatus(shop.id, 'pending_review')
    const ownerList = await send(owner, 'GET', LIST(shop.slug))
    assert.equal(ownerList.status, 200, ownerList.text)
    assert.deepEqual(ids(ownerList.body), [conversation.id])
    const ownerSend = await send(
      owner,
      'POST',
      messagesPath(shop.slug, conversation.id),
      sendBody('Hello')
    )
    assert.equal(ownerSend.status, 403, ownerSend.text)
    assert.equal(ownerSend.body.code, 'SHOP_NOT_ACTIVE')
    const memberList = await send(manager.browser, 'GET', LIST(shop.slug))
    assert.equal(memberList.status, 403, memberList.text)
    assert.equal(memberList.body.code, 'SHOP_NOT_ACTIVE')

    await setShopStatus(shop.id, 'closed')
    for (const browser of [owner, manager.browser]) {
      for (const [label, method, path, body] of fourOperations(
        shop.slug,
        conversation.id,
        conversation.messageId
      )) {
        const response = await send(browser, method, path, body)
        assert.equal(response.status, 403, `${label}: ${response.text}`)
        assert.equal(response.body.code, 'SHOP_NOT_ACTIVE', label)
        assert.equal(response.body.shop_status, 'closed', label)
      }
    }
    assert.deepEqual(await written(shop.id), { conversations: 1, messages: 1 })
  })

  test('T-SHOP-017 while chat_enabled is off the reads answer and the writes are 503 "Chat is paused." with no Retry-After, after the permission and the gate and before the body and the conversation', async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const viewer = await memberOf(shop.id, 'viewer')
    const { user } = await chatCustomer()
    const conversation = await conversationOf(shop, user.id)
    const before = { counts: await written(shop.id), times: await timesOf(conversation.id) }
    await setSetting('chat_enabled', false)
    const { seen, stop } = listen()
    try {
      // The reads check no switch.
      const list = await send(owner, 'GET', LIST(shop.slug))
      assert.equal(list.status, 200, list.text)
      assert.deepEqual(ids(list.body), [conversation.id])
      const read = await send(owner, 'GET', messagesPath(shop.slug, conversation.id))
      assert.equal(read.status, 200, read.text)
      assert.deepEqual(ids(read.body), [conversation.messageId])

      // The body is bad and the conversation is unknown, yet the switch answers first.
      for (const [path, body] of [
        [messagesPath(shop.slug, conversation.id), sendBody('Hello')],
        [messagesPath(shop.slug, conversation.id), { body: '' }],
        [messagesPath(shop.slug, randomUUID()), { body: '' }],
        [readPath(shop.slug, conversation.id), { last_message_id: conversation.messageId }],
        [readPath(shop.slug, randomUUID()), {}],
      ] as const) {
        const response = await send(owner, 'POST', path, body)
        assert.equal(response.status, 503, `${path}: ${response.text}`)
        assert.equal(response.body.code, 'PROVIDER_UNAVAILABLE')
        assert.equal(response.body.detail, 'Chat is paused.')
        assert.isNull(response.headers.get('retry-after'))
        assert.notProperty(response.body, 'retry_after_seconds')
      }

      // The permission and the gate come first: a viewer is 403, a suspended shop's send is 403.
      const forbidden = await send(
        viewer.browser,
        'POST',
        messagesPath(shop.slug, conversation.id),
        sendBody('Hello')
      )
      assert.equal(forbidden.status, 403, forbidden.text)
      assert.equal(forbidden.body.code, 'FORBIDDEN')
      await setShopStatus(shop.id, 'suspended', 'frozen')
      const notActive = await send(
        owner,
        'POST',
        messagesPath(shop.slug, conversation.id),
        sendBody('Hello')
      )
      assert.equal(notActive.status, 403, notActive.text)
      assert.equal(notActive.body.code, 'SHOP_NOT_ACTIVE')
      // A mark is open to a suspended shop, so the switch is what stops it.
      const paused = await send(owner, 'POST', readPath(shop.slug, conversation.id), {
        last_message_id: conversation.messageId,
      })
      assert.equal(paused.status, 503, paused.text)

      assert.deepEqual(await written(shop.id), before.counts)
      assert.deepEqual(await timesOf(conversation.id), before.times)
      await nextTurn()
      assert.lengthOf(seen, 0)
    } finally {
      stop()
    }
  })
})

test.group('T-SHOP-017 what the shop never sees', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })
  group.each.teardown(forgetMade)

  test('T-SHOP-017 the text of every seller answer and of every signal holds neither the customer’s email, user ID, phone or name, nor another order’s number, nor a member’s user ID', async ({
    assert,
  }) => {
    const { shop, ownerId, owner } = await sellerShop()
    const elsewhere = await sellerShop()
    const manager = await memberOf(shop.id, 'manager')
    const { user } = await chatCustomer()
    const carded = await insertAccountOrder(user.id, [shop.id], { placedAt: new Date() })
    const uncarded = await insertAccountOrder(user.id, [shop.id], { placedAt: new Date() })
    const other = await insertAccountOrder(user.id, [elsewhere.shop.id], { placedAt: new Date() })
    const conversation = await conversationOf(shop, user.id, { startedFrom: 'order' })
    await cardIn(conversation, await dbNow(), { shop_order_id: carded.shopOrders[0].id })
    const newest = await customerSays(conversation, 'Where is my parcel?')

    const { seen, stop } = listen()
    try {
      const list = await send(owner, 'GET', LIST(shop.slug))
      const read = await send(owner, 'GET', messagesPath(shop.slug, conversation.id))
      const marked = await send(owner, 'POST', readPath(shop.slug, conversation.id), {
        last_message_id: newest,
      })
      const sent = await send(
        manager.browser,
        'POST',
        messagesPath(shop.slug, conversation.id),
        sendBody('It ships tomorrow.')
      )
      assert.equal(list.status, 200, list.text)
      assert.equal(read.status, 200, read.text)
      assert.equal(marked.status, 204, marked.text)
      assert.equal(sent.status, 201, sent.text)
      await nextTurn()
      assert.lengthOf(seen, 4, 'a read and a message, each on two channels')

      // The test can fail: the display name and the carded order are in what it reads.
      assert.equal(list.body.data[0].customer.display_name, 'Ram T.')
      assert.include(read.text, carded.shopOrders[0].number)

      const texts = [list.text, read.text, marked.text, sent.text, JSON.stringify(seen)]
      const hidden = [
        user.email,
        user.id,
        '9812345678',
        'Bahadur',
        'Thapa',
        uncarded.number,
        uncarded.shopOrders[0].number,
        other.number,
        other.shopOrders[0].number,
        manager.userId,
        ownerId,
      ]
      for (const text of texts) {
        for (const value of hidden) assert.notInclude(text, value)
      }
      for (const key of keysOf([list.body, read.body, sent.body, seen])) {
        assert.notMatch(key, /email|phone|user_id|address|full_name|author/)
      }
    } finally {
      stop()
    }
  })

  test('T-SHOP-017 for a guest, the text of every seller answer and of every signal holds neither their email, nor their browser’s ID or token, nor the email the browser has verified', async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const manager = await memberOf(shop.id, 'manager')
    const proved = `proved-${randomUUID()}@example.com`
    const typedEmail = `typed-${randomUUID()}@example.com`
    const browser = await verifiedVisitor(proved)
    const conversation = await guestConversationOf(shop, {
      name: 'Sita Shrestha',
      email: typedEmail,
      visitorId: browser.id,
    })

    const { seen, stop } = listen()
    try {
      const list = await send(owner, 'GET', LIST(shop.slug))
      const read = await send(owner, 'GET', messagesPath(shop.slug, conversation.id))
      const marked = await send(owner, 'POST', readPath(shop.slug, conversation.id), {
        last_message_id: conversation.messageId,
      })
      const sent = await send(
        manager.browser,
        'POST',
        messagesPath(shop.slug, conversation.id),
        sendBody('It ships tomorrow.')
      )
      assert.equal(list.status, 200, list.text)
      assert.equal(read.status, 200, read.text)
      assert.equal(marked.status, 204, marked.text)
      assert.equal(sent.status, 201, sent.text)
      await nextTurn()
      assert.lengthOf(seen, 4, 'a read and a message, each on two channels')

      // The test can fail: the typed name and the mark of a guest are in what it reads.
      assert.deepEqual(list.body.data[0].customer, {
        display_name: 'Sita Shrestha',
        is_guest: true,
      })

      const texts = [list.text, read.text, marked.text, sent.text, JSON.stringify(seen)]
      const hidden = [
        typedEmail,
        proved,
        browser.id,
        browser.token,
        browser.hash.toString('hex'),
        manager.userId,
      ]
      for (const text of texts) {
        for (const value of hidden) assert.notInclude(text, value)
      }
      for (const key of keysOf([list.body, read.body, sent.body, seen])) {
        assert.notMatch(key, /email|phone|user_id|address|full_name|author|visitor|verified/)
      }
    } finally {
      stop()
    }
  })
})
