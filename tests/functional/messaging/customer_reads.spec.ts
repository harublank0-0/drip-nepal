import { randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import transmit from '@adonisjs/transmit/services/main'
import { ProductFactory } from '#database/factories/product_factory'
import { mediaPublicUrl } from '#config/storefront'
import { imageSources } from '#shared/ui/image_sources'
import {
  call,
  customer,
  forgetMade,
  insertAccountOrder,
  setSetting,
  visitor,
} from '#tests/support/checkout'
import { useJobBoss } from '#tests/support/jobs'
import { activeShop, categoryRow, listed, type Listed, type Shop } from '#tests/support/listings'
import {
  insertConversation,
  insertUser,
  messageValues,
  type ConversationRef,
} from '#tests/support/schema_rows'
import { setShopStatus } from '#tests/support/shops'

/*
 * The customer's chat reads and read mark over the JSON API (docs/06 §13.8; 04a §14.4, §14.5;
 * 01 FR-SHOP-015, 02 J-21; chat part C2): `listMyConversations` (`GET /api/v1/conversations`),
 * `listConversationMessages` (`GET /api/v1/conversations/{conversationId}/messages`) and
 * `markConversationRead` (`POST /api/v1/conversations/{conversationId}/read`). The writes of the
 * same paths are `tests/functional/messaging/start_and_send.spec.ts`.
 *
 * The shop's own operations come with chat part C2's shop side, so a shop's message is written
 * here straight into the tables, as `appendMessage` writes one (its `created_at` from the
 * database's `clock_timestamp()`, the conversation's times moved to it). A read mark moves in
 * microseconds that a JavaScript time cannot hold, so the tests compare the stored times in SQL or
 * as text.
 *
 * - T-SHOP-016, `listMyConversations`: only the caller's, newest message first, 20 a page by
 *   default and the cursor giving the rest without repeats; `shop_slug`; `unread`, the preview and
 *   `shop_read_at`; the newest card; nothing names a member.
 * - T-SHOP-016, `listConversationMessages`: newest first, 30 a page by default, a cursor to older
 *   ones that does not skip or repeat messages stored with the same time; the three product cards
 *   (`live`, `sold_out`, `unavailable`) and an order card.
 * - T-SHOP-016, `markConversationRead`: the newest shop message clears `unread`; an older mark
 *   leaves a newer message unread and, when the mark is already past it, moves nothing and sends
 *   no signal; another conversation's message is 422 and changes nothing; `chat_enabled` off
 *   (reads answer, the mark is 503); a shop no longer `active` (the mark still moves, ruling R10).
 * - T-SEC-006: another customer's conversation is 404 with the body of an unknown ID on all three.
 *
 * The limiter store commits on its own connection, so each test deletes the keys its customers made
 * (`forgetMade`, docs/10 §3.3).
 */

const LIST = '/api/v1/conversations'
const messagesPath = (conversationId: string) => `${LIST}/${conversationId}/messages`
const readPath = (conversationId: string) => `${LIST}/${conversationId}/read`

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

type Client = Awaited<ReturnType<typeof customer>>['client']

// A conversation the customer starts with the shop from the cart, with its first message.
async function start(client: Client, shop: Shop, overrides: Record<string, unknown> = {}) {
  const response = await call(client, 'POST', LIST, {
    shop_slug: shop.slug,
    entry_point: 'cart',
    item: null,
    client_message_id: randomUUID(),
    body: 'Can you deliver to Pokhara by Friday?',
    ...overrides,
  })
  if (response.status !== 201 && response.status !== 200) {
    throw new Error(`startConversation answered ${response.status}: ${response.text}`)
  }
  return response.body.data.conversation_id as string
}

const send = (client: Client, conversationId: string, body: string) =>
  call(client, 'POST', messagesPath(conversationId), { client_message_id: randomUUID(), body })

// The status of a call that is still to answer.
async function statusOf(answer: Promise<{ status: number }>) {
  const { status } = await answer
  return status
}

// The first item of the customer's list: the conversation with the newest message.
async function newestListed(client: Client) {
  const response = await call(client, 'GET', LIST)
  return response.body.data[0]
}

/*
 * A message of the shop, written as `appendMessage` writes one: the time from the database's clock
 * and the conversation's `last_message_at`, `last_shop_message_at` and `shop_read_at` moved to it.
 */
async function shopSays(conversation: { id: string; shopId: string }, text: string) {
  const author = await insertUser()
  const [row] = await db
    .table('conversation_messages')
    .insert({
      conversation_id: conversation.id,
      shop_id: conversation.shopId,
      author_side: 'shop',
      author_user_id: author,
      kind: 'message',
      body: text,
      client_message_id: randomUUID(),
    })
    .returning('id')
  await db.rawQuery(
    `UPDATE conversations c
        SET last_message_at = m.created_at, last_shop_message_at = m.created_at,
            shop_read_at = m.created_at
       FROM conversation_messages m
      WHERE m.id = ? AND c.id = ?`,
    [row.id, conversation.id]
  )
  return { id: row.id as string, authorUserId: author }
}

// The two read marks as text, so that the microseconds JavaScript drops are compared too.
async function marks(conversationId: string) {
  const result = await db.rawQuery(
    `SELECT customer_read_at::text AS customer_read, shop_read_at::text AS shop_read
       FROM conversations WHERE id = ?`,
    [conversationId]
  )
  return result.rows[0] as { customer_read: string | null; shop_read: string | null }
}

// Whether the customer's mark is exactly the message's own `created_at`.
async function markIsAt(conversationId: string, messageId: string) {
  const result = await db.rawQuery(
    `SELECT c.customer_read_at = m.created_at AS same
       FROM conversations c, conversation_messages m WHERE c.id = ? AND m.id = ?`,
    [conversationId, messageId]
  )
  return result.rows[0].same as boolean
}

const messageIds = (body: { data: { id: string }[] }) => body.data.map((item) => item.id)

const productItem = (publicId: string) => ({ type: 'product', product_public_id: publicId })

// The card of a listed product in stock, as the customer reads it.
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

// The customer, a shop with a listed product, and the signed-in client.
async function scene() {
  const shop = await activeShop()
  const product = await listed(shop, { title: 'Linen kurta' })
  const { user, client } = await customer()
  return { shop, product, user, client }
}

// A message row of a conversation made straight in the table, at a given time.
const messageAt = (
  conversation: ConversationRef,
  createdAt: Date,
  values: Record<string, unknown> = {}
) => messageValues(conversation, { created_at: createdAt, ...values })

test.group('T-SHOP-016 listMyConversations', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })
  group.each.teardown(forgetMade)

  test('T-SHOP-016 only the caller’s conversations, newest first, 20 a page by default, and the cursor gives the rest without repeats [T-SEC-006]', async ({
    assert,
  }) => {
    const { shop, user, client } = await scene()
    const stranger = await customer()
    // 21 conversations of the caller, one minute apart (the pair is not unique, 04a §14.4), and one of a stranger.
    const ids: string[] = []
    for (let minute = 0; minute < 21; minute++) {
      const at = new Date(Date.UTC(2026, 10, 1, 12, minute))
      const conversation = await insertConversation(shop.id, {
        customer_user_id: user.id,
        last_message_at: at,
        last_customer_message_at: at,
      })
      ids.push(conversation.id)
    }
    const others = await insertConversation(shop.id, { customer_user_id: stranger.user.id })

    const first = await call(client, 'GET', LIST)
    assert.equal(first.status, 200, first.text)
    assert.equal(first.headers.get('cache-control'), 'private, no-store')
    assert.deepEqual(Object.keys(first.body), ['data', 'meta'])
    assert.lengthOf(first.body.data, 20)
    assert.equal(first.body.meta.limit, 20)
    assert.isString(first.body.meta.next_cursor)
    // Newest message first: the last made is the first listed.
    assert.deepEqual(messageIds(first.body), [...ids].reverse().slice(0, 20))

    const second = await call(
      client,
      'GET',
      `${LIST}?cursor=${encodeURIComponent(first.body.meta.next_cursor)}`
    )
    assert.equal(second.status, 200, second.text)
    assert.deepEqual(messageIds(second.body), [ids[0]])
    assert.isNull(second.body.meta.next_cursor)

    // Nothing of the stranger's, and nothing that names a user.
    assert.notInclude(first.text + second.text, others.id)
    assert.notInclude(first.text + second.text, stranger.user.id)
    assert.notInclude(first.text + second.text, user.id)
    assert.notInclude(first.text + second.text, 'author')

    // `limit` sets the page size, and a page is never longer than 100.
    const small = await call(client, 'GET', `${LIST}?limit=5`)
    assert.lengthOf(small.body.data, 5)
    assert.equal(small.body.meta.limit, 5)
    for (const limit of ['0', '101', 'x', '5.5']) {
      const refused = await call(client, 'GET', `${LIST}?limit=${limit}`)
      assert.equal(refused.status, 400, `limit=${limit}`)
      assert.equal(refused.body.code, 'INVALID_QUERY_PARAMETER')
    }

    // The stranger sees only their own.
    const theirs = await call(stranger.client, 'GET', LIST)
    assert.deepEqual(messageIds(theirs.body), [others.id])
  })

  test('T-SHOP-016 the shape of an item: twelve members, the shop with its page, and no member of the shop named', async ({
    assert,
  }) => {
    const { shop, user, client } = await scene()
    const conversationId = await start(client, shop, { body: 'Is M true to size?' })
    const response = await call(client, 'GET', LIST)
    assert.equal(response.status, 200, response.text)
    const [item] = response.body.data
    assert.deepEqual(Object.keys(item), [
      'id',
      'shop',
      'started_from',
      'last_message_at',
      'last_message_preview',
      'last_message_photo_count',
      'unread',
      'shop_read_at',
      'latest_item',
      'blocked_by_customer',
      'blocked_by_shop',
      'emails_stopped',
    ])
    const [row] = await db.from('conversations').where('id', conversationId)
    assert.deepEqual(item, {
      id: conversationId,
      shop: { name: shop.name, slug: shop.slug, url: `/shops/${shop.slug}` },
      started_from: 'cart',
      last_message_at: row.last_message_at.toISOString(),
      last_message_preview: 'Is M true to size?',
      last_message_photo_count: 0,
      unread: false,
      shop_read_at: null,
      latest_item: null,
      blocked_by_customer: false,
      blocked_by_shop: false,
      emails_stopped: false,
    })
    assert.notInclude(response.text, user.id)
  })

  test('T-SHOP-016 shop_slug keeps one shop’s conversations, in any case and any shop status; another slug gives an empty list', async ({
    assert,
  }) => {
    const { shop, client } = await scene()
    const other = await activeShop()
    const first = await start(client, shop)
    const second = await start(client, other)

    const all = await call(client, 'GET', LIST)
    assert.deepEqual(messageIds(all.body), [second, first], 'newest message first')

    // A message to the first shop moves its conversation to the top.
    assert.equal(await statusOf(send(client, first, 'One more thing')), 201)
    const moved = await call(client, 'GET', LIST)
    assert.deepEqual(messageIds(moved.body), [first, second])

    const onlyFirst = await call(client, 'GET', `${LIST}?shop_slug=${shop.slug.toUpperCase()}`)
    assert.equal(onlyFirst.status, 200, onlyFirst.text)
    assert.deepEqual(messageIds(onlyFirst.body), [first])
    const onlySecond = await call(client, 'GET', `${LIST}?shop_slug=${other.slug}`)
    assert.deepEqual(messageIds(onlySecond.body), [second])

    // A well-formed slug of no shop matches nothing.
    const none = await call(client, 'GET', `${LIST}?shop_slug=no-such-shop`)
    assert.equal(none.status, 200, none.text)
    assert.deepEqual(none.body, { data: [], meta: { limit: 20, next_cursor: null } })

    // The shop's status does not hide it from its customer.
    await setShopStatus(shop.id, 'suspended', 'frozen')
    const suspended = await call(client, 'GET', `${LIST}?shop_slug=${shop.slug}`)
    assert.deepEqual(messageIds(suspended.body), [first])

    // The parameter list is closed, and a cursor is tied to the filter it was made for.
    for (const query of ['shop_slug=a', 'shop_slug=bad_slug!', 'shop_slug=', 'foo=1']) {
      const refused = await call(client, 'GET', `${LIST}?${query}`)
      assert.equal(refused.status, 400, query)
      assert.equal(refused.body.code, 'INVALID_QUERY_PARAMETER')
    }
    const paged = await call(client, 'GET', `${LIST}?limit=1`)
    const cursor = encodeURIComponent(paged.body.meta.next_cursor)
    const reused = await call(
      client,
      'GET',
      `${LIST}?limit=1&shop_slug=${shop.slug}&cursor=${cursor}`
    )
    assert.equal(reused.status, 400, reused.text)
    assert.equal(reused.body.code, 'INVALID_QUERY_PARAMETER')
  })

  test('T-SHOP-016 unread is true while a shop message is newer than the customer’s read mark; the preview is the last text message cut to 120 characters; shop_read_at is given', async ({
    assert,
  }) => {
    const { shop, client } = await scene()
    const conversationId = await start(client, shop, { body: 'Is M true to size?' })
    const conversation = { id: conversationId, shopId: shop.id }
    const itemOf = () => newestListed(client)

    // Nothing from the shop yet: read, and the shop has not read anything.
    const quiet = await itemOf()
    assert.deepEqual([quiet.unread, quiet.shop_read_at], [false, null])

    // The shop answers: unread, with the shop's text as the preview and its read time given.
    const answer = await shopSays(conversation, 'Yes, M is true to size.')
    let item = await itemOf()
    assert.isTrue(item.unread)
    assert.equal(item.last_message_preview, 'Yes, M is true to size.')
    const [stored] = await db.from('conversation_messages').where('id', answer.id)
    assert.equal(item.shop_read_at, stored.created_at.toISOString())
    assert.equal(item.last_message_at, stored.created_at.toISOString())

    // The customer's own message moves the read mark to itself, which is later than the shop's.
    const sent = await send(client, conversationId, 'Thank you!')
    assert.equal(sent.status, 201, sent.text)
    item = await itemOf()
    assert.isFalse(item.unread)
    assert.equal(item.last_message_preview, 'Thank you!')

    // A shop message after that is unread again.
    await shopSays(conversation, 'You are welcome.')
    item = await itemOf()
    assert.isTrue(item.unread)

    // A long text is cut to its first 120 characters, counted in code points, with no mark added.
    const long = '😀'.repeat(150)
    assert.equal(await statusOf(send(client, conversationId, long)), 201)
    item = await itemOf()
    assert.equal(item.last_message_preview, '😀'.repeat(120))
    assert.lengthOf([...item.last_message_preview], 120)
    const ascii = 'a'.repeat(300)
    assert.equal(await statusOf(send(client, conversationId, ascii)), 201)
    item = await itemOf()
    assert.equal(item.last_message_preview, 'a'.repeat(120))
  })

  test('T-SHOP-016 latest_item is the newest card with its live values, and null for a conversation started from the cart', async ({
    assert,
  }) => {
    const { shop, product, user, client } = await scene()
    const shawl = await listed(shop, { title: 'Wool shawl' })

    const fromCart = await start(client, shop)
    const cart = await newestListed(client)
    assert.equal(cart.id, fromCart)
    assert.isNull(cart.latest_item)

    // The same pair: a card of the kurta, and then a newer one of the shawl.
    for (const [item, body] of [
      [product, 'About the kurta'],
      [shawl, 'About the shawl'],
    ] as const) {
      const again = await call(client, 'POST', LIST, {
        shop_slug: shop.slug,
        entry_point: 'product',
        item: productItem(item.publicId),
        client_message_id: randomUUID(),
        body,
      })
      assert.equal(again.status, 200, again.text)
    }
    let listedOne = await newestListed(client)
    assert.deepEqual(listedOne.latest_item, liveCard(shawl, 'Wool shawl, front'))

    // An order card is the newest now: the customer's own page for the order.
    const order = await insertAccountOrder(user.id, [shop.id], { placedAt: new Date() })
    const asked = await call(client, 'POST', LIST, {
      shop_slug: shop.slug,
      entry_point: 'order',
      item: { type: 'order', shop_order_number: order.shopOrders[0].number },
      client_message_id: randomUUID(),
      body: 'Where is my parcel?',
    })
    assert.equal(asked.status, 200, asked.text)
    listedOne = await newestListed(client)
    assert.deepEqual(listedOne.latest_item, {
      type: 'order',
      shop_order_number: order.shopOrders[0].number,
      url: `/account/orders/${order.number}`,
    })
  })

  test('T-SHOP-016 signed out is 401, and the list answers while chat_enabled is off or the shop is suspended', async ({
    assert,
  }) => {
    const { shop, client } = await scene()
    const conversationId = await start(client, shop)
    const guest = await visitor()
    const signedOut = await call(guest, 'GET', LIST)
    assert.equal(signedOut.status, 401, signedOut.text)
    assert.equal(signedOut.body.code, 'UNAUTHENTICATED')

    await setSetting('chat_enabled', false)
    await setShopStatus(shop.id, 'suspended', 'frozen')
    const paused = await call(client, 'GET', LIST)
    assert.equal(paused.status, 200, paused.text)
    assert.deepEqual(messageIds(paused.body), [conversationId])
  })
})

