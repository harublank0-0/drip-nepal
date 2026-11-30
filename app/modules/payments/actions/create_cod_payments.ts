import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { InvariantViolation } from '#exceptions/programming_errors'

/*
 * The payments of a COD order (docs/05 §4.3 step 9 "What step 9 writes, by
 * payment method", §6.5; 04a §12.1, §12.2; R1-S part 4f): one `payments` row for
 * each shop order, `method = 'cod'`, `status = 'awaiting_collection'`,
 * `amount_minor` the shop order's total (what the courier collects for that
 * parcel), and one `payment_allocations` row for each payment to its shop order
 * for the same amount. Each table is one multi-row `INSERT`; the allocations
 * come after the payments they reference. A step action: it runs in the
 * transaction of `placeOrder`, after the shop orders exist. A shop order's
 * total is above 0 (a line's price is, `placeOrder` refuses a variant with
 * none), which `payments_amount_check` requires.
 */
export async function createCodPayments(
  trx: TransactionClientContract,
  order: { orderId: string; shopOrders: readonly { id: string; totalMinor: number }[] }
): Promise<void> {
  const payments = await trx
    .table('payments')
    .insert(
      order.shopOrders.map((shopOrder) => ({
        order_id: order.orderId,
        shop_order_id: shopOrder.id,
        method: 'cod',
        status: 'awaiting_collection',
        amount_minor: shopOrder.totalMinor,
      }))
    )
    .returning(['id', 'shop_order_id'])
  const paymentOf = new Map<string, string>(
    payments.map((row) => [row.shop_order_id as string, row.id as string])
  )
  await trx.table('payment_allocations').insert(
    order.shopOrders.map((shopOrder) => {
      const paymentId = paymentOf.get(shopOrder.id)
      if (!paymentId) throw new InvariantViolation(`shop order ${shopOrder.id} got no payment`)
      return {
        payment_id: paymentId,
        shop_order_id: shopOrder.id,
        order_id: order.orderId,
        amount_minor: shopOrder.totalMinor,
      }
    })
  )
}
