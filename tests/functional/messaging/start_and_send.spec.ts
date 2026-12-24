import { randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import transmit from '@adonisjs/transmit/services/main'
import { ProductFactory } from '#database/factories/product_factory'
import { ShopFactory } from '#database/factories/shop_factory'
import {
  call,
  customer,
  forgetMade,
  insertAccountOrder,
  setSetting,
  visitor,
} from '#tests/support/checkout'
import { useJobBoss } from '#tests/support/jobs'
import { activeShop, listed, type Shop } from '#tests/support/listings'
import { setShopStatus, setStorefront } from '#tests/support/shops'

/*
 * The customer's chat writes over the JSON API (docs/06 §13.8; 04a §14.4, §14.5; 01 FR-SHOP-015,
 * 02 J-21; chat part C2): `startConversation` (`POST /api/v1/conversations`) and `sendMessage`
 * (`POST /api/v1/conversations/{conversationId}/messages`), each with its refusals asserting that
 * nothing was written and no signal was sent. The functional suite runs `withTx` inside the test's
 * own transaction, where the after-commit hook of `broadcastAfterCommit` fires when the action's
 * transaction ends, so the signals are read with `transmit.on('broadcast')`. The text rule is
 * tests/unit/messaging/message_body.spec.ts; the start race and the race of two sends are in the
 * concurrency suite.
 *
 * - T-SHOP-015, `startConversation`: from the product page (201, `started_from` `product`, the
 *   product card and then the message, `last_message_at` the message's own `created_at`, an answer
 *   with the conversation's ID and the message and no member named, a `message` signal on both
 *   channels); a second start of the same pair (200, the same conversation, that product's card and
 *   the message, `started_from` unchanged, and no card for the product the newest card already is);
 *   from the account order page (an order card; another customer's shop order, another shop's, one
 *   the shop cannot see yet and an unknown one are 404); a repeated `client_message_id` (200 with
 *   the first message and nothing added, also after the shop is suspended or the product
 *   unlisted, while a new message is refused); from the cart and the checkout (no card); the 422s
 *   pointing at their field; an unknown or inactive shop (404); the text rule over HTTP; signed out
 *   (401) and `chat_enabled` off (503 "Chat is paused.", no `Retry-After`).
 * - T-SHOP-016, `sendMessage`: 201 and its effects on the times and the customer's read mark; a
 *   repeat (200, the same message, nothing written or sent); another customer's conversation (404,
 *   the body of an unknown ID); a shop no longer `active` (403 `SHOP_NOT_ACTIVE` with no status,
 *   while a retry of a message sent before still answers 200); the order of the checks.
 * - T-SEC-006 (conversations) and T-SEC-003 (unknown members) are the ownership and the
 *   allowlist cases of the two operations.
 *
 * The limiter store commits on its own connection, so each test deletes the keys its customers made
 * (`forgetMade`, docs/10 §3.3).
 */

const START = '/api/v1/conversations'
const sendPath = (conversationId: string) => `/api/v1/conversations/${conversationId}/messages`

type Signal = { channel: string; payload: unknown }

// The chat signals Transmit broadcasts from now on; call `stop` in a `finally`.
function listen() {
  const seen: Signal[] = []
  const stop = transmit.on('broadcast', (message) => {
    if (message.channel.startsWith('chat/')) seen.push(message)
  })
  return { seen, stop }
}

// The [field, code] pairs of a problem's `errors`.
const fields = (body: { errors?: { field: string; code: string }[] }) =>
  (body.errors ?? []).map((item) => [item.field, item.code])

// A problem body without its `request_id`, which differs per request.
const withoutRequestId = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([member]) => member !== 'request_id'))

function startBody(shop: Shop, overrides: Record<string, unknown> = {}) {
  return {
    shop_slug: shop.slug,
    entry_point: 'cart',
    item: null,
    client_message_id: randomUUID(),
    body: 'Can you deliver to Pokhara by Friday?',
    ...overrides,
  }
}

const productItem = (publicId: string) => ({ type: 'product', product_public_id: publicId })

// What the customer's rows hold now: conversations and the messages and cards in them.
async function written(userId: string) {
  const result = await db.rawQuery(
    `SELECT (SELECT count(*) FROM conversations WHERE customer_user_id = ?)::int AS conversations,
            (SELECT count(*) FROM conversation_messages m
               JOIN conversations c ON c.id = m.conversation_id
              WHERE c.customer_user_id = ?)::int AS messages`,
    [userId, userId]
  )
  return result.rows[0] as { conversations: number; messages: number }
}

const messagesOf = (conversationId: string) =>
  db
    .from('conversation_messages')
    .where('conversation_id', conversationId)
    .orderBy([
      { column: 'created_at', order: 'asc' },
      { column: 'id', order: 'asc' },
    ])

const conversationsOf = (userId: string) =>
  db.from('conversations').where('customer_user_id', userId).orderBy('created_at')

