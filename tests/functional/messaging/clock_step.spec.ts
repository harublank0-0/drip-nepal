import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import { forgetChatGuests } from '#tests/support/chat_guests'
import {
  accountScene,
  memberOf,
  sendBody,
  shopParty,
  type Party,
  type Reply,
} from '#tests/support/chat_photo_sends'
import { call, customer, forgetMade } from '#tests/support/checkout'
import { useJobBoss } from '#tests/support/jobs'
import { listed } from '#tests/support/listings'
import { chatSwitchedOn } from '#tests/support/live'
import { accountChat } from '#tests/support/schema_rows'
import { createOwnerShop } from '#tests/support/shops'

/*
 * T-SHOP-121, a database clock that steps back (docs/04a §14.5 "A backward clock step"; 06 §13.8
 * "Writing a message"; chat part C6). The step is played by moving data, not clocks (docs/10): the
 * newest message, and the conversation's times with it, are stamped an hour ahead, which to the
 * next insert is the same as a clock that went back an hour. Stamped by the clock alone, the next
 * message would sort before the newest one, and `conversations_last_message_check` would answer 500
 * to a side whose last message is not the newest.
 */

const START = '/api/v1/conversations'

// The newest message this far from the clock, with every time of the conversation that its send
// would have set.
async function stampNewest(conversationId: string, from: '1 hour' | '-1 minute') {
  await db.rawQuery(
    `WITH ahead AS (
       UPDATE conversation_messages SET created_at = clock_timestamp() + ?::interval
        WHERE id = (SELECT id FROM conversation_messages WHERE conversation_id = ?
                     ORDER BY created_at DESC, id DESC LIMIT 1)
       RETURNING author_side, created_at)
     UPDATE conversations c
        SET last_message_at = a.created_at,
            last_customer_message_at =
              CASE WHEN a.author_side = 'customer' THEN a.created_at ELSE c.last_customer_message_at END,
            customer_read_at =
              CASE WHEN a.author_side = 'customer' THEN a.created_at ELSE c.customer_read_at END,
            last_shop_message_at =
              CASE WHEN a.author_side = 'shop' THEN a.created_at ELSE c.last_shop_message_at END,
            shop_read_at = CASE WHEN a.author_side = 'shop' THEN a.created_at ELSE c.shop_read_at END
       FROM ahead a
      WHERE c.id = ?`,
    [from, conversationId, conversationId]
  )
}

// The rows of a conversation, oldest first, each with the milliseconds since the row before it.
async function stored(conversationId: string) {
  const result = await db.rawQuery(
    `SELECT id, kind,
            (extract(epoch FROM created_at - lag(created_at) OVER (ORDER BY created_at, id))
              * 1000)::float8 AS gap
       FROM conversation_messages
      WHERE conversation_id = ?
      ORDER BY created_at, id`,
    [conversationId]
  )
  return result.rows as { id: string; kind: string; gap: number | null }[]
}

// Every time of a conversation and of its rows, as text so that the microseconds count.
async function times(conversationId: string) {
  const result = await db.rawQuery(
    `SELECT c.last_message_at::text, c.last_customer_message_at::text, c.last_shop_message_at::text,
            c.customer_read_at::text, c.shop_read_at::text,
            (SELECT array_agg(m.created_at::text ORDER BY m.created_at, m.id)
               FROM conversation_messages m WHERE m.conversation_id = c.id) AS rows
       FROM conversations c WHERE c.id = ?`,
    [conversationId]
  )
  return result.rows[0] as Record<string, unknown>
}

// Whether the conversation's times are those of the named messages, to the microsecond.
async function timesFollow(conversationId: string, customerId: string, shopId: string) {
  const result = await db.rawQuery(
    `SELECT c.last_message_at = (SELECT max(created_at) FROM conversation_messages
                                  WHERE conversation_id = c.id) AS newest,
            c.last_customer_message_at = k.created_at AS last_customer,
            c.customer_read_at = k.created_at AS customer_read,
            c.last_shop_message_at = s.created_at AS last_shop,
            c.shop_read_at = s.created_at AS shop_read
       FROM conversations c, conversation_messages k, conversation_messages s
      WHERE c.id = ? AND k.id = ? AND s.id = ?`,
    [conversationId, customerId, shopId]
  )
  return result.rows[0] as Record<string, boolean>
}

