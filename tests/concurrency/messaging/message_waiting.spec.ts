import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { hmacKeys } from '#config/crypto'
import { UserFactory } from '#database/factories/user_factory'
import { setChatEmails } from '#modules/messaging/actions/set_chat_emails'
import { checkMessageWaiting, type WaitingOutcome } from '#modules/messaging/jobs/message_waiting'
import { messagesWaitingEmail, replyWaitingEmail, signStopLink } from '#modules/messaging/queries'
import {
  accountWrites,
  ageChat,
  checksOf,
  forgetChecks,
  guestWrites,
  replyEventsOf,
  shopEventsOf,
  shopWrites,
  takeCheck,
  type Side,
} from '#tests/support/chat_emails'
import { setSetting } from '#tests/support/checkout'
import {
  commitWhileWaiting,
  deadlocks,
  describe,
  purgeOwnerShop,
  settled,
  waitForLockWaiter,
  type Outcome,
} from '#tests/support/concurrency'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import { useJobBoss } from '#tests/support/jobs'
import { captureLogs } from '#tests/support/logs'
import {
  insertConversation,
  insertGuestConversation,
  insertVisitor,
  type Row,
} from '#tests/support/schema_rows'
import { createOwnerShop, type OwnerShop } from '#tests/support/shops'

/*
 * T-NOT-006, the races of the check of a reply email (`messaging.message_waiting`; docs/04a §14.4
 * "Locks", §14.9; docs/06 §13.8 "Reply emails"; 07 §4.6 "What proves a guest's address"; chat part
 * C4), committed for real on separate connections (docs/10 §3.3). The check takes the
 * conversation's row first and then at most one lock more: the shop's `shop_chat_emails` row for
 * the shop's side, the address's advisory lock `chat:unproved:<address>` for an unproved customer.
 * Each race holds what the calls need itself (the address's lock, the shop's row, or the
 * conversation's row), starts the calls, and releases it once they wait on it, so the interleaving
 * is the test's and not the timing's. A call that never waits (a lock that was left out) makes the
 * wait time out, and the test fails.
 *
 * - the shop writes while the check holds the conversation: the message waits for the row, the
 *   check ends in its email, and the message is written after the claim, so that a new check
 *   exists after the commit and the message is announced later;
 * - two checks of two chats of one shop at once: one event, and the other check finds that the
 *   shop's email has been claimed; also when they meet on the shop's row while it is being made;
 * - two checks of two chats under one unproved address that has had two emails: one email more
 *   and not two, for two guest chats and for a guest's chat against the chat of an account whose
 *   email is not verified;
 * - a check against a move into an account sends to whichever side holds the chat.
 *
 * The second group, T-NOT-008 (docs/06 §13.8 "Stopping the emails"; 04a §14.4 "Locks", §14.9), holds
 * the press on a stop link, `setChatEmails`, against the claim of an email in the same way: a press
 * takes one row and no more, and what each then holds is the stop and the claim, neither
 * overwritten by the other.
 *
 * - two presses on a shop whose first email is being claimed, its row made and not committed, both
 *   wait for it and end in one row, stopped, with the claim kept; the same for a row that exists
 *   while its claim is held, where the email that was claimed is then found stopped;
 * - a press that waits for the conversation's row while the real check holds it, which waits for
 *   the address: the email is claimed and kept, and the stop is set after it, so the email that
 *   went out is found stopped and the next message is the first to lead to another;
 * - a check that waits for a stop that is being written ends as `stopped` and claims nothing.
 *
 * Each test builds its own shop and deletes what it committed, jobs included, which have no worker.
 */

type Round = { shop: OwnerShop; chatIds: string[]; visitorIds: string[]; userIds: string[] }

const freshEmail = () => `sita-${randomUUID()}@example.com`

// A new active shop, committed.
async function newRound(): Promise<Round> {
  return { shop: await createOwnerShop(), chatIds: [], visitorIds: [], userIds: [] }
}

