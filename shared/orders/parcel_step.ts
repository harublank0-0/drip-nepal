/*
 * What a seller has to do with a parcel, from its status (docs/05 §6.3): the `parcel` filter of
 * `listShopOrders` (docs/06 §6.3), the work list of the seller's workspace and the next step of an
 * order in it (01 FR-SHOP-017).
 */
export const PARCEL_STEPS = [
  'to_pack',
  'ready_for_pickup',
  'booking_problem',
  'on_the_way',
  'delivery_failed',
  'returning',
] as const
export type ParcelStep = (typeof PARCEL_STEPS)[number]

/*
 * - A booking that waits for the courier's answer is ready like a booked one: nothing is left to
 *   do but hand the parcel over.
 * - A booking that failed, or whose outcome nobody knows, waits for the shop.
 * - A parcel that arrived, came back or was never sent (a cancelled one, replaced by the next) has
 *   no step left.
 *
 * `app/modules/orders/domain/parcel_step.ts` holds it to every status there is.
 */
export const PARCEL_STEP_OF = {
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
} as const satisfies Record<string, ParcelStep | null>

/*
 * Where a parcel stands in the shop's delivery queue (06 §6.3 `step` of `listShopParcels`): a step
 * that is left to do, or one of the two ends of its way.
 */
export const DELIVERY_STEPS = [...PARCEL_STEPS, 'delivered', 'returned'] as const
export type DeliveryStep = (typeof DELIVERY_STEPS)[number]

export const FINISHED_STEPS = ['delivered', 'returned'] as const satisfies readonly DeliveryStep[]

export const isFinishedStep = (step: DeliveryStep | null) =>
  step === 'delivered' || step === 'returned'