const ALL_FOLLOW = {
  newest: true,
  last_customer: true,
  customer_read: true,
  last_shop: true,
  shop_read: true,
}

// The ID of the message a 201 or a 200 answered.
function messageOf(answer: Reply, status: number) {
  if (answer.status !== status) throw new Error(`answered ${answer.status}: ${answer.text}`)
  return (answer.body.data.message?.id ?? answer.body.data.id) as string
}

// The IDs of the thread, newest first, one row a page, so that every row is once behind a cursor.
async function pagedIds(party: Party, path: string) {
  const ids: string[] = []
  let cursor: string | null = null
  do {
    const query: string = cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`
    const page: Reply = await party.request('GET', `${path}?limit=1${query}`)
    if (page.status !== 200) throw new Error(`the page answered ${page.status}: ${page.text}`)
    ids.push(...(page.body.data as { id: string }[]).map((row) => row.id))
    cursor = page.body.meta.next_cursor as string | null
  } while (cursor !== null && ids.length < 20)
  return ids
}

// The thread and the list of one side show the rows in the order they were stored.
async function assertShown(
  assert: Assert,
  party: Party,
  path: string,
  conversationId: string,
  newestFirst: string[],
  preview: string
) {
  const thread = await party.request('GET', path)
  assert.equal(thread.status, 200, thread.text)
  const data = thread.body.data as { id: string; created_at: string }[]
  assert.deepEqual(
    data.map((row) => row.id),
    newestFirst,
    `the ${party.side}'s thread`
  )
  assert.deepEqual(await pagedIds(party, path), newestFirst, `the ${party.side}'s older pages`)
  const list = await party.request('GET', party.conversations)
  assert.equal(list.status, 200, list.text)
  const item = (list.body.data as Record<string, unknown>[]).find(
    (row) => row.id === conversationId
  )
  assert.deepInclude(
    item,
    { last_message_preview: preview, last_message_at: data[0].created_at },
    `the ${party.side}'s list`
  )
}