/*
 * Deletes what a round committed, as the migrator: its conversations (their messages go with
 * them, `ON DELETE CASCADE`) and the shop's `shop_chat_emails` row, which the shop is RESTRICTed
 * by, the browsers and the accounts, then the shop (`purgeOwnerShop`); and the jobs.
 */
async function removeRound(round: Round) {
  await forgetChecks(round.chatIds, [round.shop.shopId])
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    await trx.from('conversations').where('shop_id', round.shop.shopId).delete()
    await trx.from('shop_chat_emails').where('shop_id', round.shop.shopId).delete()
    if (round.visitorIds.length > 0) {
      await trx.from('chat_visitors').whereIn('id', round.visitorIds).delete()
    }
    if (round.userIds.length > 0) {
      await trx.from('sessions').whereIn('user_id', round.userIds).delete()
      await trx.from('users').whereIn('id', round.userIds).delete()
    }
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
  await purgeOwnerShop(round.shop)
}

// A guest's chat in which the customer asked and the shop answered, the answer 11 minutes old and unread.
async function answeredGuest(round: Round, values: Row = {}) {
  const visitorId = await insertVisitor()
  round.visitorIds.push(visitorId)
  const chat = await insertGuestConversation(round.shop.shopId, {
    started_visitor_id: visitorId,
    guest_email: freshEmail(),
    ...values,
  })
  round.chatIds.push(chat.id)
  await guestWrites(visitorId, chat.id)
  await shopWrites(round.shop.shopId, round.shop.ownerId, chat.id)
  await ageChat(chat.id, 11)
  return chat.id
}

// The same for the chat of an account that the test made.
async function answeredAccount(round: Round, userId: string) {
  const chat = await insertConversation(round.shop.shopId, { customer_user_id: userId })
  round.chatIds.push(chat.id)
  await accountWrites(userId, chat.id)
  await shopWrites(round.shop.shopId, round.shop.ownerId, chat.id)
  await ageChat(chat.id, 11)
  return chat.id
}

// A guest's chat in which only the customer asked, 11 minutes ago: the shop's side has something unread.
async function askedGuest(round: Round) {
  const visitorId = await insertVisitor()
  round.visitorIds.push(visitorId)
  const chat = await insertGuestConversation(round.shop.shopId, {
    started_visitor_id: visitorId,
    guest_email: freshEmail(),
  })
  round.chatIds.push(chat.id)
  await guestWrites(visitorId, chat.id)
  await ageChat(chat.id, 11)
  return chat.id
}

async function newAccount(round: Round, state?: 'pending_verification' | 'suspended') {
  const user = state ? await UserFactory.apply(state).create() : await UserFactory.create()
  round.userIds.push(user.id)
  return user
}

const rowOf = (chatId: string) => db.from('conversations').where('id', chatId).firstOrFail()

// The check as a worker runs it: the waiting job becomes `active`, and then the handler.
const run = (chatId: string, side: Side) =>
  takeCheck(chatId, side).then(() =>
    settled<WaitingOutcome>(checkMessageWaiting(chatId, side, null))
  )

// What a settled call answered; a rejection fails the test with its class and code, never its text.
function valueOf<T>(assert: Assert, outcome: Outcome<unknown>, label: string): T {
  if ('error' in outcome) assert.fail(`${label}: ${describe(outcome.error)}`)
  return (outcome as { value: T }).value
}

type Start = { start: () => Promise<Outcome<unknown>>; relation: string }

/*
 * Starts each call in turn while another transaction holds what they need (`hold`), waits until
 * the call waits on a lock in a statement that names its `relation`, and releases the holder once
 * all wait. Answers what each call answered, in order. If anything fails first, the holder rolls
 * back and the calls are awaited, so no lock or open call outlives the test.
 */
