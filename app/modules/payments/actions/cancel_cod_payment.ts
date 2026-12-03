import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { InvariantViolation } from '#exceptions/programming_errors'

/*
 * `awaiting_collection → cancelled` of a shop order's COD payment (docs/05 §6.5;
 * 04a §12.1; R1-S part 6b-i): the system step inside "any cancellation or full
 * rejection before shipment", in the same transaction as the shop order's
 * transition. A compare-and-set on `status = 'awaiting_collection'`, which also
 * bumps `version`. The amount and the payment's allocation are not touched: only an
 * item-level rejection lowers them.
 *
 * Before shipment the cash cannot have been collected or refused (05 §6.5 allows
 * `collected` once the shipment is `shipped`, and `not_collected` once it is
 * `returning`), so a payment in any other state means the order and its payment
 * disagree: it throws, and the caller's transaction rolls back. The caller has
 * locked the parent `orders` row and the shop order (05 §4.4 levels 3 and 4).
 */
export async function cancelCodPayment(
  trx: TransactionClientContract,
  shopOrderId: string
): Promise<string> {
  const cancelled = await trx
    .from('payments')
    .where({ shop_order_id: shopOrderId, method: 'cod', status: 'awaiting_collection' })
    .update({ status: 'cancelled', version: trx.raw('version + 1'), updated_at: trx.raw('now()') })
    .returning('id')
  if (cancelled.length !== 1) {
    throw new InvariantViolation(`shop order ${shopOrderId} has no COD payment awaiting collection`)
  }
  return cancelled[0].id as string
}
