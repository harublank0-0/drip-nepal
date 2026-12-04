/*
 * The actions on a shop order that the seller's pages offer (docs/08 §2.5
 * `/orders` and `/orders/{shopOrderNumber}` rows, §7.3 tier 1; 02 J-12 steps
 * 4 and 5, AC-J12-03, AC-J12-05, AC-J12-14; 05 §6.1; R1-S part 6b-i), pure so
 * the order page, the list and their test share one rule (T-ORD-017). The
 * page only offers: the server decides, from the order's status and its
 * shipment, whether the action is allowed (409 `INVALID_STATE_TRANSITION`).
 *
 * - Accept and reject whole come with an order that awaits acceptance.
 * - A late rejection stays open after the order was accepted, while its live
 *   shipment is still `pending` or `packed` (05 §6.1 `accepted → rejected`;
 *   AC-J12-14). Once the parcel is booked or shipped, nothing is offered.
 * - Nothing is offered unless the caller may process orders: the permission
 *   `shop.orders.process`, in a shop whose status opens the `orders_process`
 *   gate (`ordersProcessable`, shared/ui/shop_access.ts). The page works that
 *   out and passes it as `mayProcess`.
 */
export const REJECTION_REASONS = [
  'out_of_stock',
  'cannot_fulfil',
  'pricing_error',
  'other',
] as const
export type RejectionReason = (typeof REJECTION_REASONS)[number]

export type ShopOrderAction = 'accept' | 'reject' | 'confirm_phone'

// The live shipment states in which an accepted order can still be rejected. An accepted order
// always has a live shipment (05 §6.3), so "none" is not offered, as the server refuses it.
const LATE_REJECTION_SHIPMENTS: ReadonlySet<string | null> = new Set(['pending', 'packed'])

export function shopOrderActions(
  order: { status: string; shipmentStatus: string | null },
  mayProcess: boolean
): ShopOrderAction[] {
  if (!mayProcess) return []
  if (order.status === 'awaiting_acceptance') return ['accept', 'reject']
  if (order.status === 'accepted' && LATE_REJECTION_SHIPMENTS.has(order.shipmentStatus)) {
    return ['reject']
  }
  return []
}

/*
 * Whether the order page offers "Record phone confirmation" (`recordPhoneConfirmation`,
 * proposed; 05 §6.3, 01 FR-ORD-009, §4.7; R1-S part 6b-ii): a guest order
 * (`phone_confirmation_required`, which `getShopOrder` sends) whose verification is
 * still `pending`, while its shop order awaits acceptance or is accepted, for a caller
 * who may process orders. Until it is recorded the courier booking is refused. An
 * account order, and an order staff marked `review_required` or `failed`, offer nothing:
 * the server refuses them (409). The list does not offer it.
 */
const CONFIRMABLE_SHOP_ORDERS: ReadonlySet<string> = new Set(['awaiting_acceptance', 'accepted'])

export function offersPhoneConfirmation(
  order: { status: string; verificationStatus: string; phoneConfirmationRequired: boolean },
  mayProcess: boolean
): boolean {
  return (
    mayProcess &&
    order.phoneConfirmationRequired &&
    order.verificationStatus === 'pending' &&
    CONFIRMABLE_SHOP_ORDERS.has(order.status)
  )
}

/*
 * The body of `rejectShopOrder` for a whole rejection (06 §13.5): the note is
 * sent trimmed, and only when it holds something, since the server reads a
 * blank note as none.
 */
export function rejectionBody(
  reason: RejectionReason,
  note: string
): { scope: 'all'; reason: RejectionReason; note?: string } {
  const trimmed = note.trim()
  return trimmed === '' ? { scope: 'all', reason } : { scope: 'all', reason, note: trimmed }
}

/*
 * The shipment status the seller's pages show for a shop order. A manual shipment that was
 * never handed over (`pending` or `packed`) keeps its last state when its shop order ends,
 * because the rejection or cancellation does not touch it (docs/05 §6.3); it is no parcel
 * any more, so the pages show none instead of "Not yet packed" or "Packed" on an order
 * that will never ship. A courier booking or a parcel that has left is shown as it is.
 */
export function shownShipmentStatus(
  orderStatus: string,
  shipmentStatus: string | null
): string | null {
  const ended = orderStatus === 'rejected' || orderStatus === 'cancelled'
  const unshipped = shipmentStatus === 'pending' || shipmentStatus === 'packed'
  return ended && unshipped ? null : shipmentStatus
}
