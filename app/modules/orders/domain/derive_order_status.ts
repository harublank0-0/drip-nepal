import { InvariantViolation } from '#exceptions/programming_errors'
import type { OrderStatus } from '#modules/orders/domain/order_status'
import type { ShopOrderStatus } from '#modules/orders/domain/shop_order_status'

/*
 * The parent order's status from its shop orders' statuses (docs/05 §3.8, §6.2;
 * T-ORD-001): a pure function, no I/O. It is stored on `orders.status` so lists
 * and filters need not recompute it, and recomputed in the same transaction as
 * any shop order status change, after the parent row is locked
 * (`recomputeOrderStatus`). Rules are evaluated in order; the first match wins:
 *
 * 1. any `awaiting_payment` (gateway only; its shop orders share the payment and
 *    are in this state together) is `awaiting_payment`;
 * 2. every shop order `cancelled` or `rejected` is `cancelled`;
 * 3. every shop order terminal (`completed`, `cancelled`, `rejected`) is
 *    `completed`, which at least one `completed` guarantees after rule 2;
 * 4. every live one `awaiting_acceptance` is `placed`;
 * 5. otherwise `in_progress`.
 */
const isDead = (status: ShopOrderStatus) => status === 'cancelled' || status === 'rejected'
const isTerminal = (status: ShopOrderStatus) => isDead(status) || status === 'completed'

export function deriveOrderStatus(statuses: readonly ShopOrderStatus[]): OrderStatus {
  if (statuses.length === 0) throw new InvariantViolation('an order has no shop orders')
  const live = statuses.filter((status) => !isDead(status))
  if (statuses.some((status) => status === 'awaiting_payment')) return 'awaiting_payment'
  if (live.length === 0) return 'cancelled'
  if (statuses.every(isTerminal)) return 'completed'
  if (live.every((status) => status === 'awaiting_acceptance')) return 'placed'
  return 'in_progress'
}
