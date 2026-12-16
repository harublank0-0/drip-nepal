import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import {
  accepted,
  conversationValues,
  insertConversation,
  insertShop,
  insertShopOrder,
  insertUser,
  messageValues,
  next,
  productValues,
  refused,
  type ConversationRef,
  type Row,
} from '#tests/support/schema_rows'
import {
  CONVERSATION_STARTED_FROM,
  MESSAGE_AUTHOR_SIDES,
  MESSAGE_KINDS,
} from '#modules/messaging/domain/vocabularies'

/*
 * Constraint tests of `conversations` and `conversation_messages` (docs/04a
 * §14.4, §14.5; chat part C2): T-SHOP-120 and T-SHOP-121, which run with the E4
 * baseline. The composite keys of docs/04 §2.5 and the one cascade of §2.6 are
 * tested here; the lists of values equal their TypeScript arrays in
 * `vocabularies.spec.ts` (T-ARCH-011), and the `IS NOT NULL` of the message
 * CHECK is tested in `state_checks.spec.ts` (T-ARCH-015).
 *
 * Rows are inserted directly, as the runtime would (a message with the query
 * builder, never through the model), and each test is rolled back. Every
 * expected refusal runs in its own savepoint and asserts the SQLSTATE and the
 * constraint name. Valid rows are accepted first, so each refusal is about the
 * one thing it breaks.
 */

// A customer's message, the shop's answer and a later message, as the times of one conversation.
const T0 = '2026-12-16T09:00:00Z'
const T1 = '2026-12-16T09:05:00Z'
const T2 = '2026-12-16T09:10:00Z'

function insertConversationRow(values: Row) {
  return (trx: TransactionClientContract) => trx.table('conversations').insert(values)
}

function insertMessageRow(values: Row) {
  return (trx: TransactionClientContract) => trx.table('conversation_messages').insert(values)
}

// A draft product of `shopId` (docs/04a §7.6), for a product card.
async function insertProduct(shopId: string) {
  const [row] = await db
    .table('products')
    .insert(await productValues(shopId, { slug: `kurta-${next()}` }))
    .returning('id')
  return row.id as string
}

// The columns of an item card of the customer in `conversation`: a reference and no text or key.
function card(conversation: ConversationRef, values: Row): Row {
  return messageValues(conversation, {
    kind: 'item',
    body: null,
    client_message_id: null,
    ...values,
  })
}

