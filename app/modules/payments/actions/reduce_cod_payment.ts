import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { InvariantViolation } from '#exceptions/programming_errors'

/*
 * Lowers what a shop order's COD payment collects (docs/05 §3.6, §6.5; 04a §12.1, §12.2):
 * the amount of the units an item-level rejection takes off, from the payment and from its
 * allocation alike, in the transaction of the rejection. It is an amount change, not a state
 * change: a compare-and-set on `status = 'awaiting_collection'` that bumps `version`. The
 * `payments_amount_guard` trigger refuses anything but a lower amount of an uncollected COD
 * payment. Answers the new amount.
 *
 * The caller has locked the parent `orders` row, the shop order and its shipment (05 §4.4
 * levels 3 to 5), and keeps at least one unit, whose price is above 0, so an amount that
 * would not stay above 0 means the order and its payment disagree: it throws, and the
 * caller's transaction rolls back.
 */
export async function reduceCodPayment(
  trx: TransactionClientContract,
  shopOrderId: string,
  byMinor: number
): Promise<number> {
  if (!Number.isSafeInteger(byMinor) || byMinor <= 0) {
    throw new InvariantViolation(`a COD payment cannot go down by ${byMinor}`)
  }
  const reduced: { id: string; amount_minor: string | number }[] = await trx
    .from('payments')
    .where({ shop_order_id: shopOrderId, method: 'cod', status: 'awaiting_collection' })
    .where('amount_minor', '>', byMinor)
    .update({
      amount_minor: trx.raw('amount_minor - ?', [byMinor]),
      version: trx.raw('version + 1'),
      updated_at: trx.raw('now()'),
    })
    .returning(['id', 'amount_minor'])
  if (reduced.length !== 1) {
    throw new InvariantViolation(`the COD payment of shop order ${shopOrderId} cannot go down`)
  }
  const allocated = await trx
    .from('payment_allocations')
    .where({ payment_id: reduced[0].id, shop_order_id: shopOrderId })
    .update({
      amount_minor: trx.raw('amount_minor - ?', [byMinor]),
      updated_at: trx.raw('now()'),
    })
    .returning('payment_id')
  if (allocated.length !== 1) {
    throw new InvariantViolation(`payment ${reduced[0].id} has no allocation to its shop order`)
  }
  return Number(reduced[0].amount_minor)
}
