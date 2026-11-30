import { appUrl } from '#config/app'
import type { OrderEmail, OrderEmailLine, ShopOrderEmail } from '#modules/orders/queries'
import type { ShopContact } from '#modules/shops/queries'
import type { EmailValues } from '#modules/notifications/internal/render_email'
import { formatNPR } from '#shared/format/money'

/*
 * The values of the two order emails (01 AC-FR-NOT-002-1, AC-FR-NOT-002-2,
 * AC-FR-CHK-004-4; docs/04a §14.3, 07 §5.2; R1-S part 4f-iii), made from the
 * order's own rows when the email is sent. The templates only print them, so
 * money is already text (`formatNPR`, docs/08 §5.11) and every count is a
 * number. Both emails leave out the recipient: no name, phone or street is read
 * for them (the customer's address snapshot holds them encrypted, and this
 * module is not on the field-decrypter allowlist, docs/07 §5.5). The customer
 * learns where the parcels go by the district alone, and a shop sees the
 * recipient only on the order itself (07 §5.2).
 */

// What an email prints of a line; the variant's label is empty for a default variant.
function lineValues(line: OrderEmailLine) {
  return {
    title: line.title,
    variantLabel: line.variantLabel,
    quantity: line.quantity,
    lineTotal: formatNPR(line.lineTotalMinor),
  }
}

/*
 * `order.placed.customer`: one email for the order, grouped by shop. Each shop
 * order lists its lines, the delivery fee, its total (the cash to pay when that
 * parcel arrives) and the estimate as placed; the grand total follows. Values:
 * `number`, `grandTotal`, `shopOrders` (each `number`, `shopName`, `lines`,
 * `deliveryFee`, `total`, `estMinDays`, `estMaxDays`) and, when the order's
 * snapshot has it, `district`.
 */
export function customerOrderValues(order: OrderEmail): EmailValues {
  const values: EmailValues = {
    number: order.number,
    grandTotal: formatNPR(order.grandTotalMinor),
    shopOrders: order.shopOrders.map((shopOrder) => ({
      number: shopOrder.number,
      shopName: shopOrder.shopName,
      lines: shopOrder.lines.map(lineValues),
      deliveryFee: formatNPR(shopOrder.shippingFeeMinor),
      total: formatNPR(shopOrder.totalMinor),
      estMinDays: shopOrder.estMinDays,
      estMaxDays: shopOrder.estMaxDays,
    })),
  }
  if (order.districtName) values.district = order.districtName
  return values
}

/*
 * `shop_order.placed.shop`: one shop order for its shop. Values: `number` (the
 * shop order's), `shopName`, `lines`, `total` (what the courier collects),
 * `link` (the shop's seller area; its order pages come with launch part 6) and,
 * when the order's snapshot has it, `district`.
 */
export function shopOrderValues(shopOrder: ShopOrderEmail, shop: ShopContact): EmailValues {
  const values: EmailValues = {
    number: shopOrder.number,
    shopName: shopOrder.shopName,
    lines: shopOrder.lines.map(lineValues),
    total: formatNPR(shopOrder.totalMinor),
    link: new URL(`/seller/${encodeURIComponent(shop.slug)}`, appUrl).toString(),
  }
  if (shopOrder.districtName) values.district = shopOrder.districtName
  return values
}