// The customer, a shop with a listed product, and the signed-in client.
async function scene() {
  const shop = await activeShop()
  const product = await listed(shop, { title: 'Linen kurta' })
  const { user, client } = await customer()
  return { shop, product, user, client }
}

test.group('T-SHOP-015 startConversation', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    // Every chat write reads the switch uncached, inside the test's own transaction.
    await setSetting('chat_enabled', true)
  })
  group.each.teardown(forgetMade)

  test('T-SHOP-015 from the product page: 201, the product card and then the message, the times on the message, and a signal on both channels', async ({
    assert,
  }) => {
    const { shop, product, user, client } = await scene()
    const clientMessageId = randomUUID()
    const { seen, stop } = listen()
    try {
      const response = await call(
        client,
        'POST',
        START,
        startBody(shop, {
          // The slug and the product's ID read in any case.
          shop_slug: shop.slug.toUpperCase(),
          entry_point: 'product',
          item: productItem(product.publicId.toLowerCase()),
          client_message_id: clientMessageId,
          body: '  Is M true to size?  ',
        })
      )
      assert.equal(response.status, 201, response.text)

      const [conversation] = await conversationsOf(user.id)
      assert.equal(conversation.shop_id, shop.id)
      assert.equal(conversation.started_from, 'product')
      assert.isNull(conversation.last_shop_message_at)
      assert.isNull(conversation.shop_read_at)
      const rows = await messagesOf(conversation.id)
      assert.deepEqual(
        rows.map((row) => [row.kind, row.author_side, row.shop_id]),
        [
          ['item', 'customer', shop.id],
          ['message', 'customer', shop.id],
        ]
      )
      const [card, message] = rows
      assert.equal(card.product_id, product.productId)
      assert.isNull(card.shop_order_id)
      assert.isNull(card.body)
      assert.isNull(card.client_message_id)
      assert.equal(message.body, 'Is M true to size?')
      assert.equal(message.client_message_id, clientMessageId)
      assert.equal(message.author_user_id, user.id)
      assert.isAtMost(card.created_at.getTime(), message.created_at.getTime())

      // The times are the message's own `created_at`, to the microsecond, which JavaScript cannot compare.
      const times = await db.rawQuery(
        `SELECT c.last_message_at = m.created_at AS last_message,
                c.last_customer_message_at = m.created_at AS last_customer,
                c.customer_read_at = m.created_at AS customer_read
           FROM conversations c, conversation_messages m
          WHERE c.id = ? AND m.id = ?`,
        [conversation.id, message.id]
      )
      assert.deepEqual(times.rows[0], {
        last_message: true,
        last_customer: true,
        customer_read: true,
      })

      // The answer: the conversation's ID and the message, and no member named.
      assert.deepEqual(Object.keys(response.body), ['data'])
      assert.deepEqual(response.body.data, {
        conversation_id: conversation.id,
        message: {
          id: message.id,
          side: 'customer',
          kind: 'message',
          body: 'Is M true to size?',
          item: null,
          photo_count: 0,
          photos: [],
          created_at: message.created_at.toISOString(),
        },
      })
      assert.notInclude(response.text, user.id)
      assert.notInclude(response.text, 'author')
      assert.equal(response.headers.get('cache-control'), 'private, no-store')

      // One `message` signal on each channel, with IDs and no text.
      await nextTurn()
      const payload = {
        type: 'message',
        conversation_id: conversation.id,
        message_id: message.id,
      }
      assert.sameDeepMembers(seen, [
        { channel: `chat/shops/${shop.id}`, payload },
        { channel: `chat/conversations/${conversation.id}`, payload },
      ])
      assert.notInclude(JSON.stringify(seen), 'size')
    } finally {
      stop()
    }
  })

  test('T-SHOP-015 a second start of the pair reuses the conversation, adds the card of another product, and adds none for the product the newest card already is', async ({
    assert,
  }) => {
    const { shop, product, user, client } = await scene()
    const shawl = await listed(shop, { title: 'Wool shawl' })
    const post = (overrides: Record<string, unknown>) =>
      call(client, 'POST', START, startBody(shop, overrides))

    // A start from the cart: no card, and `started_from` is `cart` for good.
    const first = await post({ body: 'First' })
    assert.equal(first.status, 201, first.text)
    const conversationId = first.body.data.conversation_id as string

    const second = await post({
      entry_point: 'product',
      item: productItem(product.publicId),
      body: 'Second',
    })
    assert.equal(second.status, 200, second.text)
    assert.equal(second.body.data.conversation_id, conversationId)

    const third = await post({
      entry_point: 'product',
      item: productItem(shawl.publicId),
      body: 'Third',
    })
    assert.equal(third.status, 200, third.text)

    // The shawl is the newest card now: another message about it adds none.
    const fourth = await post({
      entry_point: 'product',
      item: productItem(shawl.publicId),
      body: 'Fourth',
    })
    assert.equal(fourth.status, 200, fourth.text)

    // The kurta again: it is no longer the newest card, so it gets a card again.
    const fifth = await post({
      entry_point: 'product',
      item: productItem(product.publicId),
      body: 'Fifth',
    })
    assert.equal(fifth.status, 200, fifth.text)

    const conversations = await conversationsOf(user.id)
    assert.lengthOf(conversations, 1)
    assert.equal(conversations[0].started_from, 'cart')
    const rows = await messagesOf(conversationId)
    assert.deepEqual(
      rows.map(
        (row) => row.body ?? (row.product_id === product.productId ? 'card: kurta' : 'card: shawl')
      ),
      ['First', 'card: kurta', 'Second', 'card: shawl', 'Third', 'Fourth', 'card: kurta', 'Fifth']
    )
    // `created_at` order is the order they were written in.
    const times = rows.map((row) => row.created_at.getTime())
    assert.deepEqual(
      times,
      [...times].sort((a, b) => a - b)
    )
    // The answer of each start is its own message, never a card.
    for (const [answer, text] of [
      [first, 'First'],
      [second, 'Second'],
      [third, 'Third'],
      [fourth, 'Fourth'],
      [fifth, 'Fifth'],
    ] as const) {
      assert.equal(answer.body.data.message.kind, 'message')
      assert.equal(answer.body.data.message.body, text)
    }
  })

  test('T-SHOP-015 from the account order page: the order card for the customer’s own shop order, in any case of its number', async ({
    assert,
  }) => {
    const { shop, user, client } = await scene()
    const order = await insertAccountOrder(user.id, [shop.id], { placedAt: new Date() })
    const { seen, stop } = listen()
    try {
      const response = await call(
        client,
        'POST',
        START,
        startBody(shop, {
          entry_point: 'order',
          item: { type: 'order', shop_order_number: order.shopOrders[0].number.toLowerCase() },
          body: 'Where is my parcel?',
        })
      )
      assert.equal(response.status, 201, response.text)
      const [conversation] = await conversationsOf(user.id)
      assert.equal(conversation.started_from, 'order')
      const rows = await messagesOf(conversation.id)
      assert.deepEqual(
        rows.map((row) => row.kind),
        ['item', 'message']
      )
      assert.equal(rows[0].shop_order_id, order.shopOrders[0].id)
      assert.isNull(rows[0].product_id)
      assert.equal(response.body.data.message.body, 'Where is my parcel?')
      await nextTurn()
      assert.lengthOf(seen, 2)
    } finally {
      stop()
    }
  })

  test('T-SHOP-015 a shop order that is another customer’s, another shop’s, not yet visible to the shop or unknown is 404, and nothing is written', async ({
    assert,
  }) => {
    const { shop, user, client } = await scene()
    const otherShop = await activeShop()
    const stranger = await customer()
    const placedAt = new Date()
    const others = await insertAccountOrder(stranger.user.id, [shop.id], { placedAt })
    const elsewhere = await insertAccountOrder(user.id, [otherShop.id], { placedAt })
    const unseen = await insertAccountOrder(user.id, [shop.id], { placedAt })
    // A shop order still `awaiting_payment` has no `acceptance_due_at`: the shop cannot see it yet.
    await db
      .from('shop_orders')
      .where('id', unseen.shopOrders[0].id)
      .update({ status: 'awaiting_payment', acceptance_due_at: null })
    const missing = await call(
      client,
      'POST',
      START,
      startBody(shop, { shop_slug: 'no-such-shop' })
    )
    assert.equal(missing.status, 404)

    const before = await written(user.id)
    const { seen, stop } = listen()
    try {
      for (const [label, number] of [
        ['another customer’s', others.shopOrders[0].number],
        ['another shop’s', elsewhere.shopOrders[0].number],
        ['not yet visible', unseen.shopOrders[0].number],
        ['unknown', 'DN-ZZZZZZZ-1'],
      ]) {
        const response = await call(
          client,
          'POST',
          START,
          startBody(shop, {
            entry_point: 'order',
            item: { type: 'order', shop_order_number: number },
          })
        )
        assert.equal(response.status, 404, `${label}: ${response.text}`)
        assert.equal(response.body.code, 'NOT_FOUND', label)
        // The body of an unknown shop slug: nothing tells which part was wrong.
        assert.deepEqual(withoutRequestId(response.body), withoutRequestId(missing.body), label)
      }
      assert.deepEqual(await written(user.id), before)
      assert.lengthOf(await conversationsOf(stranger.user.id), 0)
      await nextTurn()
      assert.lengthOf(seen, 0)
    } finally {
      stop()
    }
  })

  test('T-SHOP-015 a repeated client_message_id answers the first message and adds no card, message or signal', async ({
    assert,
  }) => {
    const { shop, product, user, client } = await scene()
    const shawl = await listed(shop, { title: 'Wool shawl' })
    const clientMessageId = randomUUID()
    const { seen, stop } = listen()
    try {
      const first = await call(
        client,
        'POST',
        START,
        startBody(shop, {
          entry_point: 'product',
          item: productItem(product.publicId),
          client_message_id: clientMessageId,
          body: 'The first text',
        })
      )
      assert.equal(first.status, 201, first.text)
      await nextTurn()
      assert.lengthOf(seen, 2)
      const before = await written(user.id)

      // The same retry: the reused conversation answers 200 with the first message.
      const same = await call(
        client,
        'POST',
        START,
        startBody(shop, {
          entry_point: 'product',
          item: productItem(product.publicId),
          client_message_id: clientMessageId,
          body: 'The first text',
        })
      )
      assert.equal(same.status, 200, same.text)
      assert.deepEqual(same.body, first.body)

      // A retry that differs in its text and its product is still the first message, and no card.
      const changed = await call(
        client,
        'POST',
        START,
        startBody(shop, {
          entry_point: 'product',
          item: productItem(shawl.publicId),
          client_message_id: clientMessageId,
          body: 'Another text',
        })
      )
      assert.equal(changed.status, 200, changed.text)
      assert.deepEqual(changed.body, first.body)

      assert.deepEqual(await written(user.id), before)
      await nextTurn()
      assert.lengthOf(seen, 2, 'no signal for a repeat')
    } finally {
      stop()
    }
  })

  test(
    'T-SHOP-015 a retry after {change} is 200 with the first message and writes and sends nothing, while a new message is {status}'
  )
    .with([
      { change: 'the shop is suspended', status: 404, code: 'NOT_FOUND' },
      { change: 'the product is unlisted', status: 422, code: 'VALIDATION_FAILED' },
    ])
    .run(async ({ assert }, { change, status, code }) => {
      const { shop, product, user, client } = await scene()
      const body = startBody(shop, {
        entry_point: 'product',
        item: productItem(product.publicId),
        body: 'Is M true to size?',
      })
      const first = await call(client, 'POST', START, body)
      assert.equal(first.status, 201, first.text)
      if (change === 'the shop is suspended') {
        await setShopStatus(shop.id, 'suspended', 'frozen')
      } else {
        await db.from('product_listings').where('product_id', product.productId).delete()
      }
      const before = await written(user.id)
      const { seen, stop } = listen()
      try {
        // The first call's message reached the shop, so its retry answers it as the first call did.
        const retry = await call(client, 'POST', START, body)
        assert.equal(retry.status, 200, retry.text)
        assert.deepEqual(retry.body, first.body)

        // A new message is checked as before: the shop must be active and the product listed.
        const fresh = await call(client, 'POST', START, {
          ...body,
          client_message_id: randomUUID(),
        })
        assert.equal(fresh.status, status, fresh.text)
        assert.equal(fresh.body.code, code)

        assert.deepEqual(await written(user.id), before)
        await nextTurn()
        assert.lengthOf(seen, 0)
      } finally {
        stop()
      }
    })

  test('T-SHOP-015 a start from the {entryPoint} adds no card')
    .with([{ entryPoint: 'cart' }, { entryPoint: 'checkout' }])
    .run(async ({ assert }, { entryPoint }) => {
      const { shop, user, client } = await scene()
      const response = await call(
        client,
        'POST',
        START,
        startBody(shop, { entry_point: entryPoint, body: 'Do you deliver to Pokhara?' })
      )
      assert.equal(response.status, 201, response.text)
      const [conversation] = await conversationsOf(user.id)
      assert.equal(conversation.started_from, entryPoint)
      const rows = await messagesOf(conversation.id)
      assert.deepEqual(
        rows.map((row) => row.kind),
        ['message']
      )
    })

  test('T-SHOP-015 an entry point, an item, a product or a member that is refused is 422 on its field, and nothing is written [T-SEC-003]', async ({
    assert,
  }) => {
    const { shop, product, user, client } = await scene()
    const otherShop = await activeShop()
    const foreign = await listed(otherShop, { title: 'Another shop’s tee' })
    const draft = await ProductFactory.merge({ shopId: shop.id }).create()
    const before = await written(user.id)
    const { seen, stop } = listen()
    try {
      const cases: [string, Record<string, unknown>, string[][]][] = [
        ['an unknown entry point', { entry_point: 'home' }, [['entry_point', 'enum']]],
        ['product without an item', { entry_point: 'product', item: null }, [['item', 'required']]],
        [
          'product with an order item',
          { entry_point: 'product', item: { type: 'order', shop_order_number: 'DN-4K7Q2M9-1' } },
          [['item', 'item_mismatch']],
        ],
        [
          'order with a product item',
          { entry_point: 'order', item: productItem(product.publicId) },
          [['item', 'item_mismatch']],
        ],
        [
          'cart with an item',
          { entry_point: 'cart', item: productItem(product.publicId) },
          [['item', 'item_mismatch']],
        ],
        [
          'checkout with an item',
          { entry_point: 'checkout', item: productItem(product.publicId) },
          [['item', 'item_mismatch']],
        ],
        [
          'a product item without its ID',
          { entry_point: 'product', item: { type: 'product' } },
          [['item.product_public_id', 'required']],
        ],
        [
          'a product that is not published',
          { entry_point: 'product', item: productItem(draft.publicId) },
          [['item.product_public_id', 'not_listed']],
        ],
        [
          'another shop’s product',
          { entry_point: 'product', item: productItem(foreign.publicId) },
          [['item.product_public_id', 'not_listed']],
        ],
        [
          'a product ID of letters Crockford’s alphabet lacks',
          { entry_point: 'product', item: productItem('UUUUUUUU') },
          [['item.product_public_id', 'not_listed']],
        ],
        [
          'a client_message_id that is not a UUID',
          { client_message_id: 'not-a-uuid' },
          [['client_message_id', 'uuid']],
        ],
        ['a shop_id', { shop_id: randomUUID() }, [['shop_id', 'unknown_field']]],
        ['a started_from', { started_from: 'product' }, [['started_from', 'unknown_field']]],
        [
          'a member of the item that its type does not take',
          {
            entry_point: 'product',
            item: { ...productItem(product.publicId), shop_order_number: 'DN-4K7Q2M9-1' },
          },
          [['item.shop_order_number', 'unknown_field']],
        ],
      ]
      for (const [label, overrides, expected] of cases) {
        const response = await call(client, 'POST', START, startBody(shop, overrides))
        assert.equal(response.status, 422, `${label}: ${response.text}`)
        assert.equal(response.body.code, 'VALIDATION_FAILED', label)
        assert.deepEqual(fields(response.body), expected, label)
      }
      // A member left out.
      const incomplete = Object.fromEntries(
        Object.entries(startBody(shop)).filter(([member]) => member !== 'client_message_id')
      )
      const response = await call(client, 'POST', START, incomplete)
      assert.equal(response.status, 422)
      assert.deepEqual(fields(response.body), [['client_message_id', 'required']])

      assert.deepEqual(await written(user.id), before)
      await nextTurn()
      assert.lengthOf(seen, 0)
    } finally {
      stop()
    }
  })

  test('T-SHOP-015 an unknown slug, a draft store and a shop that is not active are one 404 [T-SEC-001, AC-FR-SHOP-016-1]', async ({
    assert,
  }) => {
    const { shop, user, client } = await scene()
    const suspended = await activeShop()
    await setShopStatus(suspended.id, 'suspended')
    const closed = await activeShop()
    await setShopStatus(closed.id, 'closed')
    // A shop that has only applied (`pending_review`).
    const pending = await ShopFactory.create()
    // An active shop that has not published its storefront, with a product of its own.
    const draft = await scene()
    await setStorefront(draft.shop.id, { published: false, listed: true })
    const before = await written(user.id)
    const unknown = await call(
      client,
      'POST',
      START,
      startBody(shop, { shop_slug: 'no-such-shop' })
    )
    assert.equal(unknown.status, 404)
    assert.equal(unknown.body.code, 'NOT_FOUND')
    for (const slug of [suspended.slug, closed.slug, pending.slug]) {
      const response = await call(client, 'POST', START, startBody(shop, { shop_slug: slug }))
      assert.equal(response.status, 404, response.text)
      assert.deepEqual(withoutRequestId(response.body), withoutRequestId(unknown.body))
    }
    // From its product page, the cart, and an order that is not the caller's.
    for (const change of [
      { entry_point: 'product', item: productItem(draft.product.publicId) },
      { entry_point: 'cart', item: null },
      { entry_point: 'order', item: { type: 'order', shop_order_number: 'DN-0000000-1' } },
    ]) {
      const response = await call(client, 'POST', START, startBody(draft.shop, change))
      assert.equal(response.status, 404, response.text)
      assert.deepEqual(withoutRequestId(response.body), withoutRequestId(unknown.body))
    }
    assert.deepEqual(await written(user.id), before)
  })

  test('T-SHOP-015 an order can still be asked about when its store has gone back to a draft [AC-FR-SHOP-016-4]', async ({
    assert,
  }) => {
    const { shop, user, client } = await scene()
    const order = await insertAccountOrder(user.id, [shop.id], { placedAt: new Date() })
    await setStorefront(shop.id, { published: false, listed: false })
    const response = await call(
      client,
      'POST',
      START,
      startBody(shop, {
        entry_point: 'order',
        item: { type: 'order', shop_order_number: order.shopOrders[0].number },
      })
    )
    assert.equal(response.status, 201, response.text)
  })

  test('T-SHOP-015 the text is trimmed and composed, 2,000 characters are accepted, and an empty or longer text or a NUL is 422 on body [T-SHOP-016]', async ({
    assert,
  }) => {
    const { shop, user, client } = await scene()
    const decomposed = await call(
      client,
      'POST',
      START,
      startBody(shop, { body: '  café au lait \n' })
    )
    assert.equal(decomposed.status, 201, decomposed.text)
    assert.equal(decomposed.body.data.message.body, 'café au lait')
    const [conversation] = await conversationsOf(user.id)
    const stored = await messagesOf(conversation.id)
    assert.equal(stored[0].body, 'café au lait')

    const long = await call(client, 'POST', START, startBody(shop, { body: 'a'.repeat(2000) }))
    assert.equal(long.status, 200, long.text)
    const rows = await messagesOf(conversation.id)
    assert.equal(rows.at(-1)?.body, 'a'.repeat(2000))

    const before = await written(user.id)
    const { seen, stop } = listen()
    try {
      const refused: [string, string, string][] = [
        ['more than 2,000 characters', 'a'.repeat(2001), 'max_length'],
        ['spaces only', '   \n  ', 'required'],
        ['an empty text', '', 'required'],
        ['a NUL', 'a\u0000b', 'invalid_character'],
      ]
      for (const [label, body, code] of refused) {
        const response = await call(client, 'POST', START, startBody(shop, { body }))
        assert.equal(response.status, 422, `${label}: ${response.text}`)
        assert.deepEqual(fields(response.body), [['body', code]], label)
      }
      assert.deepEqual(await written(user.id), before)
      await nextTurn()
      assert.lengthOf(seen, 0)
    } finally {
      stop()
    }
  })

  test('T-SHOP-015 signed out is 401 UNAUTHENTICATED, before the chat switch and the body', async ({
    assert,
  }) => {
    const { shop } = await scene()
    const guest = await visitor()
    const response = await call(guest, 'POST', START, startBody(shop))
    assert.equal(response.status, 401, response.text)
    assert.equal(response.body.code, 'UNAUTHENTICATED')
    await setSetting('chat_enabled', false)
    const paused = await call(guest, 'POST', START, { body: 'no other member' })
    assert.equal(paused.status, 401, paused.text)
    assert.equal(paused.body.code, 'UNAUTHENTICATED')
  })

  test('T-SHOP-015 while chat_enabled is off every start is 503 "Chat is paused." with no Retry-After, before the body, and nothing is written', async ({
    assert,
  }) => {
    const { shop, user, client } = await scene()
    const first = await call(client, 'POST', START, startBody(shop))
    assert.equal(first.status, 201, first.text)
    const before = await written(user.id)
    await setSetting('chat_enabled', false)
    const { seen, stop } = listen()
    try {
      for (const body of [startBody(shop), { entry_point: 'home' }]) {
        const response = await call(client, 'POST', START, body)
        assert.equal(response.status, 503, response.text)
        assert.equal(response.body.code, 'PROVIDER_UNAVAILABLE')
        assert.equal(response.body.detail, 'Chat is paused.')
        assert.isNull(response.headers.get('retry-after'))
        assert.notProperty(response.body, 'retry_after_seconds')
      }
      assert.deepEqual(await written(user.id), before)
      await nextTurn()
      assert.lengthOf(seen, 0)
    } finally {
      stop()
    }
  })
})

