import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import {
  COD_OUTCOME_REMINDER_DELAY_SECONDS,
  missingCodStep,
  type CodOutcomeFacts,
} from '#modules/orders/domain/cod_outcome'
import { sendJob } from '#modules/platform/jobs'

/*
 * Sends `orders.cod_outcome_reminder` for a shop order whose COD outcome the step just
 * recorded leaves open (`missingCodStep`; docs/05 §6.3 `delivered`, §6.5 `collected`,
 * §8.9; R1-S part 6e-ii), to run 24 hours later. `facts` are the rows as the calling
 * transaction leaves them. The callers are the transactions of those steps: the shop's
 * `delivered` (`recordFulfillmentEvent`), a courier's `delivered`
 * (`orders.process_courier_event`) and the shop's `collected` (`recordCodCollection`).
 * Each holds the parent order's lock, as 05 §4.4 asks of a keyed send.
 *
 * The queue is `stately` and the key is the shop order's ID (docs/03 §9), so while a
 * reminder for the shop order waits, another send is refused and `sendJob` returns null.
 * That is expected: the waiting job reads the rows again when it runs. Returns whether a
 * job was queued.
 */
export async function remindCodOutcome(
  trx: TransactionClientContract,
  shopOrderId: string,
  facts: CodOutcomeFacts,
  requestId: string | null
): Promise<boolean> {
  if (missingCodStep(facts) === null) return false
  const jobId = await sendJob(
    trx,
    'orders.cod_outcome_reminder',
    { shop_order_id: shopOrderId, request_id: requestId, causation_id: null },
    { singletonKey: shopOrderId, startAfter: COD_OUTCOME_REMINDER_DELAY_SECONDS }
  )
  return jobId !== null
}
