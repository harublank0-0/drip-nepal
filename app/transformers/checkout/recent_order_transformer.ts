import type { RecentOrder } from '#modules/orders/queries'
import { money } from '#transformers/catalog/storefront_transformer'

/*
 * The checkout page's `placed_order` prop (docs/08 §11.4 "Checking your order…";
 * 02 AC-J05-12, AC-J05-18; R1-S part 4g-iii-a): the caller's newest order of the
 * last 72 hours (`recentPlacedOrder`), which the page uses to say that an order
 * was placed when its answer was lost. Every member is listed, so nothing else of
 * the order follows into the page: the number, the time the order was placed
 * (RFC 3339 UTC, which the browser compares with its own clock) and the total in
 * integer paisa (ADR-0007), which the browser compares with the total it asked
 * for. No address, no lines, no contact.
 */
export function recentOrderJson(order: RecentOrder) {
  return {
    number: order.number,
    placed_at: order.placedAt.toISOString(),
    grand_total: money(order.grandTotalMinor, 'NPR'),
  }
}