test.group('T-SHOP-016 sendMessage', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })
  group.each.teardown(forgetMade)

  // A conversation the customer started from the cart, with its first message.
  async function started() {
    const { shop, user, client } = await scene()
    const response = await call(client, 'POST', START, startBody(shop, { body: 'Hello' }))
    if (response.status !== 201) throw new Error(`startConversation answered ${response.status}`)
    const conversationId = response.body.data.conversation_id as string
    return { shop, user, client, conversationId }
  }

  test('T-SHOP-016 201: the message, the times and the customer’s read mark move to its created_at, and both channels hear it', async ({
    assert,
  }) => {
    const { shop, user, client, conversationId } = await started()
    // The shop has answered: the shop's own times stay as they are.
    await db
      .from('conversations')
      .where('id', conversationId)
      .update({ last_shop_message_at: db.raw('last_customer_message_at') })
    // Read as text, so that the microseconds that JavaScript drops are compared too.
    const timesOf = async (id: string) => {
      const result = await db.rawQuery(
        `SELECT last_message_at::text AS last_message, last_shop_message_at::text AS last_shop,
                shop_read_at::text AS shop_read
           FROM conversations WHERE id = ?`,
        [id]
      )
      return result.rows[0] as { last_message: string; last_shop: string; shop_read: string | null }
    }
    const before = await timesOf(conversationId)
    const clientMessageId = randomUUID()
    const { seen, stop } = listen()
    try {
      const response = await call(client, 'POST', sendPath(conversationId), {
        client_message_id: clientMessageId,
        body: '  Do you have it in black?  ',
      })
      assert.equal(response.status, 201, response.text)
      const rows = await messagesOf(conversationId)
      assert.lengthOf(rows, 2)
      const message = rows[1]
      assert.equal(message.client_message_id, clientMessageId)
      assert.equal(message.author_side, 'customer')
      assert.equal(message.author_user_id, user.id)
      assert.equal(message.shop_id, shop.id)
      assert.deepEqual(response.body, {
        data: {
          id: message.id,
          side: 'customer',
          kind: 'message',
          body: 'Do you have it in black?',
          item: null,
          photo_count: 0,
          photos: [],
          created_at: message.created_at.toISOString(),
        },
      })
      assert.notInclude(response.text, user.id)

      const moved = await db.rawQuery(
        `SELECT c.last_message_at = m.created_at AS last_message,
                c.last_customer_message_at = m.created_at AS last_customer,
                c.customer_read_at = m.created_at AS customer_read,
                m.created_at > ?::timestamptz AS later
           FROM conversations c, conversation_messages m
          WHERE c.id = ? AND m.id = ?`,
        [before.last_message, conversationId, message.id]
      )
      assert.deepEqual(moved.rows[0], {
        last_message: true,
        last_customer: true,
        customer_read: true,
        later: true,
      })
      // The shop's side is the shop's own: a customer's message moves none of its times.
      const after = await timesOf(conversationId)
      assert.equal(after.last_shop, before.last_shop)
      assert.equal(after.shop_read, before.shop_read)
      assert.notEqual(after.last_message, before.last_message)

      await nextTurn()
      const payload = { type: 'message', conversation_id: conversationId, message_id: message.id }
      assert.sameDeepMembers(seen, [
        { channel: `chat/shops/${shop.id}`, payload },
        { channel: `chat/conversations/${conversationId}`, payload },
      ])
      assert.notInclude(JSON.stringify(seen), 'black')
    } finally {
      stop()
    }
  })

  test('T-SHOP-016 the same client_message_id again is 200 with the first message, and nothing is written or sent', async ({
    assert,
  }) => {
    const { user, client, conversationId } = await started()
    const clientMessageId = randomUUID()
    const body = { client_message_id: clientMessageId, body: 'Do you have it in black?' }
    const { seen, stop } = listen()
    try {
      const first = await call(client, 'POST', sendPath(conversationId), body)
      assert.equal(first.status, 201, first.text)
      await nextTurn()
      assert.lengthOf(seen, 2)
      const before = await written(user.id)
      const timesBefore = await db.from('conversations').where('id', conversationId).firstOrFail()

      for (const text of [body.body, 'A different text']) {
        const again = await call(client, 'POST', sendPath(conversationId), {
          client_message_id: clientMessageId,
          body: text,
        })
        assert.equal(again.status, 200, again.text)
        assert.deepEqual(again.body, first.body)
        assert.equal(again.body.data.id, first.body.data.id)
      }
      assert.deepEqual(await written(user.id), before)
      const timesAfter = await db.from('conversations').where('id', conversationId).firstOrFail()
      assert.deepEqual(timesAfter, timesBefore)
      await nextTurn()
      assert.lengthOf(seen, 2, 'no signal for a repeat')
    } finally {
      stop()
    }
  })

  test('T-SHOP-016 another customer’s conversation is 404 with the body of an unknown ID, and nothing is written [T-SEC-006]', async ({
    assert,
  }) => {
    const { user, conversationId } = await started()
    const stranger = await customer()
    const before = await written(user.id)
    const { seen, stop } = listen()
    try {
      const foreign = await call(stranger.client, 'POST', sendPath(conversationId), {
        client_message_id: randomUUID(),
        body: 'Hello from a stranger',
      })
      const unknown = await call(stranger.client, 'POST', sendPath(randomUUID()), {
        client_message_id: randomUUID(),
        body: 'Hello from a stranger',
      })
      assert.equal(foreign.status, 404, foreign.text)
      assert.equal(foreign.body.code, 'NOT_FOUND')
      assert.deepEqual(withoutRequestId(foreign.body), withoutRequestId(unknown.body))
      // A value that is not a UUID matches no route.
      const malformed = await call(stranger.client, 'POST', sendPath('not-a-uuid'), {
        client_message_id: randomUUID(),
        body: 'Hello',
      })
      assert.equal(malformed.status, 404)
      assert.deepEqual(await written(user.id), before)
      assert.deepEqual(await written(stranger.user.id), { conversations: 0, messages: 0 })
      await nextTurn()
      assert.lengthOf(seen, 0)
    } finally {
      stop()
    }
  })

  test('T-SHOP-016 a shop that is no longer active is 403 SHOP_NOT_ACTIVE without its status, and nothing is written', async ({
    assert,
  }) => {
    const { shop, user, client, conversationId } = await started()
    await setShopStatus(shop.id, 'suspended', 'frozen')
    const before = await written(user.id)
    const { seen, stop } = listen()
    try {
      const response = await call(client, 'POST', sendPath(conversationId), {
        client_message_id: randomUUID(),
        body: 'Are you there?',
      })
      assert.equal(response.status, 403, response.text)
      assert.equal(response.body.code, 'SHOP_NOT_ACTIVE')
      assert.notProperty(response.body, 'shop_status')
      assert.notProperty(response.body, 'suspension_mode')
      assert.notInclude(response.text, 'suspended')
      assert.notInclude(response.text, 'frozen')
      assert.deepEqual(await written(user.id), before)
      await nextTurn()
      assert.lengthOf(seen, 0)
    } finally {
      stop()
    }
  })

  test('T-SHOP-016 a retry after the shop stops being active is 200 with the first message and writes and sends nothing, while a new message is 403', async ({
    assert,
  }) => {
    for (const [status, mode] of [
      ['suspended', 'frozen'],
      ['closed', null],
    ] as const) {
      const { shop, user, client, conversationId } = await started()
      const body = { client_message_id: randomUUID(), body: 'Do you have it in black?' }
      const first = await call(client, 'POST', sendPath(conversationId), body)
      assert.equal(first.status, 201, first.text)
      await setShopStatus(shop.id, status, mode)
      const before = await written(user.id)
      const timesBefore = await db.from('conversations').where('id', conversationId).firstOrFail()
      const { seen, stop } = listen()
      try {
        // The shop has the message, so its retry answers it as the first call did.
        const retry = await call(client, 'POST', sendPath(conversationId), body)
        assert.equal(retry.status, 200, `${status}: ${retry.text}`)
        assert.deepEqual(retry.body, first.body, status)

        // A new message is refused, as before.
        const fresh = await call(client, 'POST', sendPath(conversationId), {
          ...body,
          client_message_id: randomUUID(),
        })
        assert.equal(fresh.status, 403, `${status}: ${fresh.text}`)
        assert.equal(fresh.body.code, 'SHOP_NOT_ACTIVE', status)

        assert.deepEqual(await written(user.id), before, status)
        const timesAfter = await db.from('conversations').where('id', conversationId).firstOrFail()
        assert.deepEqual(timesAfter, timesBefore, status)
        await nextTurn()
        assert.lengthOf(seen, 0, status)
      } finally {
        stop()
      }
    }
  })

  test('T-SHOP-016 a body, a client_message_id or an extra member that is refused is 422 on its field [T-SEC-003]', async ({
    assert,
  }) => {
    const { user, client, conversationId } = await started()
    const before = await written(user.id)
    const valid = { client_message_id: randomUUID(), body: 'Hello again' }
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
      [
        'a conversation_id',
        { ...valid, conversation_id: randomUUID() },
        [['conversation_id', 'unknown_field']],
      ],
      ['a shop_id', { ...valid, shop_id: randomUUID() }, [['shop_id', 'unknown_field']]],
      ['a side', { ...valid, side: 'shop' }, [['side', 'unknown_field']]],
    ]
    for (const [label, body, expected] of cases) {
      const response = await call(client, 'POST', sendPath(conversationId), body)
      assert.equal(response.status, 422, `${label}: ${response.text}`)
      assert.deepEqual(fields(response.body), expected, label)
    }
    // The 2,000th character is still welcome.
    const edge = await call(client, 'POST', sendPath(conversationId), {
      ...valid,
      body: 'a'.repeat(2000),
    })
    assert.equal(edge.status, 201, edge.text)
    assert.equal(edge.body.data.body, 'a'.repeat(2000))
    assert.deepEqual(await written(user.id), {
      conversations: before.conversations,
      messages: before.messages + 1,
    })
  })

  test('T-SHOP-016 signed out is 401, and while chat_enabled is off it is 503 "Chat is paused." with no Retry-After, before the body and the conversation', async ({
    assert,
  }) => {
    const { user, client, conversationId } = await started()
    const guest = await visitor()
    const signedOut = await call(guest, 'POST', sendPath(conversationId), {
      client_message_id: randomUUID(),
      body: 'Hello',
    })
    assert.equal(signedOut.status, 401, signedOut.text)
    assert.equal(signedOut.body.code, 'UNAUTHENTICATED')

    const before = await written(user.id)
    await setSetting('chat_enabled', false)
    const { seen, stop } = listen()
    try {
      // The body is bad and the conversation is another's, yet the switch answers first.
      for (const path of [sendPath(conversationId), sendPath(randomUUID())]) {
        const response = await call(client, 'POST', path, { body: '' })
        assert.equal(response.status, 503, response.text)
        assert.equal(response.body.code, 'PROVIDER_UNAVAILABLE')
        assert.equal(response.body.detail, 'Chat is paused.')
        assert.isNull(response.headers.get('retry-after'))
      }
      const valid = await call(client, 'POST', sendPath(conversationId), {
        client_message_id: randomUUID(),
        body: 'Hello',
      })
      assert.equal(valid.status, 503, valid.text)
      assert.deepEqual(await written(user.id), before)
      await nextTurn()
      assert.lengthOf(seen, 0)
    } finally {
      stop()
    }
  })

  test('T-SHOP-016 a query parameter is refused', async ({ assert }) => {
    const { client, conversationId } = await started()
    const response = await call(client, 'POST', `${sendPath(conversationId)}?as=shop`, {
      client_message_id: randomUUID(),
      body: 'Hello',
    })
    assert.equal(response.status, 400, response.text)
    assert.equal(response.body.code, 'INVALID_QUERY_PARAMETER')
  })
})
