import type { PlacedOrder } from '#modules/checkout/domain/placement'
import { storefrontPaths } from '#shared/ui/storefront_paths'
import { money } from '#transformers/catalog/storefront_transformer'

/*
 * The order as `placeOrder` answers it, 201 (docs/06 §13.4, §14.4; openapi
 * `PlacedOrder`, `PlacedShopOrder`; R1-S part 4f). Every member is listed, so no
 * other column follows into a response: no shop ID, no commission, no address.
 * For COD the amount due for each parcel is its shop order's total
 * (`cod_amount_due`, 05 §4.1) and there is no gateway payment, so `payment_id` is
 * `null` (06 §3.3: always present), and the client goes on to the confirmation
 * page (`next_action`), inside the store when the order is from a store's own cart (`inStore`, store
 * part S3b), whose one shop order names it. The body is stored with the idempotency key and a replay
 * returns it as it is, so it holds nothing that changes after the commit.
 * Prices are integer paisa (ADR-0007).
 */
export function placedOrderJson(placed: PlacedOrder, inStore: boolean) {
  const paths = storefrontPaths(inStore ? placed.shopOrders[0].shopSlug : null)
  return {
    number: placed.number,
    status: placed.status,
    payment_method: placed.paymentMethod,
    placed_at: placed.placedAt.toISOString(),
    grand_total: money(placed.grandTotalMinor, 'NPR'),
    shop_orders: placed.shopOrders.map((shopOrder) => ({
      number: shopOrder.number,
      shop: { slug: shopOrder.shopSlug, name: shopOrder.shopName },
      status: shopOrder.status,
      total: money(shopOrder.totalMinor, 'NPR'),
      cod_amount_due: money(shopOrder.totalMinor, 'NPR'),
    })),
    payment_id: null,
    next_action: { type: 'show_confirmation', url: paths.complete(placed.number) },
  }
}
