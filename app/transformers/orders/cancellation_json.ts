import { customerCancelAnswer } from '#modules/orders/domain/customer_cancel'
import type { ShopOrderStatus } from '#modules/orders/domain/shop_order_status'
import type { TrackedShipment } from '#modules/orders/queries'

/*
 * What both customer order pages say about cancelling a package (01
 * FR-ORD-002): `can_cancel`, and `cancellation`, `ask_courier` when cancelling
 * means asking the courier booked for it, `requested` once that has been done,
 * else null.
 */
export function cancellationJson(shopOrder: {
  status: ShopOrderStatus
  shipment: TrackedShipment | null
}) {
  const answer = customerCancelAnswer(
    shopOrder.status,
    shopOrder.shipment?.status ?? null,
    shopOrder.shipment?.cancelRequestedBy ?? null
  )
  return {
    can_cancel: answer === 'now' || answer === 'ask_courier',
    cancellation: answer === 'ask_courier' || answer === 'requested' ? answer : null,
  }
}
