/*
 * `orders.purchase_channel` (docs/04a §11.1; 01 FR-SHOP-016, proposed): the
 * values of `orders_purchase_channel_check`, in its order. T-ARCH-011 fails if
 * the two differ (docs/04 §2.4). `storefront` is an order placed from a store's
 * own cart, `marketplace` one placed from the marketplace's. It is written when
 * the order is placed and never changes, whatever the store's marketplace switch
 * does later. Null is an order placed before the channel was recorded: it is
 * unknown, and is shown as unknown.
 */
export const PURCHASE_CHANNELS = ['storefront', 'marketplace'] as const
export type PurchaseChannel = (typeof PURCHASE_CHANNELS)[number]
