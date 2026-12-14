import type { ShopOrderStatus } from '#modules/orders/domain/shop_order_status'

/*
 * Whether a customer can cancel a package (docs/05 §6.1; 01 FR-ORD-002, until
 * dispatch since 2026-12-14; T-ORD-112): `now`; not while the courier booking
 * is being sent (`booking_in_progress`) or once it is booked (`booked`, the
 * courier has to be asked); not once the parcel has left (`dispatched`); and
 * nothing to cancel otherwise (`closed`).
 */
export type CancelAnswer = 'now' | 'booking_in_progress' | 'booked' | 'dispatched' | 'closed'

// The live shipment statuses before a courier is asked, and a booking the courier refused.
const NOT_HANDED_OVER: ReadonlySet<string> = new Set(['pending', 'packed', 'booking_failed'])
const BOOKING: ReadonlySet<string> = new Set(['booking_requested', 'needs_reconciliation'])

export function customerCancelAnswer(
  status: ShopOrderStatus,
  shipment: string | null
): CancelAnswer {
  if (status === 'awaiting_acceptance') return 'now'
  if (status !== 'accepted') return 'closed'
  if (shipment === null || shipment === 'cancelled' || NOT_HANDED_OVER.has(shipment)) return 'now'
  if (BOOKING.has(shipment)) return 'booking_in_progress'
  return shipment === 'booked' ? 'booked' : 'dispatched'
}
