import { randomUUID } from 'node:crypto'
import logger from '@adonisjs/core/services/logger'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { InvariantViolation } from '#exceptions/programming_errors'
import {
  UNPROVED_EMAILS_MAX,
  WAITING_DELAY_SECONDS,
  WAITING_GAP_SECONDS,
  waitingCheckKey,
} from '#modules/messaging/domain/waiting_email'
import { chatRecipient, countUnprovedEmails } from '#modules/messaging/internal/chat_emails'
import { sendJob, type JobPayloads } from '#modules/platform/jobs'
import { readChatEnabled } from '#modules/platform/settings'
import { jobTx } from '#modules/platform/tx'
import { shopIsActive } from '#modules/shops/queries'

/*
 * `messaging.message_waiting` (docs/03 §9, docs/06 §13.8 "Reply emails", docs/04a §14.4 "Locks",
 * §14.9; docs/07 §4.6 "What proves a guest's address"; chat part C4), sent in the transaction of
 * each new text message to run 10 minutes later for the other side, the side to tell. It decides
 * whether an email goes, in one job transaction, and in this order:
 *
 * 1. The conversation's row, `FOR UPDATE`, else `missing`. The lock is what makes a message that
 *    is written while the check runs safe: the writer waits for it, so the check sees all of a
 *    message or none of it, and the message's own send of a check comes after the commit.
 *    Then the blocks, read with that lock: a chat that either side has blocked is `blocked`, for
 *    both sides (chat part C6), and nothing else is read, locked or claimed.
 * 2. The chat switch, read uncached (`chat_off`), and the shop, `active` (`shop_not_active`: a
 *    suspended shop cannot answer, and nobody is sent to it).
 * 3. For the shop's side, its `shop_chat_emails` row, made when it is missing and locked, always
 *    after the conversation's, so two checks of two chats of one shop claim one email.
 * 4. The side's stop (`stopped`).
 * 5. Whether an email is due, by one statement that counts the other side's messages, never their
 *    text, newer than the later of the side's read time and its `emailed_at`: none is
 *    `nothing_waiting`; one that is not due yet sends the check again for the moment it is, with
 *    the same key (`postponed`). A null answer of the send means that a younger check waits, which
 *    looks again. So a message older than the last claim leads to no further email.
 * 6. For the customer, whom to write to (`chatRecipient`): nobody is `no_recipient`. While the
 *    address is not proved, the advisory lock of the address and the sum of its emails, and three
 *    are `address_limit`. The lock is the last one taken here.
 * 7. The claim: `emailed_at` is the database's clock, and an unproved customer's count goes up by
 *    one. Then the event goes to `notifications.dispatch`, in the same transaction, so a second
 *    run finds the email claimed. A claim that ends in no email still uses the hour and one of
 *    the three. The time travels as text with its microseconds and is compared as a time, never
 *    through a JavaScript `Date`.
 *
 * It reads no message's text, and nothing but IDs and times goes into a job or a log line. One
 * `info` line after the commit holds the conversation's ID, the side, the outcome and the
 * request's ID.
 */
export type WaitingOutcome =
  | 'emailed'
  | 'postponed'
  | 'nothing_waiting'
  | 'stopped'
  | 'chat_off'
  | 'shop_not_active'
  | 'no_recipient'
  | 'address_limit'
  | 'missing'
  | 'blocked'

type Side = 'customer' | 'shop'

// The text of a stored time as the event carries it: UTC, with microseconds (RFC 3339).
const claimedAt = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS claimed_at`

/*
 * Seconds until an email is due, null when nothing waits. `GREATEST` ignores a null, so without
 * the `CASE` a chat with nothing unread would look due. Both read the other side's `message`
 * rows only, never cards, and never a column of their text.
 */
const CUSTOMER_DUE = `SELECT CASE WHEN w.oldest IS NULL THEN NULL ELSE ceil(extract(epoch FROM
         GREATEST(w.oldest + make_interval(secs => ?), c.customer_emailed_at + make_interval(secs => ?))
         - clock_timestamp()))::int END AS due_in
  FROM conversations c
  LEFT JOIN LATERAL (
    SELECT min(m.created_at) AS oldest FROM conversation_messages m
     WHERE m.conversation_id = c.id AND m.kind = 'message' AND m.author_side = 'shop'
       AND m.created_at > COALESCE(GREATEST(c.customer_read_at, c.customer_emailed_at), '-infinity')) w ON true
 WHERE c.id = ?`

const SHOP_DUE = `SELECT CASE WHEN w.oldest IS NULL THEN NULL ELSE ceil(extract(epoch FROM
         GREATEST(w.oldest + make_interval(secs => ?), s.emailed_at + make_interval(secs => ?))
         - clock_timestamp()))::int END AS due_in
  FROM conversations c
  JOIN shop_chat_emails s ON s.shop_id = c.shop_id
  LEFT JOIN LATERAL (
    SELECT min(m.created_at) AS oldest FROM conversation_messages m
     WHERE m.conversation_id = c.id AND m.kind = 'message' AND m.author_side = 'customer'
       AND m.created_at > COALESCE(GREATEST(c.shop_read_at, s.emailed_at), '-infinity')) w ON true
 WHERE c.id = ?`

const CLAIM_CUSTOMER = `UPDATE conversations
     SET customer_emailed_at = clock_timestamp(),
         customer_unproved_emails = customer_unproved_emails + ?::int
   WHERE id = ?
