import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import { DomainError } from '#exceptions/domain_error'
import {
  startConversation,
  type StartConversationCommand,
} from '#modules/messaging/actions/start_conversation'
import { chatTokenHash, newChatToken } from '#modules/messaging/queries'
import { clientNetwork, rateLimitKey, rateLimiter } from '#modules/platform/rate_limits'
import { pointsOf } from '#tests/support/chat_guests'
import { commitWhileWaiting, purgeOwnerShop } from '#tests/support/concurrency'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import { forgetKeys, randomIPv4 } from '#tests/support/identity'
import { insertVisitor } from '#tests/support/schema_rows'
import { createOwnerShop, type OwnerShop } from '#tests/support/shops'

/*
 * The races of a guest's first start, committed for real on separate connections (docs/10 §3.3;
 * docs/06 §13.8 "Guests", §9.1; 04a §14.4 "Locks", §14.6; chat part C3). Each round builds its own
 * active shop and its own browser token, calls the action directly so that every call is a
 * request of its own, and deletes what it committed (`removeRound`). A deadlock, a constraint
 * error or any other rejection fails the round, unless the test says it is the answer.
 *
 * - T-SHOP-019, two first starts at once with one cookie that no row holds yet: the second
 *   `INSERT … ON CONFLICT (token_hash) DO NOTHING` waits for the first, then both meet one
 *   `chat_visitors` row and, under the advisory lock on (shop, browser), one conversation with
 *   both messages. Only the call that created the conversation took a point of each start limit.
 * - T-SHOP-019, a retry sent while the first start still runs, with the browser and the network
 *   one point short of their limits: both are answered with the first message, since only a
 *   creation takes a point and the retry is not one. Were the points taken before the lock, the
 *   retry would be the fourth of the browser and refused.
 * - T-SEC-046, a known browser whose row is deleted while its start waits (a sign-in deletes it,
 *   chat part C3's second pull request): the start holds the row `FOR KEY SHARE`, so the delete
 *   waits, or when the delete came first the start answers 401, and no conversation or point is left.
 */

const ROUNDS = 5

type Round = { shop: OwnerShop; token: string; tokenHash: Buffer; hex: string; network: string }

// A new active shop and a browser token with no row, the shop committed.
async function newRound(): Promise<Round> {
  const shop = await createOwnerShop()
  const token = newChatToken()
  const tokenHash = chatTokenHash(token) as Buffer
  return {
    shop,
    token,
    tokenHash,
    hex: tokenHash.toString('hex'),
    network: clientNetwork(randomIPv4()),
  }
}

// Deletes what a round committed, as the migrator, then the shop (`purgeOwnerShop`), and the limiter keys.
async function removeRound(round: Round) {
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    await trx.from('conversations').where('shop_id', round.shop.shopId).delete()
    await trx.from('chat_visitors').where('token_hash', round.tokenHash).delete()
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
  await purgeOwnerShop(round.shop)
  await forgetKeys('chat_start_guest', round.hex)
  await forgetKeys('chat_start_guest_ip', round.network)
}

// A guest's start of a browser that no row names yet; `overrides` replace members of the command.
function firstStart(
  round: Round,
  overrides: Partial<StartConversationCommand> = {}
): StartConversationCommand {
  return {
    customer: { kind: 'new_guest', tokenHash: round.tokenHash },
    guest: { name: 'Sita Shrestha', email: 'sita@example.com' },
    guestOrderNumbers: [],
    origin: { tokenHash: round.tokenHash, network: round.network },
    shopSlug: round.shop.slug,
    entryPoint: 'cart',
    item: null,
    clientMessageId: randomUUID(),
    body: 'Can you deliver to Pokhara by Friday?',
    ...overrides,
  }
}

// What a rejected call was, for the failure message: its class and SQLSTATE or problem code, never its text.
function describeFailure(result: PromiseRejectedResult) {
  const reason = result.reason as {
    constructor?: { name?: string }
    code?: unknown
    problemCode?: unknown
  } | null
  const name = reason?.constructor?.name ?? typeof reason
  const code = reason?.problemCode ?? reason?.code
  return typeof code === 'string' ? `${name} ${code}` : name
}

// The values of two settled calls, or a failure that names both outcomes.
function bothAnswered<T>(
  assert: Assert,
  results: readonly PromiseSettledResult<T>[],
  round: number
) {
  const failures = results.filter(
    (result): result is PromiseRejectedResult => result.status === 'rejected'
  )
  if (failures.length > 0) {
    assert.fail(`round ${round}: ${failures.map((failure) => describeFailure(failure)).join(', ')}`)
  }
  return results.map((result) => (result as PromiseFulfilledResult<T>).value)
}

