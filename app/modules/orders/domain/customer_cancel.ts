import type { ShopOrderStatus } from '#modules/orders/domain/shop_order_status'

/*
 * Whether a customer can cancel a package (docs/05 §6.1 and §6.3; 01
 * FR-ORD-002, until dispatch since 2026-12-14; T-ORD-112): `now`; by asking the
 * courier once it is booked (`ask_courier`), and then not again (`requested`);
 * not while the booking is being sent (`booking_in_progress`); not once the
 * parcel has left (`dispatched`); and nothing to cancel otherwise (`closed`).
 */
export type CancelAnswer =
  | 'now'
  | 'ask_courier'
  | 'requested'
  | 'booking_in_progress'
  | 'dispatched'
  | 'closed'

// The live shipment statuses before a courier is asked, and a booking the courier refused.
const NOT_HANDED_OVER: ReadonlySet<string> = new Set(['pending', 'packed', 'booking_failed'])
const BOOKING: ReadonlySet<string> = new Set(['booking_requested', 'needs_reconciliation'])

export function customerCancelAnswer(
  status: ShopOrderStatus,
  shipment: string | null,
  // `shipments.cancel_requested_by`: the shop's own request leaves the customer's open.
  requestedBy: string | null = null
): CancelAnswer {
  if (status === 'awaiting_acceptance') return 'now'
  if (status !== 'accepted') return 'closed'
  if (shipment === null || shipment === 'cancelled' || NOT_HANDED_OVER.has(shipment)) return 'now'
  if (BOOKING.has(shipment)) return 'booking_in_progress'
  if (shipment !== 'booked') return 'dispatched'
  return requestedBy === 'shop_order' ? 'requested' : 'ask_courier'
}
