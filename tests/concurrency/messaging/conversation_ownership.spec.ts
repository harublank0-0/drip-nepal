import { randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import transmit from '@adonisjs/transmit/services/main'
import { UserFactory } from '#database/factories/user_factory'
import { DomainError } from '#exceptions/domain_error'
import { markConversationRead } from '#modules/messaging/actions/mark_read'
import { sendMessage } from '#modules/messaging/actions/send_message'
import { forgetChecksOfShops } from '#tests/support/chat_emails'
import { commitWhileWaiting, purgeOwnerShop } from '#tests/support/concurrency'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import { useJobBoss } from '#tests/support/jobs'
import {
  guestMessageValues,
  insertGuestConversation,
  insertVisitor,
} from '#tests/support/schema_rows'
import { createOwnerShop, type OwnerShop } from '#tests/support/shops'

/*
 * T-SEC-046, a conversation that changes hands while a call waits for it (docs/07 §4.6 "Guests in
 * chat", ruling R10; 04a §14.4 "Locks"; chat part C3). Chat part C3 moves a guest's chats into an
 * account, and a verified owner's message takes a chat over from the browser that started it, so
 * a call that found the conversation in its scope before the lock proves nothing once it holds
 * the lock. The calls below are the actions themselves, each a request of its own, committed for
 * real on separate connections (docs/10 §3.3):
 *
 * - `sendMessage` of a guest browser waits on the conversation's row, while another transaction
 *   gives the conversation to an account and commits: the send answers 404 `NOT_FOUND` with
 *   nothing written and no signal sent. Were the scope read before the lock, the message would
 *   land in the account's conversation, by no author.
 * - `markConversationRead` the same, for a mark that would move and for one that would move
 *   nothing, since the mark was already at that message: the second still answers "not yours"
 *   (404), not "already read" (204).
 *
 * Each call waits for the row lock on purpose: a call that never waits (a plain read before the
 * lock) makes the wait below time out, and the test fails.
 */

type Round = {
  shop: OwnerShop
  accountId: string
  visitorId: string
  conversationId: string
  messageId: string
}

// A new active shop, an account, and a guest browser with a conversation of the shop's, all committed.
async function newRound(): Promise<Round> {
  const shop = await createOwnerShop()
  const account = await UserFactory.create()
  const visitorId = await insertVisitor()
  const chat = await insertGuestConversation(shop.shopId, { started_visitor_id: visitorId })
  const [message] = await db
    .table('conversation_messages')
    .insert(guestMessageValues(chat))
    .returning('id')
  return {
    shop,
    accountId: account.id,
    visitorId,
    conversationId: chat.id,
    messageId: message.id as string,
  }
}

// Deletes what a round committed, as the migrator, then the shop (`purgeOwnerShop`).
async function removeRound(round: Round) {
  await forgetChecksOfShops([round.shop.shopId])
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    await trx.from('conversations').where('shop_id', round.shop.shopId).delete()
    await trx.from('chat_visitors').where('id', round.visitorId).delete()
    await trx.from('sessions').where('user_id', round.accountId).delete()
    await trx.from('users').where('id', round.accountId).delete()
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
  await purgeOwnerShop(round.shop)
}

// As chat part C3 gives a guest's chat to an account: the account in, every guest column and the browser out.
const giveToAccount = (round: Round) => async (trx: TransactionClientContract) => {
  await trx.from('conversations').where('id', round.conversationId).update({
    customer_user_id: round.accountId,
    guest_name: null,
    guest_email: null,
    started_visitor_id: null,
    guest_age_confirmed_at: null,
    guest_notice_version: null,
  })
}

const guestOf = (round: Round) =>
  ({ kind: 'guest', visitorId: round.visitorId, verifiedEmail: null, openedIds: [] }) as const

// What a call answered, or what it threw: the race must end in one or the other.
type Outcome<T> = { value: T } | { error: unknown }
const settled = <T>(call: Promise<T>): Promise<Outcome<T>> =>
  call.then(
    (value) => ({ value }),
    (error: unknown) => ({ error })
  )

// The chat signals Transmit broadcasts from now on; call `stop` in a `finally`.
function listen() {
  const seen: { channel: string; payload: unknown }[] = []
  const stop = transmit.on('broadcast', (message) => {
    if (message.channel.startsWith('chat/')) seen.push(message)
  })
  return { seen, stop }
}

async function messagesOf(conversationId: string) {
  const rows = await db.from('conversation_messages').where('conversation_id', conversationId)
  return rows.length
}

async function readMarkOf(conversationId: string) {
  const row = await db
    .from('conversations')
    .where('id', conversationId)
    .select(db.raw('customer_read_at::text AS read'))
    .first()
  return row.read as string | null
}

/*
 * Runs `request` while another transaction holds the conversation and gives it to the account,
 * which commits once the request waits on the row; answers what the request answered. The
 * signals sent while it ran are in `seen`.
 */
async function raceAgainstGift<T>(round: Round, request: () => Promise<T>) {
  const { seen, stop } = listen()
  try {
    const trx = await db.transaction()
    const outcome = await commitWhileWaiting(trx, {
      write: giveToAccount(round),
      request: () => settled(request()),
      relation: 'conversations',
    })
    await nextTurn()
    return { outcome, seen }
  } finally {
    stop()
  }
}

test.group('T-SEC-046 a conversation that changes hands while a call waits', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  test('T-SEC-046 a guest’s send that waits on the row while the conversation goes to an account answers 404 and writes nothing', async ({
    assert,
  }) => {
    const round = await newRound()
    try {
      // The browser may write while the conversation is its own.
      const control = await sendMessage({
        customer: guestOf(round),
        conversationId: round.conversationId,
        clientMessageId: randomUUID(),
        body: 'Is M in stock?',
      })
      assert.isTrue(control.created)
      await nextTurn()
      const before = await messagesOf(round.conversationId)

      const { outcome, seen } = await raceAgainstGift(round, () =>
        sendMessage({
          customer: guestOf(round),
          conversationId: round.conversationId,
          clientMessageId: randomUUID(),
          body: 'Too late',
        })
      )

      assert.isTrue('error' in outcome, 'the send was refused')
      const error = (outcome as { error: unknown }).error
      assert.instanceOf(error, DomainError)
      assert.equal((error as DomainError).problemCode, 'NOT_FOUND')
      assert.equal(await messagesOf(round.conversationId), before, 'nothing was written')
      assert.lengthOf(seen, 0, 'no signal was sent')
      const owner = await db.from('conversations').where('id', round.conversationId).first()
      assert.equal(owner.customer_user_id, round.accountId)
    } finally {
      await removeRound(round)
    }
  })

  test('T-SEC-046 a guest’s read mark that waits on the row while the conversation goes to an account answers 404 and moves nothing', async ({
    assert,
  }) => {
    const round = await newRound()
    try {
      const before = await readMarkOf(round.conversationId)
      assert.isNull(before)

      const { outcome, seen } = await raceAgainstGift(round, () =>
        markConversationRead({
          scope: { customer: guestOf(round) },
          conversationId: round.conversationId,
          lastMessageId: round.messageId,
        })
      )

      assert.isTrue('error' in outcome, 'the mark was refused')
      const error = (outcome as { error: unknown }).error
      assert.instanceOf(error, DomainError)
      assert.equal((error as DomainError).problemCode, 'NOT_FOUND')
      assert.equal(await readMarkOf(round.conversationId), before, 'the mark did not move')
      assert.lengthOf(seen, 0, 'no signal was sent')
    } finally {
      await removeRound(round)
    }
  })

  test('T-SEC-046 a read mark that would move nothing still answers 404 once the conversation is not the guest’s', async ({
    assert,
  }) => {
    const round = await newRound()
    try {
      // The mark is already at this message: the same call is a 204 while the conversation is theirs.
      await markConversationRead({
        scope: { customer: guestOf(round) },
        conversationId: round.conversationId,
        lastMessageId: round.messageId,
      })
      const marked = await readMarkOf(round.conversationId)
      assert.isNotNull(marked)
      await markConversationRead({
        scope: { customer: guestOf(round) },
        conversationId: round.conversationId,
        lastMessageId: round.messageId,
      })
      await nextTurn()

      const { outcome, seen } = await raceAgainstGift(round, () =>
        markConversationRead({
          scope: { customer: guestOf(round) },
          conversationId: round.conversationId,
          lastMessageId: round.messageId,
        })
      )

      assert.isTrue('error' in outcome, 'not "already read": not theirs any more')
      const error = (outcome as { error: unknown }).error
      assert.instanceOf(error, DomainError)
      assert.equal((error as DomainError).problemCode, 'NOT_FOUND')
      assert.equal(await readMarkOf(round.conversationId), marked)
      assert.lengthOf(seen, 0)
    } finally {
      await removeRound(round)
    }
  })
})
