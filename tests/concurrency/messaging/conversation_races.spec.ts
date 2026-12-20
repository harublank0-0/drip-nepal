import { randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import transmit from '@adonisjs/transmit/services/main'
import { UserFactory } from '#database/factories/user_factory'
import { sendMessage } from '#modules/messaging/actions/send_message'
import { startConversation } from '#modules/messaging/actions/start_conversation'
import { forgetChecksOfShops } from '#tests/support/chat_emails'
import { purgeOwnerShop } from '#tests/support/concurrency'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import { useJobBoss } from '#tests/support/jobs'
import { createOwnerShop, type OwnerShop } from '#tests/support/shops'

/*
 * The two races of chat's writes, committed for real on separate connections (docs/10 §3.3;
 * docs/04a §14.4 "Locks", §14.5 "Writing a message"; chat part C2). Each round builds its own
 * active shop and its own customer, calls the actions directly, so every call is a request of its
 * own, and deletes what it committed (`removeRound`). A deadlock, a constraint error or any other
 * rejection fails the round: both calls of a race must be answered.
 *
 * - T-SHOP-015, two `startConversation` calls at once for one customer and shop, with different
 *   `client_message_id`s and different entry points: the advisory lock on the pair (shop,
 *   customer) lets one create the conversation and the other reuse it, so there is one
 *   conversation, both messages in it, and the `started_from` of the call that created it.
 *   Without the lock both calls find no conversation and make one each (no unique index keeps the
 *   pair single, 04a §14.4).
 * - T-SHOP-121, two `sendMessage` calls at once with one `client_message_id`: one row holds the
 *   key, one call created it and the other found it, both answers carry its ID, and one signal
 *   goes to each channel, not two.
 */

const ROUNDS = 5

type Round = { shop: OwnerShop; customerId: string }

// A new active shop and a new customer, both committed.
async function newRound(): Promise<Round> {
  const shop = await createOwnerShop()
  const customer = await UserFactory.create()
  return { shop, customerId: customer.id }
}

/*
 * Deletes what a round committed, as the migrator: the shop's conversations (their messages go
 * with them, `ON DELETE CASCADE`), which the shop's and the customer's rows are RESTRICTed
 * by, then the customer, then the shop with its owner (`purgeOwnerShop`).
 */
async function removeRound({ shop, customerId }: Round) {
  await forgetChecksOfShops([shop.shopId])
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    await trx.from('conversations').where('shop_id', shop.shopId).delete()
    await trx.from('sessions').where('user_id', customerId).delete()
    await trx.from('users').where('id', customerId).delete()
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
  await purgeOwnerShop(shop)
}

// What a rejected call was, for the failure message: its class and SQLSTATE or problem code, never its text.
function describeFailure(result: PromiseRejectedResult) {
  const reason = result.reason as { constructor?: { name?: string }; code?: unknown } | null
  const name = reason?.constructor?.name ?? typeof reason
  return typeof reason?.code === 'string' ? `${name} ${reason.code}` : name
}

// The values of two settled calls, or a failure that names both outcomes.
function bothAnswered<T>(
  assert: Assert,
  results: readonly PromiseSettledResult<T>[],
  round: number
): T[] {
  const failures = results.filter(
    (result): result is PromiseRejectedResult => result.status === 'rejected'
  )
  if (failures.length > 0) {
    assert.fail(`round ${round}: ${failures.map((failure) => describeFailure(failure)).join(', ')}`)
  }
  return results.map((result) => (result as PromiseFulfilledResult<T>).value)
}

type EntryPoint = 'cart' | 'checkout'

test.group('T-SHOP-015 T-SHOP-121 the chat races', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  test('T-SHOP-015 two starts at once for one customer and shop give one conversation, both messages and the first start’s started_from', async ({
    assert,
  }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const made = await newRound()
      try {
        const starts: { entryPoint: EntryPoint; clientMessageId: string; body: string }[] = [
          { entryPoint: 'cart', clientMessageId: randomUUID(), body: 'Asked from the cart' },
          { entryPoint: 'checkout', clientMessageId: randomUUID(), body: 'Asked at the checkout' },
        ]
        const results = await Promise.allSettled(
          starts.map((start) =>
            startConversation({
              customer: { kind: 'user', userId: made.customerId },
              guest: null,
              guestOrderNumbers: [],
              origin: null,
              shopSlug: made.shop.slug,
              entryPoint: start.entryPoint,
              item: null,
              clientMessageId: start.clientMessageId,
              body: start.body,
            })
          )
        )
        const answers = bothAnswered(assert, results, round)

        // One conversation, made by exactly one of the two calls and reused by the other.
        const conversations = await db
          .from('conversations')
          .where({ shop_id: made.shop.shopId, customer_user_id: made.customerId })
        assert.lengthOf(conversations, 1, `round ${round}: conversations`)
        const [conversation] = conversations
        assert.deepEqual(
          answers.map((answer) => answer.conversationId),
          [conversation.id, conversation.id],
          `round ${round}: the answers name one conversation`
        )
        const creators = answers.flatMap((answer, index) => (answer.created ? [index] : []))
        assert.lengthOf(creators, 1, `round ${round}: one call created it`)
        // The label is the entry point of the call that created the conversation, whichever it was.
        assert.equal(
          conversation.started_from,
          starts[creators[0]].entryPoint,
          `round ${round}: started_from`
        )

        // Both messages are in it, and no card (the item is null), each answered with its own ID.
        const rows = await db
          .from('conversation_messages')
          .where('conversation_id', conversation.id)
          .orderBy([
            { column: 'created_at', order: 'asc' },
            { column: 'id', order: 'asc' },
          ])
        assert.deepEqual(
          rows.map((row) => row.kind),
          ['message', 'message'],
          `round ${round}: kinds`
        )
        assert.sameMembers(
          rows.map((row) => row.client_message_id as string),
          starts.map((start) => start.clientMessageId),
          `round ${round}: client_message_id`
        )
        assert.sameMembers(
          rows.map((row) => row.id as string),
          answers.map((answer) => answer.message.id),
          `round ${round}: message IDs`
        )

        // The conversation's times are the newest message's own `created_at`, to the microsecond.
        const times = await db.rawQuery(
          `SELECT c.last_message_at = (SELECT max(m.created_at) FROM conversation_messages m
                                        WHERE m.conversation_id = c.id) AS last_message
             FROM conversations c WHERE c.id = ?`,
          [conversation.id]
        )
        assert.isTrue(times.rows[0].last_message, `round ${round}: last_message_at`)
      } finally {
        await removeRound(made)
      }
    }
  })

  test('T-SHOP-121 two sends at once with one client_message_id give one row, both answers carry its ID, and one signal goes to each channel', async ({
    assert,
  }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const made = await newRound()
      try {
        const started = await startConversation({
          customer: { kind: 'user', userId: made.customerId },
          guest: null,
          guestOrderNumbers: [],
          origin: null,
          shopSlug: made.shop.slug,
          entryPoint: 'cart',
          item: null,
          clientMessageId: randomUUID(),
          body: 'Can you deliver to Pokhara by Friday?',
        })
        const clientMessageId = randomUUID()
        const send = () =>
          sendMessage({
            customer: { kind: 'user', userId: made.customerId },
            conversationId: started.conversationId,
            clientMessageId,
            body: 'Is M in stock?',
          })

        // Every chat signal from now on: the start's own went out before the listener.
        const signals: { channel: string; payload: unknown }[] = []
        const stop = transmit.on('broadcast', (message) => {
          if (message.channel.startsWith('chat/')) signals.push(message)
        })
        // `allSettled` never rejects; the listeners of the library run a turn after the commit.
        const results = await Promise.allSettled([send(), send()])
        await nextTurn()
        stop()
        const answers = bothAnswered(assert, results, round)

        // One row holds the key; one call created it and the other found it; both name it.
        const rows = await db
          .from('conversation_messages')
          .where({ conversation_id: started.conversationId, client_message_id: clientMessageId })
        assert.lengthOf(rows, 1, `round ${round}: rows`)
        assert.deepEqual(
          answers.map((answer) => answer.message.id),
          [rows[0].id, rows[0].id],
          `round ${round}: both answers carry the row's ID`
        )
        assert.deepEqual(
          answers.map((answer) => answer.created).sort(),
          [false, true],
          `round ${round}: one created it`
        )
        // The first message and this one: no second copy.
        const total = await db
          .from('conversation_messages')
          .where('conversation_id', started.conversationId)
          .count('* as total')
        assert.equal(Number(total[0].total), 2, `round ${round}: messages in the conversation`)

        // One `message` signal on each channel, from the call that wrote, and none from the other.
        const payload = {
          type: 'message',
          conversation_id: started.conversationId,
          message_id: rows[0].id as string,
        }
        assert.sameDeepMembers(
          signals,
          [
            { channel: `chat/shops/${made.shop.shopId}`, payload },
            { channel: `chat/conversations/${started.conversationId}`, payload },
          ],
          `round ${round}: signals`
        )
      } finally {
        await removeRound(made)
      }
    }
  })
})
