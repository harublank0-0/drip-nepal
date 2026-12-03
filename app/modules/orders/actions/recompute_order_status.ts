import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { InvariantViolation } from '#exceptions/programming_errors'
import type { Actor } from '#modules/platform/actor'
import { deriveOrderStatus } from '#modules/orders/domain/derive_order_status'
import type { OrderStatus } from '#modules/orders/domain/order_status'
import type { ShopOrderStatus } from '#modules/orders/domain/shop_order_status'

/*
 * The parent order's status after a shop order changed (docs/05 §3.8, §6.2;
 * T-ORD-009): the statuses of all the order's shop orders go through
 * `deriveOrderStatus`, and when the result differs from the stored one it is
 * written with a compare-and-set on the old value, with an `order.status_changed`
 * event the customer sees (`{from, to}`). Nothing else writes `orders.status`.
 *
 * It runs in the transaction of the shop order's transition, after that action
 * locked the parent `orders` row and changed its own shop order. Every status change
 * of any shop order of the order takes that same parent lock first (05 §4.4 level
 * 3), so the sibling shop orders cannot change while this reads them, and the read
 * sees this transaction's own update. Returns the order's status after the call.
 */
export async function recomputeOrderStatus(
  trx: TransactionClientContract,
  order: { id: string; status: string },
  actor: Actor
): Promise<OrderStatus> {
  const rows: { status: ShopOrderStatus }[] = await trx
    .from('shop_orders')
    .where('order_id', order.id)
    .select('status')
  const derived = deriveOrderStatus(rows.map((row) => row.status))
  if (derived === order.status) return derived

  const changed = await trx
    .from('orders')
    .where({ id: order.id, status: order.status })
    .update({ status: derived, updated_at: trx.raw('now()') })
    .returning('id')
  if (changed.length !== 1) {
    // The parent row is locked, so another writer cannot have moved it.
    throw new InvariantViolation(`orders ${order.id} changed under its own lock`)
  }
  await trx.table('order_events').insert({
    order_id: order.id,
    shop_order_id: null,
    type: 'order.status_changed',
    visibility: 'customer',
    data: JSON.stringify({ from: order.status, to: derived }),
    actor_type: actor.type,
    actor_user_id: actor.userId,
  })
  return derived
}
