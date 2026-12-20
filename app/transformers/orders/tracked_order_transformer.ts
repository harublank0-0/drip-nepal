import { cancellationJson } from '#transformers/orders/cancellation_json'
import type { TrackedOrder, TrackedShipment } from '#modules/orders/queries'
import {
  confirmationShopOrderJson,
  orderHeadJson,
} from '#transformers/checkout/order_confirmation_transformer'
import { shipmentStageOf } from '#shared/ui/order_tracking'

/*
 * The tracking page's `order` prop (docs/08 §2.2 `storefront/track_order`; 02
 * J-07 steps 1 and 2, AC-J07-06; 01 §4.7; R1-S part 5a): what the order-complete
 * page shows (`orderHeadJson`, `confirmationShopOrderJson`, so the same
 * `cancelled`, `cod_amount` and `confirm_by` rules), plus for each shop order its
 * `status` and its live shipment, and the order's customer-visible timeline. Every
 * member is listed, so no other column follows into the page: no shop ID, no
 * commission, no address (the district's name is the only part of it), no email
 * address, no phone, and from `order_events` neither `data` nor the actor.
 * Prices are integer paisa (ADR-0007); times are RFC 3339 UTC, which the page
 * prints in Kathmandu time.
 *
 * - `status`: the shop order's own status (05 §6.1); the page words it.
 * - `can_cancel`: whether the page offers to cancel the package (`customerCancelAnswer`).
 * - `shipment`: null until the shop order has a live shipment. `stage` is what the
 *   customer is told, not `shipments.status`: every state before the parcel leaves
 *   the shop, a courier booking that is asked for, failed or waiting for staff
 *   among them, is `preparing` (`shipmentStageOf`), so an internal courier state
 *   never shows. `tracking_url` is kept only when it starts with `https://`, so a
 *   link a vendor planted cannot be a `javascript:` or `http:` one (04a §11.5
 *   makes the same promise with a CHECK; this is the second lock).
 * - `events`: the `customer` rows of `order_events`, oldest first: `type`, `at` and
 *   the number of the shop order it concerns (null for an order-level event).
 * - `shop_slug` (chat part C3): the shop's slug now, which the package's Chat button asks about. The
 *   order-complete page shares the rest of the package (`confirmationShopOrderJson`) and does not
 *   have it: it carries no Chat button. Whether the shop takes chats is the page's own prop,
 *   `shops_active` (`trackedShopsActiveJson`); no status is a member of the order.
 */
const httpsOnly = (url: string | null) => (url !== null && url.startsWith('https://') ? url : null)

function shipmentJson(shipment: TrackedShipment | null) {
  if (!shipment) return null
  return {
    stage: shipmentStageOf(shipment.status),
    courier_name: shipment.courierName,
    tracking_number: shipment.trackingNumber,
    tracking_url: httpsOnly(shipment.trackingUrl),
    shipped_at: shipment.shippedAt?.toISOString() ?? null,
    delivered_at: shipment.deliveredAt?.toISOString() ?? null,
  }
}

export function trackedOrderJson(order: TrackedOrder, now: Date = new Date()) {
  return {
    ...orderHeadJson(order),
    shop_orders: order.shopOrders.map((shopOrder) => ({
      ...confirmationShopOrderJson(order.paymentMethod, shopOrder, now),
      shop_slug: shopOrder.shopSlug,
      status: shopOrder.status,
      shipment: shipmentJson(shopOrder.shipment),
      ...cancellationJson(shopOrder),
    })),
    events: order.events.map((event) => ({
      type: event.type,
      at: event.at.toISOString(),
      shop_order_number: event.shopOrderNumber,
    })),
  }
}

/*
 * The `shops_active` prop of `/track/{orderNumber}` (docs/08 §2.2, "Chat on these pages",
 * `chatEntryVisible`, `T-UI-072`; chat part C3): for each package's shop, by the shop's slug,
 * whether it takes chats (it is `active`). A boolean and never the status: a customer may not learn
 * whether a shop is suspended, closed or not yet open (docs/07 §4.4, docs/06 §13.8), so this is
 * where the status is turned into the one fact the page may have, as the account order page's
 * `shopsActiveJson` does. An order has one package for each shop, so the slug names a package's shop.
 */
export function trackedShopsActiveJson(order: TrackedOrder): Record<string, boolean> {
  return Object.fromEntries(
    order.shopOrders.map((shopOrder) => [shopOrder.shopSlug, shopOrder.shopStatus === 'active'])
  )
}