async function holdWhile(
  hold: (holder: TransactionClientContract) => Promise<unknown>,
  starts: Start[]
): Promise<Outcome<unknown>[]> {
  const holder = await db.transaction()
  const pending: Promise<Outcome<unknown>>[] = []
  try {
    await hold(holder)
    const seen = new Map<string, number>()
    for (const { start, relation } of starts) {
      pending.push(start())
      const waiters = (seen.get(relation) ?? 0) + 1
      seen.set(relation, waiters)
      await waitForLockWaiter(relation, waiters)
    }
    await holder.commit()
  } catch (error) {
    if (!holder.isCompleted) await holder.rollback()
    await Promise.allSettled(pending)
    throw error
  }
  return Promise.all(pending)
}

// The advisory lock of an address, as the check takes it (docs/04a §14.4 "Locks").
const holdAddress = (address: string) => (holder: TransactionClientContract) =>
  holder.rawQuery('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [
    `chat:unproved:${address}`,
  ])

test.group('T-NOT-006 the races of the check of a reply email', (group) => {
  group.setup(async () => {
    await useJobBoss()
    // The check reads the switch, uncached, and the committed value is what it sees. The value
    // that was there comes back at the end.
    const found = await db.from('platform_settings').where('key', 'chat_enabled').first()
    await setSetting('chat_enabled', true)
    return async () => {
      await setSetting('chat_enabled', found ? found.value : false)
    }
  })

  test('T-NOT-006 the shop writes while the check holds the conversation: the message waits for it, a new check exists after the commit, and the message is announced later', async ({
    assert,
  }) => {
    const round = await newRound()
    try {
      const email = freshEmail()
      const chatId = await answeredGuest(round, { guest_email: email })
      await takeCheck(chatId, 'customer')

      // The check holds the conversation and waits for the address; the shop then writes.
      const answers = await holdWhile(holdAddress(email), [
        {
          start: () => settled(checkMessageWaiting(chatId, 'customer', null)),
          relation: 'pg_advisory_xact_lock',
        },
        {
          start: () => settled(shopWrites(round.shop.shopId, round.shop.ownerId, chatId)),
          relation: 'conversations',
        },
      ])
      assert.equal(valueOf<WaitingOutcome>(assert, answers[0], 'the check'), 'emailed')
      const written = valueOf<{ created: boolean; messageId: string }>(
        assert,
        answers[1],
        'the shop’s write'
      )
      assert.isTrue(written.created)

      // The message was written after the claim, so the email did not announce it.
      const after = await db.rawQuery(
        `SELECT m.created_at > c.customer_emailed_at AS after
           FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id
          WHERE m.id = ?`,
        [written.messageId]
      )
      assert.isTrue(after.rows[0].after)
      assert.lengthOf(await replyEventsOf(chatId), 1)

      // The check that was running left the queue's key to the new message's check.
      const checks = await checksOf(chatId)
      const toCustomer = checks.filter((check) => check.side === 'customer')
      assert.deepEqual(toCustomer.map((check) => check.state).sort(), ['active', 'created'])

      // The hour passes, and the message that came after the email is announced.
      await ageChat(chatId, 61)
      const later = await run(chatId, 'customer')
      assert.equal(valueOf<WaitingOutcome>(assert, later, 'the next check'), 'emailed')
      assert.lengthOf(await replyEventsOf(chatId), 2)
      const counted = await rowOf(chatId)
      assert.equal(counted.customer_unproved_emails, 2)
    } finally {
      await removeRound(round)
    }
  })

  test('T-NOT-006 two checks of two chats of one shop at once give one event, and the other finds the email claimed', async ({
    assert,
  }) => {
    const round = await newRound()
    try {
      const first = await askedGuest(round)
      const second = await askedGuest(round)
      await takeCheck(first, 'shop')
      await takeCheck(second, 'shop')
      // The shop's row exists, held by the test: both checks queue on it, after their conversations.
      await db.table('shop_chat_emails').insert({ shop_id: round.shop.shopId })

      const answers = await holdWhile(
        (holder) =>
          holder.rawQuery('SELECT shop_id FROM shop_chat_emails WHERE shop_id = ? FOR UPDATE', [
            round.shop.shopId,
          ]),
        [first, second].map((chatId) => ({
          start: () => settled(checkMessageWaiting(chatId, 'shop', null)),
          relation: 'shop_chat_emails',
        }))
      )
      const outcomes = answers.map((answer, index) =>
        valueOf<WaitingOutcome>(assert, answer, `check ${index + 1}`)
      )
      assert.deepEqual([...outcomes].sort(), ['emailed', 'nothing_waiting'])
      assert.lengthOf(await shopEventsOf(round.shop.shopId), 1)
      const row = await db
        .from('shop_chat_emails')
        .where('shop_id', round.shop.shopId)
        .firstOrFail()
      assert.isNotNull(row.emailed_at)
    } finally {
      await removeRound(round)
    }
  })

  test('T-NOT-006 two checks of two guest chats under one unproved address that has had two emails give one email more, not two', async ({
    assert,
  }) => {
    const round = await newRound()
    try {
      const email = freshEmail()
      const used = await answeredGuest(round, { guest_email: email, customer_unproved_emails: 2 })
      const fresh = await answeredGuest(round, { guest_email: email })
      await takeCheck(used, 'customer')
      await takeCheck(fresh, 'customer')

      const answers = await holdWhile(
        holdAddress(email),
        [used, fresh].map((chatId) => ({
          start: () => settled(checkMessageWaiting(chatId, 'customer', null)),
          relation: 'pg_advisory_xact_lock',
        }))
      )
      const outcomes = answers.map((answer, index) =>
        valueOf<WaitingOutcome>(assert, answer, `check ${index + 1}`)
      )
      assert.deepEqual([...outcomes].sort(), ['address_limit', 'emailed'])
      const events = [...(await replyEventsOf(used)), ...(await replyEventsOf(fresh))]
      assert.lengthOf(events, 1)
      assert.isTrue(events[0].last, 'the third email is the last')
      const total = await db.rawQuery(
        'SELECT sum(customer_unproved_emails)::int AS total FROM conversations WHERE id = ANY(?::uuid[])',
        [[used, fresh]]
      )
      assert.equal(total.rows[0].total, 3, 'the address was claimed three times, not four')
    } finally {
      await removeRound(round)
    }
  })

  test('T-NOT-006 two checks under one unproved address, a guest’s chat and the chat of the account whose email is not verified, give one email more, not two', async ({
    assert,
  }) => {
    const round = await newRound()
    try {
      const user = await newAccount(round, 'pending_verification')
      const guest = await answeredGuest(round, {
        guest_email: user.email,
        customer_unproved_emails: 2,
      })
      const account = await answeredAccount(round, user.id)
      await takeCheck(guest, 'customer')
      await takeCheck(account, 'customer')

      const answers = await holdWhile(
        holdAddress(user.email),
        [guest, account].map((chatId) => ({
          start: () => settled(checkMessageWaiting(chatId, 'customer', null)),
          relation: 'pg_advisory_xact_lock',
        }))
      )
      const outcomes = answers.map((answer, index) =>
        valueOf<WaitingOutcome>(assert, answer, `check ${index + 1}`)
      )
      assert.deepEqual([...outcomes].sort(), ['address_limit', 'emailed'])
      const events = [...(await replyEventsOf(guest)), ...(await replyEventsOf(account))]
      assert.lengthOf(events, 1)
      assert.isTrue(events[0].last)
      const total = await db.rawQuery(
        'SELECT sum(customer_unproved_emails)::int AS total FROM conversations WHERE id = ANY(?::uuid[])',
        [[guest, account]]
      )
      assert.equal(total.rows[0].total, 3)
    } finally {
      await removeRound(round)
    }
  })

  test('T-NOT-006 a check that waits for the row while the chat moves into an account sends to the side that holds it: a verified account is proved, a suspended one has no recipient', async ({
    assert,
  }) => {
    const round = await newRound()
    try {
      // The control: with no move, the guest's chat is unproved, and the email counts.
      const stays = await answeredGuest(round)
      await takeCheck(stays, 'customer')
      const control = await settled(checkMessageWaiting(stays, 'customer', null))
      assert.equal(valueOf<WaitingOutcome>(assert, control, 'the control'), 'emailed')
      const counted = await rowOf(stays)
      assert.equal(counted.customer_unproved_emails, 1)

      // The chat of a guest moves into a verified account while the check waits for it.
      const verified = await newAccount(round)
      const moved = await answeredGuest(round, { guest_email: verified.email })
      await takeCheck(moved, 'customer')
      const gift = (chatId: string, userId: string) => async (trx: TransactionClientContract) => {
        await trx.from('conversations').where('id', chatId).update({
          customer_user_id: userId,
          guest_name: null,
          guest_email: null,
          started_visitor_id: null,
          guest_age_confirmed_at: null,
          guest_notice_version: null,
        })
      }
      const afterMove = await commitWhileWaiting(await db.transaction(), {
        write: gift(moved, verified.id),
        request: () => settled(checkMessageWaiting(moved, 'customer', null)),
        relation: 'conversations',
      })
      assert.equal(valueOf<WaitingOutcome>(assert, afterMove, 'the move'), 'emailed')
      const row = await rowOf(moved)
      assert.equal(row.customer_user_id, verified.id)
      assert.equal(row.customer_unproved_emails, 0, 'a verified account is proved')
      const [event, ...rest] = await replyEventsOf(moved)
      assert.lengthOf(rest, 0)
      assert.isFalse(event.last)

      // Into an account that may not sign in: nobody is written to, and nothing is claimed.
      const suspended = await newAccount(round, 'suspended')
      const lost = await answeredGuest(round)
      await takeCheck(lost, 'customer')
      const toNobody = await commitWhileWaiting(await db.transaction(), {
        write: gift(lost, suspended.id),
        request: () => settled(checkMessageWaiting(lost, 'customer', null)),
        relation: 'conversations',
      })
      assert.equal(
        valueOf<WaitingOutcome>(assert, toNobody, 'the move to a suspended account'),
        'no_recipient'
      )
      const unclaimed = await rowOf(lost)
      assert.isNull(unclaimed.customer_emailed_at)
      assert.equal(unclaimed.customer_unproved_emails, 0)
      assert.lengthOf(await replyEventsOf(lost), 0)
    } finally {
      await removeRound(round)
    }
  })

  test('T-NOT-006 two first checks of one shop meet on its row while it is being made: both wait for it, one email goes, and nothing deadlocks', async ({
    assert,
  }) => {
    const round = await newRound()
    try {
      const first = await askedGuest(round)
      const second = await askedGuest(round)
      await takeCheck(first, 'shop')
      await takeCheck(second, 'shop')
      const none = await db.from('shop_chat_emails').where('shop_id', round.shop.shopId)
      assert.lengthOf(none, 0)

      let answers: Outcome<unknown>[] = []
      const lines = await captureLogs(async () => {
        // The row of the shop is being made by another transaction, which has not committed: both
        // `INSERT ... ON CONFLICT DO NOTHING` of the checks wait for it.
        answers = await holdWhile(
          (holder) =>
            holder.rawQuery('INSERT INTO shop_chat_emails (shop_id) VALUES (?)', [
              round.shop.shopId,
            ]),
          [first, second].map((chatId) => ({
            start: () => settled(checkMessageWaiting(chatId, 'shop', null)),
            relation: 'shop_chat_emails',
          }))
        )
      })
      const outcomes = answers.map((answer, index) =>
        valueOf<WaitingOutcome>(assert, answer, `check ${index + 1}`)
      )
      assert.deepEqual([...outcomes].sort(), ['emailed', 'nothing_waiting'])
      assert.lengthOf(await shopEventsOf(round.shop.shopId), 1)
      const rows = await db.from('shop_chat_emails').where('shop_id', round.shop.shopId)
      assert.lengthOf(rows, 1)
      assert.lengthOf(deadlocks(lines), 0)
      const infos = lines.filter((line) => line.message === 'messaging.message_waiting')
      assert.lengthOf(infos, 2)
      for (const line of infos) {
        assert.deepEqual(Object.keys(line.fields).sort(), [
          'conversation_id',
          'outcome',
          'request_id',
          'side',
        ])
      }
    } finally {
      await removeRound(round)
    }
  })
})

