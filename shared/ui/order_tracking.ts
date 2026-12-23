/*
 * What the order-tracking page `/track/{orderNumber}` says in plain words
 * (docs/08 §2.2; 02 J-07 steps 1 and 2; 05 §6.1, §6.3; 04a §11.4, §11.5; R1-S
 * part 5a). Pure, so the rules are tested without a browser or a database
 * (T-ORD-013). The words themselves are in resources/lang/en/track.json, under
 * the keys these functions pick.
 *
 * - `TRACKED_ORDER_STATUSES`: every `shop_orders.status` the page labels, which
 *   T-ORD-013 compares with the domain's own list, so a new status cannot ship
 *   without a label (`track.status.<status>`).
 * - `shipmentStageOf`: what the customer is told of a shipment, which is less
 *   than `shipments.status` holds. Every state before the parcel leaves the
 *   shop (a booking asked for, failed or needing staff, `booked`) is one
 *   stage, `preparing`, so an internal courier state is never shown. The
 *   server decides it (`trackedOrderJson`), and the page reads the stage.
 * - `orderProgress`: the four steps of the bar above a package, and how far it
 *   has got (T-UI-068).
 * - `stillArriving`, `cashStillDue`: whether a package still says when it
 *   comes, and still asks for its cash; the order-complete page asks them too.
 * - `eventKeyOf`: the label of a customer-visible `order_events` row, by its
 *   `type` (04a §11.4). A type with no label of its own is `other`, so a row a
 *   later part writes still shows, with a general line.
 */
export const TRACKED_ORDER_STATUSES = [
  'awaiting_payment',
  'awaiting_acceptance',
  'accepted',
  'completed',
  'cancelled',
  'rejected',
] as const
export type TrackedOrderStatus = (typeof TRACKED_ORDER_STATUSES)[number]

export const SHIPMENT_STAGES = [
  'preparing',
  'shipped',
  'out_for_delivery',
  'delivered',
  'delivery_failed',
  'returning',
  'returned_to_origin',
] as const
export type ShipmentStage = (typeof SHIPMENT_STAGES)[number]

const STAGE_OF: Record<string, ShipmentStage> = {
  pending: 'preparing',
  packed: 'preparing',
  booking_requested: 'preparing',
  booked: 'preparing',
  booking_failed: 'preparing',
  needs_reconciliation: 'preparing',
  shipped: 'shipped',
  out_for_delivery: 'out_for_delivery',
  delivered: 'delivered',
  delivery_failed: 'delivery_failed',
  returning: 'returning',
  returned_to_origin: 'returned_to_origin',
}

// The stage of a live shipment's status; a status the map does not know counts as `preparing`.
export function shipmentStageOf(status: string): ShipmentStage {
  return Object.hasOwn(STAGE_OF, status) ? STAGE_OF[status] : 'preparing'
}

const HANDED_OVER_OR_BACK: ReadonlySet<ShipmentStage> = new Set([
  'delivered',
  'returning',
  'returned_to_origin',
])

// Whether the parcel may still arrive: it was neither handed over nor turned back.
export function stillArriving(stage: ShipmentStage | null): boolean {
  return stage === null || !HANDED_OVER_OR_BACK.has(stage)
}

/*
 * Whether the customer's pages still say "Pay … in cash when this package arrives": while the COD
 * payment waits for collection (`payments.status`, 05 §6.5) and the parcel may still arrive. The
 * payment alone does not say so: it waits until the shop records the cash, which may be days after
 * the customer paid the courier.
 */
export function cashStillDue(paymentStatus: string | null, stage: ShipmentStage | null): boolean {
  return paymentStatus === 'awaiting_collection' && stillArriving(stage)
}

export const EVENT_KEYS = {
  'order.placed': 'order_placed',
  'shop_order.accepted': 'shop_order_accepted',
  'shop_order.items_rejected': 'shop_order_items_rejected',
  'shop_order.rejected': 'shop_order_rejected',
  'shop_order.cancelled': 'shop_order_cancelled',
  'shipment.packed': 'shipment_packed',
  // `booked` and `out_for_delivery` are a courier's parcel only (04a §11.4).
  'shipment.booked': 'shipment_booked',
  'shipment.shipped': 'shipment_shipped',
  'shipment.out_for_delivery': 'shipment_out_for_delivery',
  'shipment.tracking_updated': 'shipment_tracking_updated',
  'shipment.delivered': 'shipment_delivered',
  'shipment.delivery_failed': 'shipment_delivery_failed',
  'shipment.reattempt': 'shipment_reattempt',
  'shipment.returning': 'shipment_returning',
  'shipment.returned_to_origin': 'shipment_returned_to_origin',
  'payment.cod_collected': 'payment_cod_collected',
  'shop_order.completed': 'shop_order_completed',
  'shop_order.cancellation_requested': 'shop_order_cancellation_requested',
  'shop_order.cancellation_declined': 'shop_order_cancellation_declined',
} as const
export type EventKey = (typeof EVENT_KEYS)[keyof typeof EVENT_KEYS] | 'other'

// The catalog key (`track.event.<key>`) for an event type; `other` for a type without a label.
export function eventKeyOf(type: string): EventKey {
  return Object.hasOwn(EVENT_KEYS, type) ? EVENT_KEYS[type as keyof typeof EVENT_KEYS] : 'other'
}

export const PROGRESS_STEPS = ['placed', 'confirmed', 'shipped', 'delivered'] as const
export type ProgressStep = (typeof PROGRESS_STEPS)[number]
export type Progress = { step: ProgressStep; reached: boolean; current: boolean }[]

/*
 * How far a package has got: placed; confirmed once the shop accepts it;
 * shipped once the parcel has left, also when the delivery failed or it is
 * coming back; delivered. Null for a cancelled or rejected one, which will not
 * arrive: the page says so in words instead.
 */
export function orderProgress(
  status: TrackedOrderStatus,
  stage: ShipmentStage | null
): Progress | null {
  if (status === 'cancelled' || status === 'rejected') return null
  let last = status === 'accepted' ? 1 : 0
  if (stage !== null && stage !== 'preparing') last = 2
  if (stage === 'delivered' || status === 'completed') last = 3
  return PROGRESS_STEPS.map((step, index) => ({
    step,
    reached: index <= last,
    current: index === last,
  }))
}