test.group('T-SHOP-121 a clock that steps back', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.teardown(async () => {
    await forgetMade()
    await forgetChatGuests()
  })

  test('T-SHOP-121 with the newest message an hour ahead, a shop’s and a customer’s sends answer 201, each a millisecond after the one before, the times follow, and both lists, threads and their older pages keep the order', async ({
    assert,
  }) => {
    const { sender, reader, conversationId: id } = await accountScene()
    const [first] = await stored(id)
    await stampNewest(id, '1 hour')

    const answered = messageOf(
      await reader.request('POST', reader.messages, sendBody({ body: 'first' })),
      201
    )
    const asked = messageOf(
      await sender.request('POST', sender.messages, sendBody({ body: 'second' })),
      201
    )
    const again = messageOf(
      await reader.request('POST', reader.messages, sendBody({ body: 'third' })),
      201
    )

    const rows = await stored(id)
    assert.deepEqual(
      rows.map((row) => [row.id, row.gap]),
      [
        [first.id, null],
        [answered, 1],
        [asked, 1],
        [again, 1],
      ]
    )
    assert.deepEqual(await timesFollow(id, asked, again), ALL_FOLLOW)
    const newestFirst = [again, asked, answered, first.id]
    await assertShown(assert, sender, sender.messages, id, newestFirst, 'third')
    await assertShown(assert, reader, reader.messages, id, newestFirst, 'third')
  })

  test('T-SHOP-121 with the shop’s message an hour ahead, a start with a card and then a send are stored after it, the card before its message, and the times follow', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const product = await listed(
      { id: shop.shopId, slug: shop.slug, name: shop.name },
      { title: 'Linen kurta' }
    )
    const manager = await memberOf(shop)
    const { user, client } = await customer()
    const chat = await accountChat(shop.shopId, user.id)
    const staff = shopParty(manager.request, shop.slug, chat.id, manager.userId)
    const reply = messageOf(await staff.request('POST', staff.messages, sendBody()), 201)
    await stampNewest(chat.id, '1 hour')

    // The customer has a chat with the shop already, so the start goes into it and answers 200.
    const started = messageOf(
      await call(client, 'POST', START, {
        shop_slug: shop.slug,
        entry_point: 'product',
        item: { type: 'product', product_public_id: product.publicId },
        client_message_id: randomUUID(),
        body: 'Is M true to size?',
      }),
      200
    )
    const sent = messageOf(
      await call(client, 'POST', `${START}/${chat.id}/messages`, sendBody()),
      201
    )

    const rows = await stored(chat.id)
    assert.deepEqual(
      rows.map((row) => row.kind),
      ['message', 'message', 'item', 'message', 'message']
    )
    const card = rows[2]
    assert.deepEqual(
      rows.map((row) => row.id),
      [chat.messageId, reply, card.id, started, sent]
    )
    assert.deepEqual(
      rows.slice(2).map((row) => row.gap),
      [1, 1, 1],
      'the card, its message and the send'
    )
    assert.deepEqual(await timesFollow(chat.id, sent, reply), ALL_FOLLOW)
    const thread = await staff.request('GET', staff.messages)
    assert.equal(thread.status, 200, thread.text)
    assert.deepEqual(
      (thread.body.data as { id: string }[]).map((row) => row.id),
      [sent, started, card.id, reply, chat.messageId]
    )
  })

  test('T-SHOP-121 a start that makes a conversation answers 201, with its card stored before its message', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const product = await listed(
      { id: shop.shopId, slug: shop.slug, name: shop.name },
      { title: 'Wool shawl' }
    )
    const { client } = await customer()

    const answer = await call(client, 'POST', START, {
      shop_slug: shop.slug,
      entry_point: 'product',
      item: { type: 'product', product_public_id: product.publicId },
      client_message_id: randomUUID(),
      body: 'Is this warm?',
    })

    const message = messageOf(answer, 201)
    const rows = await stored(answer.body.data.conversation_id as string)
    assert.deepEqual(
      rows.map((row) => row.kind),
      ['item', 'message']
    )
    assert.equal(rows[1].id, message)
    assert.isAtLeast(rows[1].gap as number, 1)
  })

  test('T-SHOP-121 with a normal clock a message’s time is the clock’s own, not the newest row’s', async ({
    assert,
  }) => {
    const { sender, conversationId: id } = await accountScene()
    const now = async () => {
      const result = await db.rawQuery('SELECT clock_timestamp()::text AS now')
      return result.rows[0].now as string
    }

    // Old enough that a time counted on from it cannot pass for the clock's.
    await stampNewest(id, '-1 minute')
    const before = await now()
    const sent = messageOf(await sender.request('POST', sender.messages, sendBody()), 201)
    const after = await now()

    const result = await db.rawQuery(
      `SELECT created_at BETWEEN ?::timestamptz AND ?::timestamptz AS from_the_clock
         FROM conversation_messages WHERE id = ? AND conversation_id = ?`,
      [before, after, sent, id]
    )
    assert.isTrue(result.rows[0].from_the_clock)
  })

  test('T-SHOP-121 while the newest message is ahead, a retry answers the first message and moves nothing', async ({
    assert,
  }) => {
    const { sender, conversationId: id } = await accountScene()
    await stampNewest(id, '1 hour')
    const body = sendBody()
    const first = messageOf(await sender.request('POST', sender.messages, body), 201)
    const before = await times(id)

    const retried = await sender.request('POST', sender.messages, body)

    assert.equal(messageOf(retried, 200), first)
    assert.deepEqual(await times(id), before)
  })
})