test.group('T-SHOP-120 conversations', () => {
  test('T-SHOP-120 started_from accepts its four values and refuses another with 23514', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const customerUserId = await insertUser()
    assert.deepEqual([...CONVERSATION_STARTED_FROM], ['product', 'order', 'cart', 'checkout'])

    for (const startedFrom of CONVERSATION_STARTED_FROM) {
      await accepted(
        assert,
        insertConversationRow(
          conversationValues(shopId, customerUserId, { started_from: startedFrom })
        ),
        `started from ${startedFrom}`
      )
    }
    await refused(
      assert,
      insertConversationRow(conversationValues(shopId, customerUserId, { started_from: 'home' })),
      { code: '23514', constraint: 'conversations_started_from_check' },
      'started from home'
    )
  })

  test('T-SHOP-120 last_message_at must be the later of the two message times (23514)', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const customerUserId = await insertUser()
    const times = (last: string, customer: string, shop: string | null): Row =>
      conversationValues(shopId, customerUserId, {
        last_message_at: last,
        last_customer_message_at: customer,
        last_shop_message_at: shop,
      })

    // The shop has not answered: GREATEST ignores the null.
    await accepted(assert, insertConversationRow(times(T0, T0, null)), 'no shop message yet')
    // The shop answered after the customer, and the customer wrote after the shop.
    await accepted(assert, insertConversationRow(times(T1, T0, T1)), 'the shop wrote last')
    await accepted(assert, insertConversationRow(times(T1, T1, T0)), 'the customer wrote last')

    const cases: [string, Row][] = [
      ['the shop wrote last but last_message_at is the customer time', times(T0, T0, T1)],
      ['the customer wrote last but last_message_at is the shop time', times(T0, T1, T0)],
      ['last_message_at is later than both times', times(T2, T0, T1)],
      ['last_message_at is later than the only time', times(T1, T0, null)],
      ['last_message_at is earlier than the only time', times(T0, T1, null)],
    ]
    for (const [label, values] of cases) {
      await refused(
        assert,
        insertConversationRow(values),
        { code: '23514', constraint: 'conversations_last_message_check' },
        label
      )
    }
  })

  test('T-SHOP-120 a conversation starts with a customer message time (23502)', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const customerUserId = await insertUser()
    await refused(
      assert,
      insertConversationRow(
        conversationValues(shopId, customerUserId, { last_customer_message_at: null })
      ),
      // PostgreSQL's words: the message starts with the insert's SQL, which names the column too.
      { code: '23502', message: /null value in column "last_customer_message_at"/ },
      'no last_customer_message_at'
    )
  })

  test('T-SHOP-120 an unknown shop or user gives 23503', async ({ assert }) => {
    const shopId = await insertShop()
    const customerUserId = await insertUser()
    await accepted(
      assert,
      insertConversationRow(conversationValues(shopId, customerUserId)),
      'a known shop and user'
    )
    await refused(
      assert,
      insertConversationRow(conversationValues(randomUUID(), customerUserId)),
      { code: '23503', constraint: 'conversations_shop_fkey' },
      'unknown shop'
    )
    await refused(
      assert,
      insertConversationRow(conversationValues(shopId, randomUUID())),
      { code: '23503', constraint: 'conversations_customer_fkey' },
      'unknown customer'
    )
  })

  test('T-SHOP-120 a shop or user with a conversation cannot be deleted (23001)', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const conversation = await insertConversation(shopId)
    await refused(
      assert,
      (trx) => trx.from('shops').where('id', shopId).delete(),
      { code: '23001', constraint: 'conversations_shop_fkey' },
      'delete the shop'
    )
    await refused(
      assert,
      (trx) => trx.from('users').where('id', conversation.customerUserId).delete(),
      { code: '23001', constraint: 'conversations_customer_fkey' },
      'delete the customer'
    )
  })
})

