import type { CheckoutQuote } from '#modules/checkout/domain/quote'
import { money } from '#transformers/catalog/storefront_transformer'

/*
 * The quote as `quoteCheckout` answers it (docs/06 §13.4, §14.4; openapi
 * `CheckoutQuote`, `QuoteShop`, `QuoteLine`; R1-S part 4e). Every member is
 * listed, so no other column follows into a response: no shop ID, no stock and
 * no notice, which only `getCart` shows. A group whose shop does not deliver
 * has `null` for `shipping_fee`, `total` and `delivery_estimate_days`, and
 * stays in `shops` with its lines and `items_subtotal`. Prices are integer
 * paisa (ADR-0007).
 */
export function quoteJson(quote: CheckoutQuote) {
  return {
    cart_version: quote.cartVersion,
    payment_methods: quote.paymentMethods.map((entry) => ({
      method: entry.method,
      available: entry.available,
    })),
    shops: quote.shops.map((group) => ({
      shop: { slug: group.shop.slug, name: group.shop.name },
      lines: group.lines.map((line) => ({
        cart_item_id: line.cartItemId,
        title: line.title,
        variant_label: line.variantLabel,
        quantity: line.quantity,
        unit_price: money(line.unitPriceMinor, 'NPR'),
        line_total: money(line.lineTotalMinor, 'NPR'),
      })),
      items_subtotal: money(group.itemsSubtotalMinor, 'NPR'),
      shipping_fee: group.delivery ? money(group.delivery.shippingFeeMinor, 'NPR') : null,
      total: group.totalMinor === null ? null : money(group.totalMinor, 'NPR'),
      delivery_estimate_days: group.delivery
        ? { min: group.delivery.estimateDays.min, max: group.delivery.estimateDays.max }
        : null,
    })),
    grand_total: money(quote.grandTotalMinor, 'NPR'),
    problems: quote.problems.map((problem) => ({
      field: problem.field,
      code: problem.code,
      message: problem.message,
    })),
  }
}
