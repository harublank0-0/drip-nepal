import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { hmacKeys } from '#config/crypto'
import { InvariantViolation } from '#exceptions/programming_errors'
import { orderText, parcelText } from '#modules/orders/queries'
import { raiseAlert } from '#modules/platform/alerts'
import { keyedHash } from '#modules/platform/crypto/keyed_hash'
import type { JobEnvelope, JobPayloads } from '#modules/platform/jobs'
import { SmsNotSent, SmsSender, type SmsSent } from '#modules/platform/ports/sms_sender'
import { orderSmsEnabled, orderSmsPerDay } from '#modules/platform/settings'
import { jobTx } from '#modules/platform/tx'
import {
  ORDER_PLACED_TEXT_TEMPLATE,
  ORDER_TEXTS_PER_NUMBER,
  parcelTextStillTrue,
  SHIPPED_TEXT_TEMPLATE,
  shipmentTextOf,
  TEXTS_PER_NUMBER,
  tooOldToText,
  type ParcelTextTemplate,
} from '#modules/notifications/domain/order_text_rules'
import {
  deliveryFailedText,
  orderPlacedText,
  parcelShippedText,
} from '#modules/notifications/internal/order_sms_text'

/*
 * `notifications.send_sms` (docs/03 §9; docs/04a §14.3; docs/05 §8.14): sends
 * the text of one `notification_deliveries` row. A text is never sent twice,
 * rather none, which is where it differs from an email.
 *
 * 1. One `jobTx` claims the row. It first takes the advisory lock of all text
 *    claims, so the limits are exact with several workers. A `queued` row is
 *    checked and becomes `sending` before the provider hears of it. A row found
 *    in `sending` was handed over by a run that never said how it ended: it is
 *    `failed` as `in_doubt` and not sent. A row `sent` or `failed` is done.
 * 2. Outside any transaction, the words are made from what the claim read of
 *    the order or the parcel, and handed to the `SmsSender` port.
 * 3. One `jobTx` records the result, only while the row is `sending`:
 *    `sent`; `refused` and `in_doubt` (and any other error) are `failed`;
 *    `retryable` alone goes back to `queued`, and the error is rethrown so
 *    pg-boss retries. If this step fails, the retry ends the row as `in_doubt`.
 *    A failure of our own in step 2, before the port is called, sent nothing:
 *    it goes back to `queued` too, as `not_prepared`.
 *
 * The checks of step 1, each ending the row as `failed` with no send:
 * `sms_off`, `order_missing`, `recipient_unreachable` (no phone),
 * `address_changed`, `superseded`, `too_late`, `number_limit` and
 * `daily_limit` (which also raises an alert).
 *
 * The order's text is superseded when nothing of the order is coming, and is
 * late 2 hours after placement. A parcel's text (a job with a
 * `shipment_event_id`) is superseded when its shop order is cancelled or
 * rejected, or its shipment has moved past what the words say
 * (`parcelTextStillTrue`), and is late 2 hours after the step was recorded.
 * The row's `template` says which words; one that does not fit the event is
 * a bug (`InvariantViolation`). A number takes fewer order texts in 24 hours
 * than it takes parcel texts.
 *
 * `last_error` ends in `in_doubt` exactly when the text may have gone out,
 * which the limits count. Log lines and reasons hold IDs and codes only, never
 * the number or the words (docs/09 §7.2).
 */

// The time the provider has to answer, well within the queue's `expireInSeconds` [Assumption].
const SEND_TIMEOUT_MS = 20_000
const LAST_ERROR_MAX = 1000
const REASON_MAX = 200
const IN_DOUBT = 'in_doubt'
// The advisory lock that all claims of a text take.
const CLAIM_LOCK = 'notifications.sms_claim'

type Payload = JobPayloads['notifications.send_sms'] & JobEnvelope

export type SmsOutcome =
  | { kind: 'sent'; providerMessageId: string | null }
  | { kind: 'not_queued' }
  | { kind: 'missing' }
  | { kind: 'failed'; reason: string }

type Row = {
  id: string
  status: string
  channel: string
  template: string
  to_address_hash: Buffer | null
}

type TextTemplate = typeof ORDER_PLACED_TEXT_TEMPLATE | ParcelTextTemplate

// What the checks and the send need of the order's text or a parcel's.
type Subject = {
  template: TextTemplate
  phoneE164: string | null
  stillTrue: boolean
  // When the news became ours: the order's placement, or the step's recording.
  since: Date
  perNumber: number
  words: () => string
}

type Ready = { phoneE164: string; template: TextTemplate; words: () => string }

type Claim =
  | { kind: 'done' }
  | { kind: 'missing' }
  | { kind: 'failed'; reason: string }
  | ({ kind: 'claimed' } & Ready)

