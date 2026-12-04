import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { InvariantViolation } from '#exceptions/programming_errors'

/*
 * The COD outcome of a shop order (docs/05 §6.5; 04a §12.1, §12.2; R1-S part 6d-ii),
 * called by `orders` inside the transaction of the shop's record (docs/03 §4.4: a
 * downward call with the caller's `trx`): `recordCodCollection`, and the return to
 * origin, which moves a payment still awaiting collection to `not_collected`. The caller
 * has locked the parent order, the shop order and its shipment (05 §4.4 levels 3 to 5)
 * and the payment row (level 6), and checked the transition; each step here is a
 * compare-and-set on the status the caller read, bumping `version`, so a payment that
 * moved meanwhile throws and rolls the request back.
 *
 * - `markCodCollected`: `awaiting_collection → collected`, `captured_minor =
 *   amount_minor` and `captured_at` (`payments_captured_state_check`), and the shop
 *   order's allocation captured in full (04a §12.2: the captured sums agree). Partial
 *   collection is not allowed [Assumption OD-07], so the caller has checked the amount.
 * - `markCodNotCollected`: `awaiting_collection → not_collected`. Answers false when the
 *   payment was already `not_collected` (the shop recorded it during `returning`), which
 *   the return to origin leaves unchanged (05 §6.3).
 */
export async function markCodCollected(
  trx: TransactionClientContract,
  payment: { id: string; shopOrderId: string }
) {
  const moved: { amount_minor: string | number }[] = await trx
    .from('payments')
    .where({ id: payment.id, method: 'cod', status: 'awaiting_collection' })
    .update({
      status: 'collected',
      captured_minor: trx.raw('amount_minor'),
      captured_at: trx.raw('now()'),
      version: trx.raw('version + 1'),
      updated_at: trx.raw('now()'),
    })
    .returning('amount_minor')
  if (moved.length !== 1) {
    throw new InvariantViolation(`payment ${payment.id} is not awaiting collection under its lock`)
  }
  const allocated = await trx
    .from('payment_allocations')
    .where({ payment_id: payment.id, shop_order_id: payment.shopOrderId })
    .update({ captured_minor: trx.raw('amount_minor'), updated_at: trx.raw('now()') })
    .returning('payment_id')
  if (allocated.length !== 1) {
    throw new InvariantViolation(`payment ${payment.id} has no allocation to its shop order`)
  }
}

export async function markCodNotCollected(
  trx: TransactionClientContract,
  payment: { id: string; status: string }
): Promise<boolean> {
  if (payment.status === 'not_collected') return false
  const moved = await trx
    .from('payments')
    .where({ id: payment.id, method: 'cod', status: 'awaiting_collection' })
    .update({
      status: 'not_collected',
      version: trx.raw('version + 1'),
      updated_at: trx.raw('now()'),
    })
    .returning('id')
  if (moved.length !== 1) {
    throw new InvariantViolation(`payment ${payment.id} is not awaiting collection under its lock`)
  }
  return true
}
