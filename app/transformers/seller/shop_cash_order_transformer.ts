import type { ShopCashOrder } from '#modules/orders/queries'
import { money } from '#transformers/catalog/storefront_transformer'
import { httpsOnly } from '#transformers/seller/shop_order_seller_transformer'

/*
 * One row of the seller's Cash page (08 §2.5 `/finance`; 01 AC-FR-SHOP-017-17, proposed): an order's
 * cash on delivery, where it stands and since when. Each member is listed, so no other column follows
 * into a page. There is nothing of the customer (07 §5.2 rule 3), and no commission, which a
 * seller's answer never holds (06 §3.6).
 */
export function shopCashOrderJson(order: ShopCashOrder) {
  return {
    number: order.number,
    order_number: order.orderNumber,
    placed_at: order.placedAt.toISOString(),
    state: order.state,
    amount: money(order.amountMinor, 'NPR'),
    courier_name: order.courierName,
    tracking_number: order.trackingNumber,
    tracking_url: httpsOnly(order.trackingUrl),
    collected_at: order.collectedAt?.toISOString() ?? null,
  }
}
