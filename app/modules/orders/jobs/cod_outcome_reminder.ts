import logger from '@adonisjs/core/services/logger'
import { codOutcomeOf } from '#modules/orders/queries'
import { sendJob } from '#modules/platform/jobs'
import { jobTx } from '#modules/platform/tx'

/*
 * `orders.cod_outcome_reminder` (docs/03 §9, docs/05 §8.9 and §9.4; 01 AC-FR-PAY-001-3;
 * 02 AC-J13-11, AC-J13-14; R1-S part 6e-ii), sent 24 hours after a step that left a COD
 * shop order's outcome open (`remindCodOutcome`). It reads the rows first: when the shop
 * has recorded the missing step since, or the shop order has ended, nothing is sent
 * (`stale`). Otherwise it sends `notifications.dispatch` for the shop's reminder email,
 * naming the step still missing, in one job transaction, so a retry or a redrive after
 * the email was queued finds the delivery rows already there (their `dedupe_key`, 04a
 * §14.3) and sends nothing twice. The email checks the step again when it is sent (05
 * §8.14), so a step recorded after this read stops it then.
 *
 * The admin "COD outcome missing" queue of 05 §8.9, after 3 days, is a list read when the
 * admin opens it, not a job; it comes with the admin pages.
 */
export async function sendCodOutcomeReminder(
  shopOrderId: string,
  requestId: string | null
): Promise<'queued' | 'stale' | 'missing'> {
  const outcome = await jobTx(async (trx) => {
    const state = await codOutcomeOf(shopOrderId, { client: trx })
    if (!state) return 'missing' as const
    if (state.missing === null) return 'stale' as const
    await sendJob(trx, 'notifications.dispatch', {
      event: 'shop_order.cod_outcome_reminder',
      shop_order_id: shopOrderId,
      missing: state.missing,
      request_id: requestId,
      causation_id: null,
    })
    return 'queued' as const
  })
  // IDs only (docs/09 §7.3).
  logger.info(
    { shop_order_id: shopOrderId, outcome, request_id: requestId },
    'orders.cod_outcome_reminder'
  )
  return outcome
}