function notSent(deliveryId: string, reason: string, requestId: string | null) {
  logger.warn(
    {
      event: 'notifications.text_not_sent',
      queue: 'notifications.send_sms',
      delivery_id: deliveryId,
      reason,
      request_id: requestId,
    },
    'text not sent'
  )
}

/*
 * `failed` from `from`, with its reason after any earlier one, which is cut to
 * stay within 1,000 characters. Whether a row matched.
 */
async function fail(
  trx: TransactionClientContract,
  id: string,
  from: 'queued' | 'sending',
  reason: string
) {
  const result = await trx.rawQuery(
    `UPDATE notification_deliveries
        SET status = 'failed',
            last_error = CASE
              WHEN last_error IS NULL OR last_error = '' THEN ?::text
              ELSE left(last_error, ?::int) || '; ' || ?::text
            END
      WHERE id = ? AND status = ?
      RETURNING id`,
    [reason, LAST_ERROR_MAX - 2 - reason.length, reason, id, from]
  )
  return result.rows.length > 0
}

/*
 * The texts of the last 24 hours that went out or may have: the other rows
 * `sending` or `sent`, or `failed` in doubt. A refused text cost nothing.
 */
async function textsInTheLastDay(trx: TransactionClientContract, id: string, hash: Buffer) {
  const result = await trx.rawQuery(
    `SELECT count(*)::int AS total,
            (count(*) FILTER (WHERE to_address_hash = ?))::int AS to_number
       FROM notification_deliveries
      WHERE channel = 'sms' AND id <> ? AND created_at > now() - interval '24 hours'
        AND (status IN ('sending', 'sent')
             OR (status = 'failed' AND right(last_error, 8) = 'in_doubt'))`,
    [hash, id]
  )
  return result.rows[0] as { total: number; to_number: number }
}

async function orderSubject(
  trx: TransactionClientContract,
  orderId: string
): Promise<Subject | null> {
  const order = await orderText(orderId, { client: trx })
  if (!order) return null
  return {
    template: ORDER_PLACED_TEXT_TEMPLATE,
    phoneE164: order.phoneE164,
    stillTrue: order.live,
    since: order.placedAt,
    perNumber: ORDER_TEXTS_PER_NUMBER,
    words: () => orderPlacedText(order),
  }
}

async function parcelSubject(
  trx: TransactionClientContract,
  shipmentEventId: string
): Promise<Subject | null> {
  const parcel = await parcelText(shipmentEventId, { client: trx })
  if (!parcel) return null
  const template = shipmentTextOf(parcel.event, parcel.trackingCorrected)
  // A step with no text has no row: whatever the row says does not fit it.
  if (template === null) {
    throw new InvariantViolation(`shipment_events ${shipmentEventId} has no text`)
  }
  return {
    template,
    phoneE164: parcel.phoneE164,
    stillTrue: parcel.live && parcelTextStillTrue(template, parcel.shipmentStatus),
    since: parcel.recordedAt,
    perNumber: TEXTS_PER_NUMBER,
    words: () =>
      template === SHIPPED_TEXT_TEMPLATE ? parcelShippedText(parcel) : deliveryFailedText(parcel),
  }
}

// The words and the number when the text may go, or why it may not. The order of the checks is fixed.
async function checked(
  trx: TransactionClientContract,
  row: Row,
  payload: Payload
): Promise<Ready | { reason: string }> {
  if (!(await orderSmsEnabled(trx))) return { reason: 'sms_off' }
  const subject =
    'shipment_event_id' in payload
      ? await parcelSubject(trx, payload.shipment_event_id)
      : await orderSubject(trx, payload.order_id)
  if (!subject) return { reason: 'order_missing' }
  if (row.template !== subject.template) {
    throw new InvariantViolation(`notification_deliveries ${row.id} names another event's template`)
  }
  const { phoneE164, template, words } = subject
  if (phoneE164 === null) return { reason: 'recipient_unreachable' }
  const hash = keyedHash(hmacKeys.notifyAddress.release(), phoneE164)
  if (!row.to_address_hash || !hash.equals(row.to_address_hash)) {
    return { reason: 'address_changed' }
  }
  if (!subject.stillTrue) return { reason: 'superseded' }
  if (tooOldToText(subject.since)) return { reason: 'too_late' }

  const texts = await textsInTheLastDay(trx, row.id, hash)
  if (texts.to_number >= subject.perNumber) return { reason: 'number_limit' }
  const perDay = await orderSmsPerDay(trx)
  if (texts.total >= perDay) {
    raiseAlert('notifications.sms_daily_limit', { delivery_id: row.id, limit: perDay }, trx)
    return { reason: 'daily_limit' }
  }
  return { phoneE164, template, words }
}

