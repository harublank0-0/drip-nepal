import type { OrderConfirmation } from '#modules/orders/queries'
import { money } from '#transformers/catalog/storefront_transformer'

/*
 * The order-complete page's `order` prop (docs/08 §2.2 `storefront/checkout_complete`;
 * 02 AC-J05-01; R1-S part 4g-i): what the customer placed, from the order's own
 * snapshots (`orderConfirmation`), so a renamed product or a changed fee never
 * rewrites it. Every member is listed, so no other column follows into the page:
 * no shop ID, no commission, no address (the district's name is the only part of
 * it) and no email address, only `has_email`. Prices are integer paisa
 * (ADR-0007); times are RFC 3339 UTC, which the page prints in Kathmandu time.
 * For COD the amount due for a parcel is its shop order's total
 * (`cod_amount`, 05 §4.1); it is `null` for any other method. `signed_in` tells
 * the page whether an account is reading, which decides what it may link to.
 */
export function orderConfirmationJson(order: OrderConfirmation, signedIn: boolean) {
  return {
    number: order.number,
    placed_at: order.placedAt.toISOString(),
    payment_method: order.paymentMethod,
    grand_total: money(order.grandTotalMinor, 'NPR'),
    district_name: order.districtName,
    has_email: order.hasEmail,
    shop_orders: order.shopOrders.map((shopOrder) => ({
      number: shopOrder.number,
      shop_name: shopOrder.shopName,
      lines: shopOrder.lines.map((line) => ({
        title: line.title,
        variant_label: line.variantLabel,
        quantity: line.quantity,
        line_total: money(line.lineTotalMinor, 'NPR'),
      })),
      shipping_fee: money(shopOrder.shippingFeeMinor, 'NPR'),
      total: money(shopOrder.totalMinor, 'NPR'),
      cod_amount: order.paymentMethod === 'cod' ? money(shopOrder.totalMinor, 'NPR') : null,
      est_min_days: shopOrder.estMinDays,
      est_max_days: shopOrder.estMaxDays,
      acceptance_due_at: shopOrder.acceptanceDueAt?.toISOString() ?? null,
    })),
    signed_in: signedIn,
  }
}
