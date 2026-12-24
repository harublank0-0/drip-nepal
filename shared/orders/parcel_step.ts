/*
 * The steps of a parcel that is still the shop's to follow, as the seller's orders list filters by
 * them (`parcel` of `listShopOrders`, docs/06 §6.3) and the workspace counts them (01 FR-SHOP-017).
 * What each means in shipment statuses is the server's (`app/modules/orders/domain/parcel_step.ts`).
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
