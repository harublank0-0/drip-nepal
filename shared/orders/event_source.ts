/*
 * Who an event of a shop order's timeline comes from, as the shop is told it (06 §3.6
 * `SellerShopOrder.timeline[].by`; 01 FR-SHOP-017): a step the courier reported is told from one
 * the shop recorded itself. DripNepal stands for its staff and for what the system does alone.
 */
export const ORDER_EVENT_SOURCES = ['customer', 'shop', 'courier', 'dripnepal'] as const
export type OrderEventSource = (typeof ORDER_EVENT_SOURCES)[number]

// By `order_events.actor_type` (04a §11.4).
export const ORDER_EVENT_SOURCE_OF = {
  customer: 'customer',
  shop_member: 'shop',
  provider: 'courier',
  platform_staff: 'dripnepal',
  system: 'dripnepal',
} as const satisfies Record<string, OrderEventSource>

export type OrderEventActorType = keyof typeof ORDER_EVENT_SOURCE_OF