RETURNING ${claimedAt('customer_emailed_at')}`

const CLAIM_SHOP = `UPDATE shop_chat_emails SET emailed_at = clock_timestamp()
   WHERE shop_id = ?
RETURNING ${claimedAt('emailed_at')}`

export async function checkMessageWaiting(
  conversationId: string,
  side: Side,
  requestId: string | null
): Promise<WaitingOutcome> {
  const outcome = await jobTx((trx) => decide(trx, conversationId, side, requestId))
  // IDs only (docs/09 §7.3).
  logger.info(
    { conversation_id: conversationId, side, outcome, request_id: requestId },
    'messaging.message_waiting'
  )
  return outcome
}

async function decide(
  trx: TransactionClientContract,
  conversationId: string,
  side: Side,
  requestId: string | null
): Promise<WaitingOutcome> {
  const locked: {
    shop_id: string
    customer_emails_stopped_at: Date | null
    shop_blocked_at: Date | null
    customer_blocked_at: Date | null
  } | null = await trx
    .from('conversations')
    .where('id', conversationId)
    .forUpdate()
    .select('shop_id', 'customer_emails_stopped_at', 'shop_blocked_at', 'customer_blocked_at')
    .first()
  if (!locked) return 'missing'
  if (locked.shop_blocked_at !== null || locked.customer_blocked_at !== null) return 'blocked'

  if (!(await readChatEnabled(trx))) return 'chat_off'
  if (!(await shopIsActive(locked.shop_id, trx))) return 'shop_not_active'

  // The shop's row, after the conversation's and before anything else is locked.
  let stopped = locked.customer_emails_stopped_at !== null
  if (side === 'shop') {
    await trx.rawQuery('INSERT INTO shop_chat_emails (shop_id) VALUES (?) ON CONFLICT DO NOTHING', [
      locked.shop_id,
    ])
    const shop = await trx.rawQuery(
      'SELECT stopped_at FROM shop_chat_emails WHERE shop_id = ? FOR UPDATE',
      [locked.shop_id]
    )
    stopped = shop.rows[0].stopped_at !== null
  }
  if (stopped) return 'stopped'

  const due = await trx.rawQuery(side === 'customer' ? CUSTOMER_DUE : SHOP_DUE, [
    WAITING_DELAY_SECONDS,
    WAITING_GAP_SECONDS,
    conversationId,
  ])
  const dueIn: number | null | undefined = due.rows[0]?.due_in
  if (dueIn === null || dueIn === undefined) return 'nothing_waiting'
  if (dueIn > 0) {
    // A null answer means that a younger check waits already, and it will look again.
    await sendJob(
      trx,
      'messaging.message_waiting',
      { conversation_id: conversationId, side, request_id: requestId, causation_id: null },
      { singletonKey: waitingCheckKey(conversationId, side), startAfter: dueIn }
    )
    return 'postponed'
  }

  if (side === 'shop') {
    const claim = await trx.rawQuery(CLAIM_SHOP, [locked.shop_id])
    await sendEvent(
      trx,
      {
        event: 'chat.messages_waiting',
        event_id: randomUUID(),
        shop_id: locked.shop_id,
        claimed_at: claim.rows[0].claimed_at as string,
      },
      requestId
    )
    return 'emailed'
  }

  const recipient = await chatRecipient(trx, conversationId)
  if (!recipient) return 'no_recipient'
  let last = false
  if (!recipient.proved) {
    const used = await countUnprovedEmails(trx, recipient.email.toLowerCase())
    if (used >= UNPROVED_EMAILS_MAX) return 'address_limit'
    last = used + 1 >= UNPROVED_EMAILS_MAX
  }
  const claim = await trx.rawQuery(CLAIM_CUSTOMER, [recipient.proved ? 0 : 1, conversationId])
  await sendEvent(
    trx,
    {
      event: 'chat.reply_waiting',
      event_id: randomUUID(),
      conversation_id: conversationId,
      claimed_at: claim.rows[0].claimed_at as string,
      last,
    },
    requestId
  )
  return 'emailed'
}

// The event of a claimed email, which has no cause but the claim (docs/03 §10.8).
async function sendEvent(
  trx: TransactionClientContract,
  event: JobPayloads['notifications.dispatch'],
  requestId: string | null
) {
  const jobId = await sendJob(trx, 'notifications.dispatch', {
    ...event,
    request_id: requestId,
    causation_id: null,
  })
  // A standard queue never refuses a send; a null ID would lose the email that was just claimed.
  if (!jobId) throw new InvariantViolation('notifications.dispatch refused the email of a chat')
}