test.group('T-SHOP-121 conversation messages', () => {
  test('T-SHOP-121 author_side and kind refuse another value with 23514', async ({ assert }) => {
    const conversation = await insertConversation(await insertShop())
    assert.deepEqual([...MESSAGE_AUTHOR_SIDES], ['customer', 'shop'])
    assert.deepEqual([...MESSAGE_KINDS], ['message', 'item'])

    await accepted(
      assert,
      insertMessageRow(messageValues(conversation, { author_side: 'shop' })),
      'a message by the shop'
    )
    await refused(
      assert,
      insertMessageRow(messageValues(conversation, { author_side: 'admin' })),
      { code: '23514', constraint: 'conversation_messages_side_check' },
      'author_side admin'
    )
    await refused(
      assert,
      insertMessageRow(messageValues(conversation, { kind: 'note' })),
      { code: '23514', constraint: 'conversation_messages_kind_check' },
      'kind note'
    )
  })

  test('T-SHOP-121 a message needs 1 to 2,000 characters and a key, and no reference (23514)', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const conversation = await insertConversation(shopId)
    const productId = await insertProduct(shopId)
    const shopOrder = await insertShopOrder(shopId)

    await accepted(assert, insertMessageRow(messageValues(conversation)), 'a message')
    await accepted(
      assert,
      insertMessageRow(messageValues(conversation, { body: 'a' })),
      'one character'
    )
    await accepted(
      assert,
      insertMessageRow(messageValues(conversation, { body: 'a'.repeat(2000) })),
      '2,000 characters'
    )
    // char_length counts code points: 2,000 emoji are 2,000 characters, though 8,000 bytes.
    await accepted(
      assert,
      insertMessageRow(messageValues(conversation, { body: '\u{1F600}'.repeat(2000) })),
      '2,000 code points of four bytes'
    )

    const cases: [string, Row][] = [
      ['without a body', messageValues(conversation, { body: null })],
      ['with an empty body', messageValues(conversation, { body: '' })],
      ['with 2,001 characters', messageValues(conversation, { body: 'a'.repeat(2001) })],
      ['with a product', messageValues(conversation, { product_id: productId })],
      ['with a shop order', messageValues(conversation, { shop_order_id: shopOrder.id })],
      ['without a client_message_id', messageValues(conversation, { client_message_id: null })],
    ]
    for (const [label, values] of cases) {
      await refused(
        assert,
        insertMessageRow(values),
        { code: '23514', constraint: 'conversation_messages_message_check' },
        `a message ${label}`
      )
    }
  })

  test('T-SHOP-121 an item card holds one reference and nothing else, by the customer (23514)', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const conversation = await insertConversation(shopId)
    const productId = await insertProduct(shopId)
    const shopOrder = await insertShopOrder(shopId)

    await accepted(
      assert,
      insertMessageRow(card(conversation, { product_id: productId })),
      'a product card'
    )
    await accepted(
      assert,
      insertMessageRow(card(conversation, { shop_order_id: shopOrder.id })),
      'a shop order card'
    )

    const cases: [string, Row][] = [
      ['with a body', card(conversation, { product_id: productId, body: 'See this one' })],
      [
        'with both a product and a shop order',
        card(conversation, { product_id: productId, shop_order_id: shopOrder.id }),
      ],
      ['with neither a product nor a shop order', card(conversation, {})],
      [
        'written by the shop side',
        card(conversation, { product_id: productId, author_side: 'shop' }),
      ],
      [
        'with a client_message_id',
        card(conversation, { product_id: productId, client_message_id: randomUUID() }),
      ],
    ]
    for (const [label, values] of cases) {
      await refused(
        assert,
        insertMessageRow(values),
        { code: '23514', constraint: 'conversation_messages_item_check' },
        `an item card ${label}`
      )
    }
  })

  test('T-SHOP-121 a client_message_id is unique within its conversation (23505)', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const conversation = await insertConversation(shopId)
    const other = await insertConversation(shopId)
    const clientMessageId = randomUUID()
    await db
      .table('conversation_messages')
      .insert(messageValues(conversation, { client_message_id: clientMessageId }))

    await refused(
      assert,
      insertMessageRow(messageValues(conversation, { client_message_id: clientMessageId })),
      { code: '23505', constraint: 'conversation_messages_client_key' },
      'the same key again in the conversation'
    )
    await refused(
      assert,
      insertMessageRow(
        messageValues(conversation, { author_side: 'shop', client_message_id: clientMessageId })
      ),
      { code: '23505', constraint: 'conversation_messages_client_key' },
      'the same key from the other side'
    )
    await accepted(
      assert,
      insertMessageRow(messageValues(other, { client_message_id: clientMessageId })),
      'the same key in another conversation'
    )
  })

  test('T-SHOP-121 two item cards in one conversation are accepted', async ({ assert }) => {
    const shopId = await insertShop()
    const conversation = await insertConversation(shopId)
    const productId = await insertProduct(shopId)

    // Cards have no client_message_id, and a unique key treats nulls as distinct.
    await db.table('conversation_messages').insert(card(conversation, { product_id: productId }))
    await db.table('conversation_messages').insert(card(conversation, { product_id: productId }))

    const [{ count }] = await db
      .from('conversation_messages')
      .where('conversation_id', conversation.id)
      .where('kind', 'item')
      .count('* as count')
    assert.equal(Number(count), 2)
  })

  test('T-SHOP-121 the composite keys tie a message, its product and its shop order to one shop (23503)', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const otherShopId = await insertShop()
    const conversation = await insertConversation(shopId)
    const product = await insertProduct(shopId)
    const shopOrder = await insertShopOrder(shopId)
    const otherProduct = await insertProduct(otherShopId)
    const otherShopOrder = await insertShopOrder(otherShopId)

    await accepted(
      assert,
      insertMessageRow(card(conversation, { product_id: product })),
      "a card with the conversation's own product"
    )
    await accepted(
      assert,
      insertMessageRow(card(conversation, { shop_order_id: shopOrder.id })),
      "a card with the conversation's own shop order"
    )

    await refused(
      assert,
      insertMessageRow(messageValues(conversation, { shop_id: otherShopId })),
      { code: '23503', constraint: 'conversation_messages_conversation_fkey' },
      "a message whose shop_id is not its conversation's"
    )
    await refused(
      assert,
      insertMessageRow(messageValues(conversation, { conversation_id: randomUUID() })),
      { code: '23503', constraint: 'conversation_messages_conversation_fkey' },
      'a message of an unknown conversation'
    )
    await refused(
      assert,
      insertMessageRow(card(conversation, { product_id: otherProduct })),
      { code: '23503', constraint: 'conversation_messages_product_fkey' },
      "a card of another shop's product"
    )
    await refused(
      assert,
      insertMessageRow(card(conversation, { shop_order_id: otherShopOrder.id })),
      { code: '23503', constraint: 'conversation_messages_shop_order_fkey' },
      "a card of another shop's shop order"
    )
    await refused(
      assert,
      insertMessageRow(messageValues(conversation, { author_user_id: randomUUID() })),
      { code: '23503', constraint: 'conversation_messages_author_fkey' },
      'a message by an unknown user'
    )
  })

  test('T-SHOP-121 a product or a shop-side author with a message cannot be deleted (23001)', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const conversation = await insertConversation(shopId)
    const productId = await insertProduct(shopId)
    const memberUserId = await insertUser()
    await db.table('conversation_messages').insert(card(conversation, { product_id: productId }))
    await db
      .table('conversation_messages')
      .insert(messageValues(conversation, { author_side: 'shop', author_user_id: memberUserId }))

    await refused(
      assert,
      (trx) => trx.from('products').where('id', productId).delete(),
      { code: '23001', constraint: 'conversation_messages_product_fkey' },
      'delete the product of a card'
    )
    await refused(
      assert,
      (trx) => trx.from('users').where('id', memberUserId).delete(),
      { code: '23001', constraint: 'conversation_messages_author_fkey' },
      'delete the author of a shop message'
    )
  })

  test('T-SHOP-121 deleting a conversation deletes its messages and no other', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const conversation = await insertConversation(shopId)
    const other = await insertConversation(shopId)
    await db.table('conversation_messages').insert(messageValues(conversation))
    await db
      .table('conversation_messages')
      .insert(messageValues(conversation, { author_side: 'shop' }))
    await db.table('conversation_messages').insert(messageValues(other))

    const countOf = async (conversationId: string) => {
      const [{ count }] = await db
        .from('conversation_messages')
        .where('conversation_id', conversationId)
        .count('* as count')
      return Number(count)
    }
    assert.equal(await countOf(conversation.id), 2)

    await db.from('conversations').where('id', conversation.id).delete()

    assert.equal(await countOf(conversation.id), 0)
    assert.equal(await countOf(other.id), 1)
  })

  test('T-SHOP-121 two messages inserted in one transaction get increasing created_at', async ({
    assert,
  }) => {
    const conversation = await insertConversation(await insertShop())
    const first = randomUUID()
    const second = randomUUID()
    await db.transaction(async (trx) => {
      await trx
        .table('conversation_messages')
        .insert(messageValues(conversation, { client_message_id: first }))
      await trx
        .table('conversation_messages')
        .insert(messageValues(conversation, { client_message_id: second }))
    })

    // Compared in the database: a JavaScript Date keeps only milliseconds. The default is
    // clock_timestamp(), the time of the insert, so both are later than the start of the
    // transaction that now() reports.
    const { rows } = await db.rawQuery(
      `SELECT a.created_at < b.created_at AS increasing,
              a.created_at > now() AS after_start
         FROM conversation_messages a, conversation_messages b
        WHERE a.conversation_id = ? AND a.client_message_id = ?
          AND b.conversation_id = ? AND b.client_message_id = ?`,
      [conversation.id, first, conversation.id, second]
    )
    assert.isTrue(rows[0].increasing, 'the second message is later than the first')
    assert.isTrue(rows[0].after_start, 'created_at is the time of the insert, not now()')
  })
})