test.group('T-SHOP-016 listConversationMessages', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })
  group.each.teardown(forgetMade)

  test('T-SHOP-016 newest first, 30 a page by default, and a cursor to older messages without repeats', async ({
    assert,
  }) => {
    const { shop, user, client } = await scene()
    const conversation = await insertConversation(shop.id, { customer_user_id: user.id })
    // 35 messages one second apart, written oldest first: m1 is the oldest.
    for (let second = 1; second <= 35; second++) {
      await db.table('conversation_messages').insert(
        messageAt(conversation, new Date(Date.UTC(2026, 10, 1, 12, 0, second)), {
          body: `m${second}`,
        })
      )
    }

    const first = await call(client, 'GET', messagesPath(conversation.id))
    assert.equal(first.status, 200, first.text)
    assert.equal(first.headers.get('cache-control'), 'private, no-store')
    assert.deepEqual(Object.keys(first.body), ['data', 'meta'])
    assert.equal(first.body.meta.limit, 30)
    assert.deepEqual(
      first.body.data.map((item: { body: string }) => item.body),
      Array.from({ length: 30 }, (_, index) => `m${35 - index}`)
    )
    assert.deepEqual(Object.keys(first.body.data[0]), [
      'id',
      'side',
      'kind',
      'body',
      'item',
      'photo_count',
      'photos',
      'created_at',
    ])
    assert.equal(first.body.data[0].created_at, '2026-11-01T12:00:35.000Z')
    assert.notInclude(first.text, user.id)
    assert.notInclude(first.text, 'author')

    const older = await call(
      client,
      'GET',
      `${messagesPath(conversation.id)}?cursor=${encodeURIComponent(first.body.meta.next_cursor)}`
    )
    assert.equal(older.status, 200, older.text)
    assert.deepEqual(
      older.body.data.map((item: { body: string }) => item.body),
      ['m5', 'm4', 'm3', 'm2', 'm1']
    )
    assert.isNull(older.body.meta.next_cursor)

    const small = await call(client, 'GET', `${messagesPath(conversation.id)}?limit=10`)
    assert.lengthOf(small.body.data, 10)
    for (const query of ['limit=0', 'limit=101', 'cursor=nope', 'foo=1']) {
      const refused = await call(client, 'GET', `${messagesPath(conversation.id)}?${query}`)
      assert.equal(refused.status, 400, query)
      assert.equal(refused.body.code, 'INVALID_QUERY_PARAMETER')
    }
  })

  test('T-SHOP-016 messages stored with the same time are paged by their ID, none skipped or repeated', async ({
    assert,
  }) => {
    const { shop, user, client } = await scene()
    const conversation = await insertConversation(shop.id, { customer_user_id: user.id })
    const same = new Date(Date.UTC(2026, 10, 1, 12, 0, 0))
    for (const body of ['a', 'b', 'c', 'd', 'e']) {
      await db.table('conversation_messages').insert(messageAt(conversation, same, { body }))
    }
    const stored = await db
      .from('conversation_messages')
      .where('conversation_id', conversation.id)
      .orderBy('id', 'desc')
      .select('id')
    const expected = stored.map((row) => row.id)

    const seen: string[] = []
    let cursor: string | null = null
    for (let page = 0; page < 5; page++) {
      const query: string = `limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
      const response = await call(client, 'GET', `${messagesPath(conversation.id)}?${query}`)
      assert.equal(response.status, 200, response.text)
      seen.push(...messageIds(response.body))
      cursor = response.body.meta.next_cursor
      if (!cursor) break
    }
    assert.deepEqual(seen, expected)
  })

  test('T-SHOP-016 a product card is live, sold_out or unavailable (the title only); an order card links the account page', async ({
    assert,
  }) => {
    const { shop, product, user, client } = await scene()
    const soldOut = await listed(shop, { title: 'Wool shawl', inStock: false, min: 250000 })
    // A product that is not listed now: no `product_listings` row.
    const category = await categoryRow('t-shirts')
    const unlisted = await ProductFactory.merge({
      shopId: shop.id,
      categoryId: category.id,
      title: 'Cotton scarf',
    })
      .apply('published')
      .create()
    const order = await insertAccountOrder(user.id, [shop.id], { placedAt: new Date() })
    const conversation = await insertConversation(shop.id, { customer_user_id: user.id })
    const cards = [
      { product_id: product.productId },
      { product_id: soldOut.productId },
      { product_id: unlisted.id },
      { shop_order_id: order.shopOrders[0].id },
    ]
    for (const [index, reference] of cards.entries()) {
      await db.table('conversation_messages').insert(
        messageAt(conversation, new Date(Date.UTC(2026, 10, 1, 12, 0, index)), {
          kind: 'item',
          body: null,
          client_message_id: null,
          ...reference,
        })
      )
    }
    await db
      .table('conversation_messages')
      .insert(messageAt(conversation, new Date(Date.UTC(2026, 10, 1, 12, 0, 10)), { body: 'Hi' }))

    const response = await call(client, 'GET', messagesPath(conversation.id))
    assert.equal(response.status, 200, response.text)
    const items = response.body.data as { kind: string; body: string | null; item: unknown }[]
    assert.deepEqual(
      items.map((item) => item.kind),
      ['message', 'item', 'item', 'item', 'item']
    )
    assert.isNull(items[0].item)
    assert.equal(items[0].body, 'Hi')
    // Newest first: the order card, the unlisted product, the sold-out product, the live one.
    assert.deepEqual(items[1].item, {
      type: 'order',
      shop_order_number: order.shopOrders[0].number,
      url: `/account/orders/${order.number}`,
    })
    assert.deepEqual(items[2].item, {
      type: 'product',
      title: 'Cotton scarf',
      url: null,
      image: null,
      price: null,
      availability: 'unavailable',
    })
    assert.deepEqual(items[3].item, {
      ...liveCard(soldOut, 'Wool shawl, front'),
      price: { amount_minor: 250000, currency: 'NPR' },
      availability: 'sold_out',
    })
    assert.deepEqual(items[4].item, liveCard(product, 'Linen kurta, front'))
    for (const item of items.slice(1)) assert.isNull(item.body)

    // The card follows the product: unlisted since, it shows its title and nothing else.
    await db.from('product_listings').where('product_id', product.productId).delete()
    const after = await call(client, 'GET', messagesPath(conversation.id))
    assert.deepEqual(after.body.data[4].item, {
      type: 'product',
      title: 'Linen kurta',
      url: null,
      image: null,
      price: null,
      availability: 'unavailable',
    })
  })

  test('T-SHOP-016 a shop’s messages and the customer’s are told apart by side, and no member is named', async ({
    assert,
  }) => {
    const { shop, client } = await scene()
    const conversationId = await start(client, shop, { body: 'Hello shop' })
    const answer = await shopSays({ id: conversationId, shopId: shop.id }, 'Hello customer')

    const response = await call(client, 'GET', messagesPath(conversationId))
    assert.equal(response.status, 200, response.text)
    assert.deepEqual(
      response.body.data.map((item: { side: string; body: string }) => [item.side, item.body]),
      [
        ['shop', 'Hello customer'],
        ['customer', 'Hello shop'],
      ]
    )
    assert.notInclude(response.text, answer.authorUserId)
    assert.notInclude(response.text, 'author')
  })

  test('T-SHOP-016 the messages answer while chat_enabled is off and while the shop is suspended; signed out is 401', async ({
    assert,
  }) => {
    const { shop, client } = await scene()
    const conversationId = await start(client, shop)
    const guest = await visitor()
    const signedOut = await call(guest, 'GET', messagesPath(conversationId))
    assert.equal(signedOut.status, 401, signedOut.text)
    assert.equal(signedOut.body.code, 'UNAUTHENTICATED')

    await setSetting('chat_enabled', false)
    await setShopStatus(shop.id, 'suspended', 'frozen')
    const response = await call(client, 'GET', messagesPath(conversationId))
    assert.equal(response.status, 200, response.text)
    assert.lengthOf(response.body.data, 1)
  })
})

test.group('T-SHOP-016 markConversationRead', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })
  group.each.teardown(forgetMade)

  // A conversation the customer started, with two answers of the shop that the customer has not read.
  async function answered() {
    const { shop, user, client } = await scene()
    const conversationId = await start(client, shop, { body: 'Is M true to size?' })
    const conversation = { id: conversationId, shopId: shop.id }
    const first = await shopSays(conversation, 'Yes, M is true to size.')
    const second = await shopSays(conversation, 'We can deliver tomorrow.')
    return { shop, user, client, conversationId, first: first.id, second: second.id }
  }

  const mark = (client: Client, conversationId: string, lastMessageId: string) =>
    call(client, 'POST', readPath(conversationId), { last_message_id: lastMessageId })

  async function unreadOf(client: Client) {
    const item = await newestListed(client)
    return item.unread as boolean
  }

  test('T-SHOP-016 a mark with the newest shop message is 204, moves customer_read_at to its created_at and clears unread, and both channels hear it', async ({
    assert,
  }) => {
    const { shop, client, conversationId, second } = await answered()
    assert.isTrue(await unreadOf(client))
    const before = await marks(conversationId)
    const { seen, stop } = listen()
    try {
      const response = await mark(client, conversationId, second)
      assert.equal(response.status, 204, response.text)
      assert.equal(response.text, '')
      assert.isTrue(await markIsAt(conversationId, second))
      assert.isFalse(await unreadOf(client))
      // Only the customer's own mark moved.
      const after = await marks(conversationId)
      assert.equal(after.shop_read, before.shop_read)
      assert.notEqual(after.customer_read, before.customer_read)

      await nextTurn()
      const payload = { type: 'read', conversation_id: conversationId }
      assert.sameDeepMembers(seen, [
        { channel: `chat/shops/${shop.id}`, payload },
        { channel: `chat/conversations/${conversationId}`, payload },
      ])
    } finally {
      stop()
    }
  })

  test('T-SHOP-016 a mark with an older message leaves the newer one unread, and a mark older than the current one moves nothing and sends no signal', async ({
    assert,
  }) => {
    const { client, conversationId, first, second } = await answered()
    const { seen, stop } = listen()
    try {
      // The page showed only the first answer: the second stays unread.
      assert.equal(await statusOf(mark(client, conversationId, first)), 204)
      assert.isTrue(await markIsAt(conversationId, first))
      assert.isTrue(await unreadOf(client), 'the newer message is still unread')
      await nextTurn()
      assert.lengthOf(seen, 2)

      assert.equal(await statusOf(mark(client, conversationId, second)), 204)
      assert.isTrue(await markIsAt(conversationId, second))
      assert.isFalse(await unreadOf(client))
      await nextTurn()
      assert.lengthOf(seen, 4)

      // A stale page marks the older message: the mark stays where it is, with no signal.
      const current = await marks(conversationId)
      const stale = await mark(client, conversationId, first)
      assert.equal(stale.status, 204, stale.text)
      assert.deepEqual(await marks(conversationId), current)
      assert.isFalse(await unreadOf(client))
      // The same message again moves nothing either.
      assert.equal(await statusOf(mark(client, conversationId, second)), 204)
      assert.deepEqual(await marks(conversationId), current)
      await nextTurn()
      assert.lengthOf(seen, 4, 'no signal for a mark that did not move')
    } finally {
      stop()
    }
  })

  test('T-SHOP-016 a shop message that arrives after the page drew stays unread', async ({
    assert,
  }) => {
    const { shop, client, conversationId, second } = await answered()
    assert.equal(await statusOf(mark(client, conversationId, second)), 204)
    assert.isFalse(await unreadOf(client))
    // A third answer arrives, and the customer's page, which still shows the second, marks it again.
    const third = await shopSays({ id: conversationId, shopId: shop.id }, 'Anything else?')
    assert.isTrue(await unreadOf(client))
    assert.equal(await statusOf(mark(client, conversationId, second)), 204)
    assert.isTrue(await unreadOf(client), 'the mark is never moved to "now"')
    assert.equal(await statusOf(mark(client, conversationId, third.id)), 204)
    assert.isFalse(await unreadOf(client))
  })

  test('T-SHOP-016 a last_message_id that is no message of this conversation is 422 on that field, and nothing changes or is sent', async ({
    assert,
  }) => {
    const { shop, user, client, conversationId } = await answered()
    // Another conversation of the same customer, and another customer's.
    const mine = await insertConversation(shop.id, { customer_user_id: user.id })
    const [mineMessage] = await db
      .table('conversation_messages')
      .insert(messageValues(mine))
      .returning('id')
    const stranger = await customer()
    const theirs = await insertConversation(shop.id, { customer_user_id: stranger.user.id })
    const [theirMessage] = await db
      .table('conversation_messages')
      .insert(messageValues(theirs))
      .returning('id')

    const before = await marks(conversationId)
    const { seen, stop } = listen()
    try {
      for (const lastMessageId of [mineMessage.id, theirMessage.id, randomUUID()]) {
        const response = await mark(client, conversationId, lastMessageId)
        assert.equal(response.status, 422, response.text)
        assert.equal(response.body.code, 'VALIDATION_FAILED')
        assert.deepEqual(fields(response.body), [['last_message_id', 'invalid']])
      }
      // The same answer for each, so it reveals nothing about which IDs exist.
      const foreign = await mark(client, conversationId, theirMessage.id)
      const unknown = await mark(client, conversationId, randomUUID())
      assert.deepEqual(withoutRequestId(foreign.body), withoutRequestId(unknown.body))
      assert.deepEqual(await marks(conversationId), before)
      await nextTurn()
      assert.lengthOf(seen, 0)
    } finally {
      stop()
    }
  })

  test('T-SHOP-016 the body: a missing or malformed last_message_id is 422, an extra member [T-SEC-003] and a query parameter are refused', async ({
    assert,
  }) => {
    const { client, conversationId, second } = await answered()
    const before = await marks(conversationId)
    const cases: [string, Record<string, unknown>, string[][]][] = [
      ['no member', {}, [['last_message_id', 'required']]],
      ['not a UUID', { last_message_id: '123' }, [['last_message_id', 'uuid']]],
      ['a side', { last_message_id: second, side: 'shop' }, [['side', 'unknown_field']]],
      [
        'a customer_read_at',
        { last_message_id: second, customer_read_at: '2030-01-01T00:00:00Z' },
        [['customer_read_at', 'unknown_field']],
      ],
    ]
    for (const [label, body, expected] of cases) {
      const response = await call(client, 'POST', readPath(conversationId), body)
      assert.equal(response.status, 422, `${label}: ${response.text}`)
      assert.deepEqual(fields(response.body), expected, label)
    }
    const query = await call(client, 'POST', `${readPath(conversationId)}?as=shop`, {
      last_message_id: second,
    })
    assert.equal(query.status, 400, query.text)
    assert.equal(query.body.code, 'INVALID_QUERY_PARAMETER')
    assert.deepEqual(await marks(conversationId), before)
  })

  test('T-SHOP-016 while chat_enabled is off the reads answer and the mark is 503 "Chat is paused." with no Retry-After, and moves nothing', async ({
    assert,
  }) => {
    const { client, conversationId, second } = await answered()
    const before = await marks(conversationId)
    await setSetting('chat_enabled', false)
    const { seen, stop } = listen()
    try {
      const list = await call(client, 'GET', LIST)
      assert.equal(list.status, 200, list.text)
      assert.isTrue(list.body.data[0].unread)
      const messages = await call(client, 'GET', messagesPath(conversationId))
      assert.equal(messages.status, 200, messages.text)

      // The switch answers before the body and the conversation, as for every chat write.
      for (const path of [readPath(conversationId), readPath(randomUUID())]) {
        const paused = await call(client, 'POST', path, { last_message_id: second })
        assert.equal(paused.status, 503, paused.text)
        assert.equal(paused.body.code, 'PROVIDER_UNAVAILABLE')
        assert.equal(paused.body.detail, 'Chat is paused.')
        assert.isNull(paused.headers.get('retry-after'))
      }
      const badBody = await call(client, 'POST', readPath(conversationId), {})
      assert.equal(badBody.status, 503, badBody.text)
      assert.deepEqual(await marks(conversationId), before)
      await nextTurn()
      assert.lengthOf(seen, 0)
    } finally {
      stop()
    }
  })

  test('T-SHOP-016 a shop that is no longer active does not stop the mark: 204, and the mark moves (ruling R10)', async ({
    assert,
  }) => {
    for (const [status, mode] of [
      ['suspended', 'frozen'],
      ['suspended', 'fulfill_existing'],
      ['closed', null],
    ] as const) {
      const { shop, client, conversationId, second } = await answered()
      await setShopStatus(shop.id, status, mode)
      const { seen, stop } = listen()
      try {
        const response = await mark(client, conversationId, second)
        assert.equal(response.status, 204, `${status} ${mode}: ${response.text}`)
        assert.isTrue(await markIsAt(conversationId, second))
        assert.isFalse(await unreadOf(client))
        await nextTurn()
        assert.lengthOf(seen, 2)
      } finally {
        stop()
      }
    }
  })

  test('T-SHOP-016 signed out is 401 on the mark, before the switch and the body', async ({
    assert,
  }) => {
    const { conversationId, second } = await answered()
    const guest = await visitor()
    await setSetting('chat_enabled', false)
    for (const body of [{ last_message_id: second }, {}]) {
      const response = await call(guest, 'POST', readPath(conversationId), body)
      assert.equal(response.status, 401, response.text)
      assert.equal(response.body.code, 'UNAUTHENTICATED')
    }
  })
})

test.group('T-SEC-006 another customer’s conversation', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })
  group.each.teardown(forgetMade)

  test('T-SEC-006 the messages and the mark answer 404 with the body of an unknown ID, the list never shows it, and nothing changes', async ({
    assert,
  }) => {
    const { shop, client } = await scene()
    const conversationId = await start(client, shop, { body: 'A private question' })
    const answer = await shopSays({ id: conversationId, shopId: shop.id }, 'A private answer')
    const stranger = await customer()
    const before = await marks(conversationId)
    const { seen, stop } = listen()
    try {
      const unknownId = randomUUID()
      const messages = await call(stranger.client, 'GET', messagesPath(conversationId))
      const unknownMessages = await call(stranger.client, 'GET', messagesPath(unknownId))
      assert.equal(messages.status, 404, messages.text)
      assert.equal(messages.body.code, 'NOT_FOUND')
      assert.deepEqual(withoutRequestId(messages.body), withoutRequestId(unknownMessages.body))
      assert.notInclude(messages.text, 'private')

      // A page past the end of the conversation is 404 too, not an empty page.
      const first = await call(client, 'GET', `${messagesPath(conversationId)}?limit=1`)
      const cursor = encodeURIComponent(first.body.meta.next_cursor)
      const paged = await call(
        stranger.client,
        'GET',
        `${messagesPath(conversationId)}?limit=1&cursor=${cursor}`
      )
      assert.equal(paged.status, 404, paged.text)

      // The mark names a real message of the conversation, and still answers as an unknown one.
      const marked = await call(stranger.client, 'POST', readPath(conversationId), {
        last_message_id: answer.id,
      })
      const unknownMark = await call(stranger.client, 'POST', readPath(unknownId), {
        last_message_id: answer.id,
      })
      assert.equal(marked.status, 404, marked.text)
      assert.equal(marked.body.code, 'NOT_FOUND')
      assert.deepEqual(withoutRequestId(marked.body), withoutRequestId(unknownMark.body))

      // A value that is not a UUID matches no route. The GET carries no body: `fetch` refuses one.
      const malformedMessages = await call(stranger.client, 'GET', messagesPath('not-a-uuid'))
      assert.equal(malformedMessages.status, 404, malformedMessages.text)
      const malformedMark = await call(stranger.client, 'POST', readPath('not-a-uuid'), {
        last_message_id: answer.id,
      })
      assert.equal(malformedMark.status, 404, malformedMark.text)

      const list = await call(stranger.client, 'GET', LIST)
      assert.deepEqual(list.body.data, [])
      assert.notInclude(list.text, conversationId)

      assert.deepEqual(await marks(conversationId), before)
      await nextTurn()
      assert.lengthOf(seen, 0)
    } finally {
      stop()
    }
  })
})
