import { fulfillmentEventsFrom, type FulfillmentEvent } from '../orders/fulfillment_events.js'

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
 * - Rejecting some items comes with the whole rejection, on the order's page, while more
 *   than one unit is left (`offersItemRejection`): of a single unit only the whole is left.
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

export type ShopOrderAction = 'accept' | 'reject' | 'reject_items' | 'confirm_phone'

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

// A line of an order: its units as placed, and those the shop has rejected so far.
export type RejectableLine = { id: string; quantity: number; rejected_quantity: number }

// The units of a line that can still be rejected. Before shipment none was cancelled or returned.
export const unitsLeft = (line: RejectableLine) => line.quantity - line.rejected_quantity

export function offersItemRejection(
  actions: readonly ShopOrderAction[],
  lines: readonly RejectableLine[]
): boolean {
  return actions.includes('reject') && lines.reduce((sum, line) => sum + unitsLeft(line), 0) > 1
}

/*
 * What the seller typed beside each line, as units to reject: a blank is none. `invalid` names the
 * lines whose number is no whole number from 0 to the units left; `all` says that nothing would
 * be left, which is the whole rejection and has its own button.
 */
export function readRejectedUnits(
  lines: readonly RejectableLine[],
  typed: Readonly<Record<string, string>>
): { items: { order_item_id: string; quantity: number }[]; invalid: string[]; all: boolean } {
  const items: { order_item_id: string; quantity: number }[] = []
  const invalid: string[] = []
  let left = 0
  for (const line of lines) {
    const text = (typed[line.id] ?? '').trim()
    const quantity = text === '' ? 0 : /^\d+$/.test(text) ? Number(text) : Number.NaN
    if (!(quantity <= unitsLeft(line))) invalid.push(line.id)
    else if (quantity > 0) items.push({ order_item_id: line.id, quantity })
    left += unitsLeft(line) - (quantity || 0)
  }
  return { items, invalid, all: invalid.length === 0 && items.length > 0 && left === 0 }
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
 * The courier actions the order page offers (docs/08 §2.5 orders row and §4.3
 * `CourierBookingDialog`; 05 §6.3; 02 J-12 step 9, AC-J12-20, AC-J12-21; R1-S part 6c-ii),
 * pure so the page and its test share one rule (T-UI-035). The page only offers; the server
 * decides (`bookCourierShipment`, `cancelCourierBooking`).
 *
 * - "Book Nepal Can Move" for an accepted shop order whose live shipment is `pending` or
 *   `packed`, in a shop whose mode books on a courier account (`vendor`, `platform`) with
 *   booking switched on, while the order's verification allows dispatch: not
 *   `review_required` or `failed`, and not a guest order still `pending`, which is
 *   confirmed by phone first (the server's `assertDispatchAllowed`).
 * - "Cancel booking" for a booking that failed (it closes, and a new parcel can be booked)
 *   or one that is `booked` and not asked to be cancelled yet (the courier picks it up
 *   otherwise). Not while the outcome is not known (`booking_requested`,
 *   `needs_reconciliation`), and not once the parcel has left.
 * - Nothing for a caller who may not process orders, or without the courier settings.
 */
export type CourierAction =
  | 'book_courier'
  | 'cancel_booking'
  | 'courier_cancelled'
  | 'courier_declined'

export type CourierSettingsView = { fulfillment_mode: string; is_enabled: boolean }

const BOOKABLE_SHIPMENTS: ReadonlySet<string | null> = new Set(['pending', 'packed'])
const VERIFICATION_HOLDS: ReadonlySet<string> = new Set(['review_required', 'failed'])

export function courierActions(
  order: {
    status: string
    shipmentStatus: string | null
    cancelRequested: boolean
    // The shop records the courier's answer: the parcel is on its own account.
    cancellationRecordable: boolean
    verificationStatus: string
    phoneConfirmationRequired: boolean
  },
  settings: CourierSettingsView | null,
  mayProcess: boolean
): CourierAction[] {
  if (!mayProcess || settings === null) return []
  if (order.shipmentStatus === 'booking_failed') return ['cancel_booking']
  if (order.shipmentStatus === 'booked') {
    if (!order.cancelRequested) return ['cancel_booking']
    return order.cancellationRecordable ? ['courier_cancelled', 'courier_declined'] : []
  }
  const dispatchHeld =
    VERIFICATION_HOLDS.has(order.verificationStatus) ||
    (order.phoneConfirmationRequired && order.verificationStatus === 'pending')
  const books = settings.fulfillment_mode === 'vendor' || settings.fulfillment_mode === 'platform'
  if (
    order.status === 'accepted' &&
    BOOKABLE_SHIPMENTS.has(order.shipmentStatus) &&
    books &&
    settings.is_enabled &&
    !dispatchHeld
  ) {
    return ['book_courier']
  }
  return []
}

/*
 * The shop's own shipment steps the order page offers (docs/08 §2.5 orders row; 05 §6.3
 * manual path; 02 J-12 steps 7 and 8, J-13; R1-S part 6d-i), pure so the page and its test
 * share one rule (T-UI-053). The steps are `fulfillmentEventsFrom`
 * (shared/orders/fulfillment_events.ts), the rule the server's 409 uses, so the page offers
 * what the server allows:
 *
 * - "Mark packed" and "Mark shipped" while the parcel is `pending` (only "Mark shipped"
 *   once packed); "Mark shipped" is held back while the dispatch rule holds the order, as
 *   for the courier booking (`courierActions`), so a guest order is confirmed by phone
 *   first.
 * - Once shipped: "Mark delivered", "Delivery failed" and "Correct tracking"; after a
 *   failed attempt: "Try delivery again" while fewer than three attempts were made, and
 *   "Send back to shop".
 * - While it is on its way back: "Confirm it came back" (R1-S part 6d-ii), which asks how
 *   many units of each line can be sold again (05 §5.8), on either path.
 * - While the COD payment is `collected`, "Delivery failed", "Send back to shop" and
 *   "Confirm it came back" are hidden, because the server refuses them (05 §6.3).
 * - A parcel booked with a courier (`courierPath`) offers only "Confirm it came back": the
 *   courier reports the rest of its way. The shop order must be `accepted`.
 * - Nothing for a caller who may not process orders.
 */
// The reasons of a failed delivery attempt (`shipment_events_reason_check`, 04a §11.6), in the
// order the dialog lists them; the unit test holds them equal to the server's list.
export const DELIVERY_FAILURE_REASONS = [
  'customer_unreachable',
  'refused',
  'address_problem',
  'other',
] as const
export type DeliveryFailureReason = (typeof DELIVERY_FAILURE_REASONS)[number]

export type FulfillmentAction =
  | 'pack'
  | 'ship'
  | 'correct_tracking'
  | 'deliver'
  | 'fail_delivery'
  | 'reattempt'
  | 'send_back'
  | 'confirm_returned'

const ACTION_OF: Partial<Record<FulfillmentEvent, FulfillmentAction>> = {
  packed: 'pack',
  delivered: 'deliver',
  delivery_failed: 'fail_delivery',
  reattempt: 'reattempt',
  returning: 'send_back',
  returned_to_origin: 'confirm_returned',
}

export function fulfillmentActions(
  order: {
    status: string
    shipmentStatus: string | null
    courierPath: boolean
    attemptCount: number
    paymentStatus: string
    verificationStatus: string
    phoneConfirmationRequired: boolean
  },
  mayProcess: boolean
): FulfillmentAction[] {
  if (!mayProcess || order.status !== 'accepted' || order.shipmentStatus === null) return []
  const dispatchHeld =
    VERIFICATION_HOLDS.has(order.verificationStatus) ||
    (order.phoneConfirmationRequired && order.verificationStatus === 'pending')
  const events = fulfillmentEventsFrom({
    status: order.shipmentStatus,
    courierPath: order.courierPath,
    codCollected: order.paymentStatus === 'collected',
    attemptCount: order.attemptCount,
  })
  const actions: FulfillmentAction[] = []
  for (const event of events) {
    if (event === 'shipped') {
      if (order.shipmentStatus === 'shipped') actions.push('correct_tracking')
      else if (!dispatchHeld) actions.push('ship')
    } else {
      const action = ACTION_OF[event]
      if (action) actions.push(action)
    }
  }
  return actions
}

/*
 * The cash outcomes the order page offers for a COD shop order (`recordCodCollection`;
 * docs/08 §2.5 orders row; 05 §6.5; 02 J-13; R1-S part 6d-ii), pure so the page and its
 * test share one rule (T-UI-053). While the shop order is `accepted` and its COD payment
 * awaits collection: `collected` once the parcel has shipped (`shipped`,
 * `out_for_delivery`, `delivered`), `not_collected` once it is on its way back or after a
 * delivery (`returning`, `delivered`); never while a delivery failed, since another attempt
 * may still deliver. Nothing for a caller who may not process orders. The page only
 * offers: the server decides.
 */
export type CodOutcome = 'collected' | 'not_collected'

const COLLECTABLE: ReadonlySet<string | null> = new Set([
  'shipped',
  'out_for_delivery',
  'delivered',
])
const UNCOLLECTABLE: ReadonlySet<string | null> = new Set(['returning', 'delivered'])

export function codOutcomes(
  order: {
    status: string
    shipmentStatus: string | null
    paymentMethod: string
    paymentStatus: string
  },
  mayProcess: boolean
): CodOutcome[] {
  if (
    !mayProcess ||
    order.status !== 'accepted' ||
    order.paymentMethod !== 'cod' ||
    order.paymentStatus !== 'awaiting_collection'
  ) {
    return []
  }
  const outcomes: CodOutcome[] = []
  if (COLLECTABLE.has(order.shipmentStatus)) outcomes.push('collected')
  if (UNCOLLECTABLE.has(order.shipmentStatus)) outcomes.push('not_collected')
  return outcomes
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

// The body of `rejectShopOrder` for some items (06 §13.5), with the note as above.
export function itemsRejectionBody(
  items: { order_item_id: string; quantity: number }[],
  reason: RejectionReason,
  note: string
) {
  return { ...rejectionBody(reason, note), scope: 'items' as const, items }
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

/*
 * The one main action of the order page (docs/08 §2.5 orders row; 01 FR-SHOP-017; T-UI-105): what
 * brings the order forward, of all that the page offers now. Null when nothing does: the parcel is
 * on its way with the courier, or what is offered goes back (a rejection, a cancelled booking) or
 * only corrects.
 *
 * A guest order is confirmed by phone right after it is accepted, because nothing ships before it.
 * A parcel the shop sends itself is packed, then shipped. Cash is the main thing once the parcel
 * was delivered; recorded earlier, it is one of the others.
 */
const FORWARD = [
  'accept',
  'confirm_phone',
  'book_courier',
  'pack',
  'ship',
  'deliver',
  'reattempt',
  'send_back',
  'confirm_returned',
] as const

export type MainOrderAction = (typeof FORWARD)[number] | 'record_cash'

export function mainOrderAction(
  offered: readonly (ShopOrderAction | CourierAction | FulfillmentAction)[],
  cash: { outcomes: readonly CodOutcome[]; delivered: boolean }
): MainOrderAction | null {
  const step = FORWARD.find((action) => offered.includes(action))
  if (step) return step
  return cash.delivered && cash.outcomes.length > 0 ? 'record_cash' : null
}
