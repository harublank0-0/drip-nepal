import { SHIPMENT_STATUSES, type ShipmentStatus } from '#modules/orders/domain/shipment_status'
import { PARCEL_STEPS, type ParcelStep } from '#shared/orders/parcel_step'

/*
 * What a seller has to do with a parcel, from its status (docs/05 §6.3): the `parcel` filter of
 * `listShopOrders` (06 §6.3) and the work list of the seller's workspace (01 FR-SHOP-017). Every
 * status is decided here, so a new one does not compile until it is.
 *
 * - A booking that waits for the courier's answer is ready like a booked one: nothing is left to
 *   do but hand the parcel over.
 * - A booking that failed, or whose outcome nobody knows, waits for the shop.
 * - A parcel that arrived, came back or was never sent (a cancelled one, replaced by the next) has
 *   no step left.
 */
const STEP_OF: Record<ShipmentStatus, ParcelStep | null> = {
  pending: 'to_pack',
  packed: 'ready_for_pickup',
  booking_requested: 'ready_for_pickup',
  booked: 'ready_for_pickup',
  booking_failed: 'booking_problem',
  needs_reconciliation: 'booking_problem',
  shipped: 'on_the_way',
  out_for_delivery: 'on_the_way',
  delivery_failed: 'delivery_failed',
  returning: 'returning',
  delivered: null,
  returned_to_origin: null,
  cancelled: null,
}

export const shipmentStatusesAt = (step: ParcelStep): ShipmentStatus[] =>
  SHIPMENT_STATUSES.filter((status) => STEP_OF[status] === step)

export { PARCEL_STEPS, type ParcelStep }
