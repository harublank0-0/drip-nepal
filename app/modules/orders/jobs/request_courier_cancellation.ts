import { raiseAlert } from '#modules/platform/alerts'
import { jobTx } from '#modules/platform/tx'
import {
  claimBookingAttempt,
  finishBookingAttempt,
  hasAskedToCancel,
  isClaimTaken,
} from '#modules/logistics/actions/booking_attempts'
import { askCourierToCancel } from '#modules/logistics/actions/courier_calls'
import { markAccountInvalid } from '#modules/logistics/actions/courier_accounts'
import type { JobPayloads } from '#modules/platform/jobs'

/*
 * `orders.request_courier_cancellation` (docs/05 §6.3, "Without
 * `cancellation`"): for a `booked` shipment with an open cancellation request,
 * asks the courier's staff to cancel the parcel (NCM: the comment "cancel").
 * It changes no shipment: DripNepal's staff record the outcome. Like a
 * booking, it claims a `cancel` attempt before the call and records how the
 * call ended. A failure that a retry may cure is retried (the adapter reads
 * the thread before writing, so a retry writes once); the last try, or a
 * refusal that cannot pass, raises `courier.cancellation_comment_failed`, and
 * staff write the comment themselves.
 */

export class RetryableCancellationRequest extends Error {
  constructor(code: string) {
    super(`the courier could not be asked to cancel (${code}); retrying`)
    this.name = 'RetryableCancellationRequest'
  }
}

// Refusals another try cannot cure.
const PERMANENT = new Set([
  'auth_failed',
  'not_configured',
  'credentials_unavailable',
  'not_found',
  'invalid_request',
])

type JobInfo = { retryCount: number; retryLimit: number; requestId: string | null }

export async function requestCourierCancellationJob(
  payload: JobPayloads['orders.request_courier_cancellation'],
  job: JobInfo
) {
  let claim
  try {
    claim = await jobTx(async (trx) => {
      // Lock order: the shipment, then its attempts (as the booking job takes them).
      const shipment = await trx
        .from('shipments')
        .where({ id: payload.shipment_id, shop_id: payload.shop_id })
        .forUpdate()
        .first()
      if (
        shipment?.status !== 'booked' ||
        !shipment.cancel_requested_at ||
        !shipment.external_shipment_id
      ) {
        return 'not_waiting' as const
      }
      const since = new Date(shipment.cancel_requested_at)
      if (await hasAskedToCancel(trx, shipment.id, since)) return 'already_asked' as const
      const attempt = await claimBookingAttempt(trx, {
        shipmentId: shipment.id,
        shopId: shipment.shop_id,
        accountId: shipment.logistics_account_id,
        kind: 'cancel',
        requestId: job.requestId,
      })
      return {
        attemptId: attempt.id,
        accountId: shipment.logistics_account_id as string,
        externalShipmentId: shipment.external_shipment_id as string,
        since,
      }
    })
  } catch (error) {
    // Another claim is open: a worker still calling, or one that died and awaits the sweeper.
    if (!isClaimTaken(error)) throw error
    if (job.retryCount < job.retryLimit) throw new RetryableCancellationRequest('claimed')
    raiseAlert('courier.cancellation_comment_failed', {
      shipment_id: payload.shipment_id,
      code: 'claimed',
    })
    return 'failed'
  }
  if (typeof claim === 'string') return claim

  const outcome = await askCourierToCancel(claim.accountId, claim.externalShipmentId, claim.since)
  const error = outcome.outcome === 'succeeded' ? null : outcome.error
  const retry = error !== null && !PERMANENT.has(error.code) && job.retryCount < job.retryLimit
  await jobTx(async (trx) => {
    await finishBookingAttempt(trx, claim.attemptId, {
      outcome: outcome.outcome,
      httpStatus: error?.httpStatus ?? null,
      errorCode: error?.code ?? null,
      errorFields: error?.fields ?? [],
      externalShipmentId: null,
    })
    // Only a 401 says the token is bad; a 403 here may be about this one parcel.
    if (error?.httpStatus === 401) await markAccountInvalid(trx, claim.accountId)
    if (error && !retry) {
      raiseAlert(
        'courier.cancellation_comment_failed',
        { shipment_id: payload.shipment_id, code: error.code },
        trx
      )
    }
  })
  if (retry) throw new RetryableCancellationRequest(error.code)
  return error ? 'failed' : 'asked'
}
