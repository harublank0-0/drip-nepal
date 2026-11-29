/*
 * `shop_orders.shipping_fee_source` (docs/04a §11.2): the values of
 * `shop_orders_shipping_fee_source_check`, in its order. T-ARCH-011 fails if
 * the two differ (docs/04 §2.4). `courier_rate` means Nepal Can Move's live
 * rate priced the delivery fee; `zone_rate` means the shop's zone rate did
 * (the A-61 fallback, or a shop without a courier account).
 */
export const SHIPPING_FEE_SOURCES = ['courier_rate', 'zone_rate'] as const
export type ShippingFeeSource = (typeof SHIPPING_FEE_SOURCES)[number]