test.group('T-SHOP-019 the races of a guest’s first start', () => {
  test('T-SHOP-019 two first starts at once with one cookie give one browser row and one conversation with both messages, and only its creator takes the start points', async ({
    assert,
  }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const made = await newRound()
      try {
        const starts = [
          firstStart(made, { entryPoint: 'cart', body: 'Asked from the cart' }),
          firstStart(made, { entryPoint: 'checkout', body: 'Asked at the checkout' }),
        ]
        const results = await Promise.allSettled(starts.map((start) => startConversation(start)))
        const answers = bothAnswered(assert, results, round)

        // One row of the browser, found by the token's hash.
        const visitors = await db.from('chat_visitors').where('token_hash', made.tokenHash)
        assert.lengthOf(visitors, 1, `round ${round}: browser rows`)

        // One conversation, the browser's, made by exactly one of the two calls.
        const conversations = await db.from('conversations').where('shop_id', made.shop.shopId)
        assert.lengthOf(conversations, 1, `round ${round}: conversations`)
        const [conversation] = conversations
        assert.equal(conversation.started_visitor_id, visitors[0].id)
        assert.isNull(conversation.customer_user_id)
        assert.deepEqual(
          answers.map((answer) => answer.conversationId),
          [conversation.id, conversation.id],
          `round ${round}: the answers name one conversation`
        )
        const creators = answers.flatMap((answer, index) => (answer.created ? [index] : []))
        assert.lengthOf(creators, 1, `round ${round}: one call created it`)
        assert.equal(
          conversation.started_from,
          starts[creators[0]].entryPoint,
          `round ${round}: started_from`
        )

        // Both messages, none with an author.
        const rows = await db
          .from('conversation_messages')
          .where('conversation_id', conversation.id)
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
        assert.isTrue(
          rows.every((row) => row.author_user_id === null),
          `round ${round}: no author`
        )

        // Only the creation took the points: one of each limit, not two.
        assert.equal(
          await pointsOf('chat_start_guest', made.hex),
          1,
          `round ${round}: browser point`
        )
        assert.equal(
          await pointsOf('chat_start_guest_ip', made.network),
          1,
          `round ${round}: network point`
        )
      } finally {
        await removeRound(made)
      }
    }
  })

  test('T-SHOP-019 a retry sent while the first start still runs is not refused by the limits, with the browser and the network one point short', async ({
    assert,
  }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const made = await newRound()
      try {
        // The browser has made two of its three new chats this hour, and the network four of its five.
        const browser = rateLimiter('chat_start_guest')
        const browserKey = rateLimitKey('chat_start_guest', made.hex)
        for (let taken = 0; taken < 2; taken++) await browser.consume(browserKey)
        const network = rateLimiter('chat_start_guest_ip', { requests: 5 })
        const networkKey = rateLimitKey('chat_start_guest_ip', made.network)
        for (let taken = 0; taken < 4; taken++) await network.consume(networkKey)

        // The same start twice at once: the answer of a lost first call, sent again too early.
        const start = firstStart(made)
        const results = await Promise.allSettled([
          startConversation(start),
          startConversation(start),
        ])
        const answers = bothAnswered(assert, results, round)

        assert.equal(answers[0].message.id, answers[1].message.id, `round ${round}: one message`)
        assert.deepEqual(
          answers.map((answer) => answer.created).sort(),
          [false, true],
          `round ${round}: one created it`
        )
        const rows = await db
          .from('conversation_messages')
          .where('client_message_id', start.clientMessageId)
        assert.lengthOf(rows, 1, `round ${round}: rows`)
        assert.lengthOf(
          await db.from('conversations').where('shop_id', made.shop.shopId),
          1,
          `round ${round}: conversations`
        )
        // The creation took the third and the fifth point; the retry took none, so neither limit refused it.
        assert.equal(await pointsOf('chat_start_guest', made.hex), 3, `round ${round}: browser`)
        assert.equal(
          await pointsOf('chat_start_guest_ip', made.network),
          5,
          `round ${round}: network`
        )
      } finally {
        await removeRound(made)
      }
    }
  })
})

test.group('T-SEC-046 a guest’s start while its browser row goes', () => {
  test('T-SEC-046 a known browser’s start that waits on its row while a sign-in deletes it answers 401 and leaves no conversation and no point', async ({
    assert,
  }) => {
    const made = await newRound()
    try {
      const visitorId = await insertVisitor({ token_hash: made.tokenHash })
      const trx = await db.transaction()
      const outcome = await commitWhileWaiting(trx, {
        write: (writer) => writer.from('chat_visitors').where('id', visitorId).delete(),
        request: () =>
          startConversation(
            firstStart(made, { customer: { kind: 'guest', visitorId, verifiedEmail: null } })
          ).then(
            (value) => ({ value }),
            (error: unknown) => ({ error })
          ),
        relation: 'chat_visitors',
      })

      assert.isTrue('error' in outcome, 'the start was refused')
      const error = (outcome as { error: unknown }).error
      assert.instanceOf(error, DomainError)
      assert.equal((error as DomainError).problemCode, 'UNAUTHENTICATED')
      assert.lengthOf(await db.from('conversations').where('shop_id', made.shop.shopId), 0)
      assert.lengthOf(await db.from('chat_visitors').where('token_hash', made.tokenHash), 0)
      assert.isNull(await pointsOf('chat_start_guest', made.hex))
      assert.isNull(await pointsOf('chat_start_guest_ip', made.network))
    } finally {
      await removeRound(made)
    }
  })
})