// The stop token of a shop or of a chat, as the emails sign it.
const shopStop = (shopId: string) =>
  signStopLink(hmacKeys.chatLink.release(), { side: 'shop', shopId })
const chatStop = (conversationId: string) =>
  signStopLink(hmacKeys.chatLink.release(), { side: 'customer', conversationId })

// A stored time as the event of a claim carries it: UTC, with microseconds.
const CLAIMED_AT = `to_char(emailed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at`

test.group('T-NOT-008 the races of the stop of a reply email', (group) => {
  group.setup(async () => {
    await useJobBoss()
    // The check reads the switch, uncached, and the committed value is what it sees. The value
    // that was there comes back at the end.
    const found = await db.from('platform_settings').where('key', 'chat_enabled').first()
    await setSetting('chat_enabled', true)
    return async () => {
      await setSetting('chat_enabled', found ? found.value : false)
    }
  })

  test('T-NOT-008 two presses of Stop on a shop whose first email is being claimed both wait for its row, and end in one row, stopped, with the claim kept and no deadlock', async ({
    assert,
  }) => {
    const round = await newRound()
    try {
      const { shopId } = round.shop
      const token = shopStop(shopId)
      assert.lengthOf(await db.from('shop_chat_emails').where('shop_id', shopId), 0)

      // The first claim of the shop: its row is made, with the time of the email, and not committed.
      let claimed = ''
      const answers = await holdWhile(
        async (holder) => {
          const made = await holder.rawQuery(
            `INSERT INTO shop_chat_emails (shop_id, emailed_at) VALUES (?, clock_timestamp())
          RETURNING ${CLAIMED_AT}`,
            [shopId]
          )
          claimed = made.rows[0].at as string
        },
        [token, token].map((stop) => ({
          start: () => settled(setChatEmails({ token: stop, stopped: true })),
          relation: 'shop_chat_emails',
        }))
      )
      for (const [index, answer] of answers.entries()) {
        const value = valueOf<{ stopped: boolean }>(assert, answer, `press ${index + 1}`)
        assert.deepEqual(value, { stopped: true })
      }
      assert.lengthOf(await db.from('shop_chat_emails').where('shop_id', shopId), 1)
      const row = await db.rawQuery(
        `SELECT stopped_at IS NOT NULL AS stopped, emailed_at = ?::timestamptz AS kept
           FROM shop_chat_emails WHERE shop_id = ?`,
        [claimed, shopId]
      )
      assert.isTrue(row.rows[0].stopped, 'the stop was set on the row the claim made')
      assert.isTrue(row.rows[0].kept, 'and the claim was not overwritten')
    } finally {
      await removeRound(round)
    }
  })

  test('T-NOT-008 a press on a shop whose row exists waits while a claim holds it, and then the stop and the claim are both there: the email that was claimed is found stopped, and starting again finds it waiting', async ({
    assert,
  }) => {
    const round = await newRound()
    try {
      const { shopId } = round.shop
      await askedGuest(round)
      await db.table('shop_chat_emails').insert({ shop_id: shopId })

      let claimed = ''
      const answers = await holdWhile(
        async (holder) => {
          const made = await holder.rawQuery(
            `UPDATE shop_chat_emails SET emailed_at = clock_timestamp() WHERE shop_id = ?
          RETURNING ${CLAIMED_AT}`,
            [shopId]
          )
          claimed = made.rows[0].at as string
        },
        [
          {
            start: () => settled(setChatEmails({ token: shopStop(shopId), stopped: true })),
            relation: 'shop_chat_emails',
          },
        ]
      )
      assert.deepEqual(valueOf<{ stopped: boolean }>(assert, answers[0], 'the press'), {
        stopped: true,
      })
      const row = await db.rawQuery(
        `SELECT stopped_at IS NOT NULL AS stopped, emailed_at = ?::timestamptz AS kept
           FROM shop_chat_emails WHERE shop_id = ?`,
        [claimed, shopId]
      )
      assert.isTrue(row.rows[0].stopped)
      assert.isTrue(row.rows[0].kept)
      // What the dispatch and the send of the claimed email read.
      const stopped = await messagesWaitingEmail(shopId, claimed)
      assert.equal(stopped.count, 1)
      assert.isFalse(stopped.waiting, 'the stop reaches the email that was claimed')
      // The control: with the stop lifted, the same claim waits.
      await setChatEmails({ token: shopStop(shopId), stopped: false })
      const restarted = await messagesWaitingEmail(shopId, claimed)
      assert.isTrue(restarted.waiting)
    } finally {
      await removeRound(round)
    }
  })

  test('T-NOT-008 a press that waits for the conversation’s row while the check holds it ends after the claim: the email is claimed and kept, the stop is set, and the claimed email is found stopped', async ({
    assert,
  }) => {
    const round = await newRound()
    try {
      const email = freshEmail()
      const chatId = await answeredGuest(round, { guest_email: email })
      await takeCheck(chatId, 'customer')

      // The check holds the conversation and waits for the address; the press then waits for the conversation.
      const answers = await holdWhile(holdAddress(email), [
        {
          start: () => settled(checkMessageWaiting(chatId, 'customer', null)),
          relation: 'pg_advisory_xact_lock',
        },
        {
          start: () => settled(setChatEmails({ token: chatStop(chatId), stopped: true })),
          relation: 'conversations',
        },
      ])
      assert.equal(valueOf<WaitingOutcome>(assert, answers[0], 'the check'), 'emailed')
      assert.deepEqual(valueOf<{ stopped: boolean }>(assert, answers[1], 'the press'), {
        stopped: true,
      })

      const row = await rowOf(chatId)
      assert.isNotNull(row.customer_emails_stopped_at, 'the stop is set')
      assert.isNotNull(row.customer_emailed_at, 'the claim is kept')
      assert.equal(row.customer_unproved_emails, 1, 'and so is its count')
      const events = await replyEventsOf(chatId)
      assert.lengthOf(events, 1)
      const claimed = await replyWaitingEmail(chatId, events[0].claimed_at)
      assert.isFalse(claimed!.waiting, 'the email that went out is found stopped')

      // The control: with the stop lifted, the same claim waits, so the stop is what said no.
      await setChatEmails({ token: chatStop(chatId), stopped: false })
      const lifted = await replyWaitingEmail(chatId, events[0].claimed_at)
      assert.isTrue(lifted!.waiting)
    } finally {
      await removeRound(round)
    }
  })

  test('T-NOT-008 a check that waits for the conversation’s row while a stop is being written ends as stopped, and claims nothing', async ({
    assert,
  }) => {
    const round = await newRound()
    try {
      const chatId = await answeredGuest(round)
      await takeCheck(chatId, 'customer')

      const answers = await holdWhile(
        (holder) =>
          holder.rawQuery(
            'UPDATE conversations SET customer_emails_stopped_at = now() WHERE id = ?',
            [chatId]
          ),
        [
          {
            start: () => settled(checkMessageWaiting(chatId, 'customer', null)),
            relation: 'conversations',
          },
        ]
      )
      assert.equal(valueOf<WaitingOutcome>(assert, answers[0], 'the check'), 'stopped')
      const row = await rowOf(chatId)
      assert.isNull(row.customer_emailed_at)
      assert.equal(row.customer_unproved_emails, 0)
      assert.lengthOf(await replyEventsOf(chatId), 0)
    } finally {
      await removeRound(round)
    }
  })
})