function claim(payload: Payload): Promise<Claim> {
  return jobTx(async (trx) => {
    await trx.rawQuery('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [CLAIM_LOCK])
    const row: Row | null = await trx
      .from('notification_deliveries')
      .where('id', payload.delivery_id)
      .select('id', 'status', 'channel', 'template', 'to_address_hash')
      .forUpdate()
      .first()
    if (!row) return { kind: 'missing' }
    if (row.channel !== 'sms') {
      throw new InvariantViolation(`notification_deliveries ${row.id} is not a text`)
    }
    if (row.status === 'sent' || row.status === 'failed') return { kind: 'done' }
    if (row.status === 'sending') {
      await fail(trx, row.id, 'sending', IN_DOUBT)
      return { kind: 'failed', reason: IN_DOUBT }
    }

    const found = await checked(trx, row, payload)
    if ('reason' in found) {
      await fail(trx, row.id, 'queued', found.reason)
      return { kind: 'failed', reason: found.reason }
    }
    await trx.rawQuery(
      `UPDATE notification_deliveries SET status = 'sending', attempts = attempts + 1
        WHERE id = ? AND status = 'queued'`,
      [row.id]
    )
    return { kind: 'claimed', ...found }
  })
}

// A result that no `sending` row takes: said once, and nothing is sent again.
function notRecorded(deliveryId: string, outcome: string, requestId: string | null) {
  logger.warn(
    {
      event: 'notifications.text_not_recorded',
      queue: 'notifications.send_sms',
      delivery_id: deliveryId,
      outcome,
      request_id: requestId,
    },
    'the text row was no longer sending'
  )
}

function markSent(id: string, providerMessageId: string | null) {
  return jobTx(async (trx) => {
    const rows = (await trx
      .from('notification_deliveries')
      .where('id', id)
      .where('status', 'sending')
      .update({
        status: 'sent',
        sent_at: trx.raw('now()'),
        provider_message_id: providerMessageId,
      })
      .returning('id')) as unknown[]
    return rows.length > 0
  })
}

// Back to `queued` for the retry: only for a text that surely did not go out.
function requeue(id: string, reason: string) {
  return jobTx(async (trx) => {
    const result = await trx.rawQuery(
      `UPDATE notification_deliveries SET status = 'queued', last_error = ?
        WHERE id = ? AND status = 'sending'
        RETURNING id`,
      [reason, id]
    )
    return result.rows.length > 0
  })
}

// The row waits for the job's next try: the error goes on to pg-boss, unless the row has moved on.
async function tryAgain(
  id: string,
  reason: string,
  error: unknown,
  requestId: string | null
): Promise<SmsOutcome> {
  if (await requeue(id, reason)) throw error
  notRecorded(id, 'retryable', requestId)
  return { kind: 'not_queued' }
}

// The final reason of a send that threw, when it is not one to try again.
function finalReason(error: unknown) {
  if (error instanceof SmsNotSent && error.kind === 'refused') {
    return error.reason.slice(0, REASON_MAX)
  }
  const reason =
    error instanceof SmsNotSent ? error.reason : error instanceof Error ? error.name : 'error'
  return reason === IN_DOUBT ? IN_DOUBT : `${reason.slice(0, REASON_MAX)}; ${IN_DOUBT}`
}

export async function sendSms(payload: Payload): Promise<SmsOutcome> {
  const claimed = await claim(payload)
  const id = payload.delivery_id
  if (claimed.kind === 'done') return { kind: 'not_queued' }
  if (claimed.kind === 'missing') {
    notSent(id, 'delivery_missing', payload.request_id)
    return { kind: 'missing' }
  }
  if (claimed.kind === 'failed') {
    notSent(id, claimed.reason, payload.request_id)
    return claimed
  }

  let sender: SmsSender
  let text: string
  try {
    sender = await app.container.make(SmsSender)
    text = claimed.words()
  } catch (error) {
    return tryAgain(id, 'not_prepared', error, payload.request_id)
  }

  let sent: SmsSent
  try {
    sent = await sender.send(
      { toE164: claimed.phoneE164, text, template: claimed.template },
      { requestId: payload.request_id, timeoutMs: SEND_TIMEOUT_MS }
    )
  } catch (error) {
    if (error instanceof SmsNotSent && error.kind === 'retryable') {
      return tryAgain(id, error.reason.slice(0, REASON_MAX), error, payload.request_id)
    }
    const reason = finalReason(error)
    if (!(await jobTx((trx) => fail(trx, id, 'sending', reason)))) {
      notRecorded(id, 'failed', payload.request_id)
    }
    notSent(id, reason, payload.request_id)
    return { kind: 'failed', reason }
  }
  if (!(await markSent(id, sent.providerMessageId))) {
    notRecorded(id, 'sent', payload.request_id)
  }
  return { kind: 'sent', providerMessageId: sent.providerMessageId }
}
