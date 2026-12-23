import { NO_SOCIAL } from '#shared/ui/social_links'
import type {
  OrderConfirmation,
  OrderConfirmationShopOrder,
  OrderHead,
} from '#modules/orders/queries'
import { money } from '#transformers/catalog/storefront_transformer'
import { cashStillDue, shipmentStageOf, stillArriving } from '#shared/ui/order_tracking'

/*
 * The order-complete page's `order` prop (docs/08 §2.2 `storefront/checkout_complete`;
 * 02 AC-J05-01; R1-S part 4g-i): what the customer placed, from the order's own
 * snapshots (`orderConfirmation`), so a renamed product or a changed fee never
 * rewrites it. Every member is listed, so no other column follows into the page:
 * no shop ID, no commission, no address (the district's name is the only part of
 * it) and no email address, only `has_email`. Prices are integer paisa
 * (ADR-0007); times are RFC 3339 UTC, which the page prints in Kathmandu time.
 * For COD the amount due for a parcel is its shop order's total
 * (`cod_amount`, 05 §4.1); it is `null` for any other method and for a shop
 * order the shop rejected or that was cancelled (`cancelled`). `confirm_by` is
 * the shop's deadline only while the shop has not answered and the deadline is
 * still ahead, so a page reopened later never shows a promise that has passed;
 * the server decides it, so the server's markup and the browser's agree. The
 * page can be opened again for as long as the order exists, so it asks for the
 * cash only while it is still to pay (`cashStillDue`) and gives the delivery
 * estimate only while the parcel may still come (`arriving`), as the tracking
 * page does.
 *
 * `orderHeadJson` and `confirmationShopOrderJson` are the parts the tracking page
 * shares (`trackedOrderJson`, R1-S part 5a), so its shop orders follow the same
 * `cancelled` and `confirm_by` rules; it asks for the cash only while it is still
 * to pay.
 */
const ENDED: ReadonlySet<string> = new Set(['cancelled', 'rejected'])

// The order itself, before its shop orders.
export function orderHeadJson(order: OrderHead) {
  return {
    number: order.number,
    placed_at: order.placedAt.toISOString(),
    payment_method: order.paymentMethod,
    grand_total: money(order.grandTotalMinor, 'NPR'),
    district_name: order.districtName,
    has_email: order.hasEmail,
  }
}

// The shop's deadline, while it has not answered and the time is ahead.
export const confirmByJson = (status: string, dueAt: Date | null, now: Date) =>
  status === 'awaiting_acceptance' && dueAt !== null && dueAt > now ? dueAt.toISOString() : null

// One shop order: its snapshots and lines, and what is due and by when.
export function confirmationShopOrderJson(
  paymentMethod: string,
  shopOrder: OrderConfirmationShopOrder,
  now: Date
) {
  return {
    number: shopOrder.number,
    shop_name: shopOrder.shopName,
    shop_social: shopOrder.social ?? NO_SOCIAL,
    lines: shopOrder.lines.map((line) => ({
      title: line.title,
      variant_label: line.variantLabel,
      quantity: line.quantity,
      line_total: money(line.lineTotalMinor, 'NPR'),
      image: line.image ?? null,
    })),
    shipping_fee: money(shopOrder.shippingFeeMinor, 'NPR'),
    total: money(shopOrder.totalMinor, 'NPR'),
    cancelled: ENDED.has(shopOrder.status),
    cod_amount:
      paymentMethod === 'cod' && !ENDED.has(shopOrder.status)
        ? money(shopOrder.totalMinor, 'NPR')
        : null,
    est_min_days: shopOrder.estMinDays,
    est_max_days: shopOrder.estMaxDays,
    confirm_by: confirmByJson(shopOrder.status, shopOrder.acceptanceDueAt, now),
  }
}

export function orderConfirmationJson(order: OrderConfirmation, now: Date = new Date()) {
  return {
    ...orderHeadJson(order),
    shop_orders: order.shopOrders.map((shopOrder) => {
      const stage = shopOrder.shipmentStatus ? shipmentStageOf(shopOrder.shipmentStatus) : null
      const shared = confirmationShopOrderJson(order.paymentMethod, shopOrder, now)
      return {
        ...shared,
        cod_amount: cashStillDue(shopOrder.codStatus, stage) ? shared.cod_amount : null,
        arriving: stillArriving(stage),
      }
    }),
  }
}
