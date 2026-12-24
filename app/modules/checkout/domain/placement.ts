import { randomInt } from 'node:crypto'
import { InvariantViolation } from '#exceptions/programming_errors'
import type { DeliveryFee } from '#modules/logistics/delivery_fee'
import type { NewOrderItem, NewShopOrder } from '#modules/orders/actions/create_placed_order'
import { imageSources } from '#shared/ui/image_sources'

/*
 * The pure rules of `placeOrder` (docs/05 §4.3 steps 4 to 9, §4.5; 06 §13.4,
 * §14.4; 04a §11.1 to §11.3; R1-S part 4f). No I/O: `internal/checkout_lines.ts`
 * reads the locked cart's lines, `actions/place_order.ts` calls these in the
 * order of 05 §4.3 and writes what `priceOrder` returns. Money is integer
 * paisa (ADR-0007), so every sum and every commission is exact.
 *
 * - Cart order: the lines as `getCart` lists them, the shops by their earliest
 *   line and each shop's lines by creation. `lines.N` of every refusal is the
 *   index in that order, and the shop orders are numbered 1..N by it.
 * - Step 4's reasons, one for each line that can no longer be bought, in this
 *   precedence: `shop_unavailable` (the shop is not `active`),
 *   `product_unavailable` (not `published`), `variant_unavailable` (not
 *   `active`, or `price_minor` is 0, the backstop of 04a §7.9). A price that
 *   differs from the one stored when the line was added is no reason: the
 *   total comparison of step 6 is the price guard (05 §8.2). Stock is
 *   checked apart: a line already short in the read is refused before the
 *   total (`OUT_OF_STOCK`), and step 8's conditional update stays the guard
 *   against a sale in between.
 * - Step 5: a line whose shop has no delivery to the address district.
 * - Step 6: a line is worth its current unit price times its quantity (no
 *   discount, no tax in R1); its commission is `roundHalfUp(subtotal × rate /
 *   10000)` at the shop's rate, else the platform default (05 §3.5); a shop
 *   order is its lines plus its delivery fee; the order is the sum of the shop
 *   orders. The fee, its source and its estimate are the ones `deliveryFee`
 *   gave, which `placeOrder` fetched before its transaction (05 §3.3).
 * - After a rollback for stock, the lines the customer must look at: each one
 *   whose available units are below its quantity, and the one that failed.
 */

/*
 * One line of the locked cart with everything the order snapshots (04a §11.3).
 * `variantLabel` is "" for a default variant; `brandName` is null for an own
 * label; `imageUrl` is null when the variant has no ready image or no HTTPS
 * public URL is configured.
 */
export type CheckoutLine = {
  cartItemId: string
  quantity: number
  variantId: string
  productId: string
  shopId: string
  shopSlug: string
  shopName: string
  shopStatus: string
  // Whether the shop's storefront is published (FR-SHOP-016); a draft sells nothing.
  storefrontPublished: boolean
  returnPolicy: string
  // The shop's own rate; null means the platform default.
  commissionRateBp: number | null
  productStatus: string
  title: string
  variantStatus: string
  priceMinor: number
  compareAtPriceMinor: number | null
  sku: string
  variantLabel: string
  brandName: string | null
  categoryPath: string
  imageUrl: string | null
  // Set on every product that can be bought (`products_disclosures_check`).
  warranty: string | null
  // `on_hand - reserved` as this transaction read it, without a lock; 0 when the variant has no stock row.
  available: number
}

// The lines of each shop, the shops by their earliest line: cart order is these groups in turn.
function groupByShop<T extends { shopId: string }>(lines: readonly T[]): Map<string, T[]> {
  const byShop = new Map<string, T[]>()
  for (const line of lines) {
    const group = byShop.get(line.shopId)
    if (group) group.push(line)
    else byShop.set(line.shopId, [line])
  }
  return byShop
}

/*
 * The lines in cart order: shops by their earliest line, each shop's lines in
 * the order given, which the read makes creation order (`created_at`, `id`),
 * as `cartView` lists them.
 */
export function inCartOrder<T extends { shopId: string }>(lines: readonly T[]): T[] {
  return [...groupByShop(lines).values()].flat()
}

// An item of `errors[]` naming one line: the shape of docs/06 §5.1.
export type LineProblem = { field: string; code: string; message: string; cart_item_id: string }

export type UnavailableCode = 'shop_unavailable' | 'product_unavailable' | 'variant_unavailable'

// Why a line cannot be bought now, by the precedence above; null when it can.
export function unavailableCode(line: CheckoutLine): UnavailableCode | null {
  if (line.shopStatus !== 'active' || !line.storefrontPublished) return 'shop_unavailable'
  if (line.productStatus !== 'published') return 'product_unavailable'
  if (line.variantStatus !== 'active' || line.priceMinor <= 0) return 'variant_unavailable'
  return null
}

// Step 4's `errors[]` for 409 `CART_CHANGED`: one item for each line that cannot be bought.
export function unavailableProblems(lines: readonly CheckoutLine[]): LineProblem[] {
  return lines.flatMap((line, index) => {
    const code = unavailableCode(line)
    return code === null
      ? []
      : [
          {
            field: `lines.${index}`,
            code,
            message: `${line.title} is no longer available.`,
            cart_item_id: line.cartItemId,
          },
        ]
  })
}

/*
 * Step 5's `errors[]` for 422 `DELIVERY_NOT_AVAILABLE`: one item for each line
 * of a shop that does not deliver to the district. A shop without a fee in
 * `fees` is left to the caller, which refuses the cart before it asks.
 */
export function undeliverableProblems(
  lines: readonly CheckoutLine[],
  fees: ReadonlyMap<string, DeliveryFee>,
  districtName: string
): LineProblem[] {
  return lines.flatMap((line, index) =>
    fees.get(line.shopId)?.available === false
      ? [
          {
            field: `lines.${index}`,
            code: 'delivery_not_available',
            message: `${line.shopName} does not deliver to ${districtName}.`,
            cart_item_id: line.cartItemId,
          },
        ]
      : []
  )
}

// `roundHalfUp(base × rate / 10000)` in integers: base at most 10^9 and rate at most 10^4 stay far below 2^53.
export function commissionMinor(baseMinor: number, rateBp: number): number {
  return Math.floor((baseMinor * rateBp + 5000) / 10000)
}

// What the order inserts take: the shop orders of `orders/actions/create_placed_order.ts`, with their shop's slug.
export type PricedShopOrder = NewShopOrder & { shopSlug: string }

export type PricedOrder = {
  shopOrders: PricedShopOrder[]
  itemsSubtotalMinor: number
  shippingTotalMinor: number
  // No discount in R1 (05 §3.4), so it is the items plus the shipping.
  grandTotalMinor: number
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0)

function pricedItem(line: CheckoutLine, defaultCommissionRateBp: number): NewOrderItem {
  const lineSubtotalMinor = line.priceMinor * line.quantity
  const commissionRateBp = line.commissionRateBp ?? defaultCommissionRateBp
  return {
    productId: line.productId,
    variantId: line.variantId,
    productTitle: line.title,
    variantLabel: line.variantLabel,
    sku: line.sku,
    brandName: line.brandName,
    imageUrl: line.imageUrl,
    warranty: line.warranty,
    categoryPath: line.categoryPath,
    unitPriceMinor: line.priceMinor,
    // Display only: a reference price that is not above the selling price is no reference (`order_items_prices_check`).
    compareAtPriceMinor:
      line.compareAtPriceMinor !== null && line.compareAtPriceMinor > line.priceMinor
        ? line.compareAtPriceMinor
        : null,
    quantity: line.quantity,
    lineSubtotalMinor,
    lineTotalMinor: lineSubtotalMinor,
    commissionRateBp,
    commissionMinor: commissionMinor(lineSubtotalMinor, commissionRateBp),
  }
}

/*
 * Prices the cart's lines as the order will be placed. Every line's shop must
 * have an available fee in `fees` (the caller has refused the cart otherwise),
 * which a missing or unavailable one makes a bug.
 */
export function priceOrder(
  lines: readonly CheckoutLine[],
  fees: ReadonlyMap<string, DeliveryFee>,
  defaultCommissionRateBp: number
): PricedOrder {
  const byShop = groupByShop(lines)
  const shopOrders = [...byShop.entries()].map(([shopId, shopLines], index): PricedShopOrder => {
    const fee = fees.get(shopId)
    if (!fee || !fee.available) {
      throw new InvariantViolation(`shop ${shopId} has no delivery fee to price`)
    }
    const items = shopLines.map((line) => pricedItem(line, defaultCommissionRateBp))
    const subtotalMinor = sum(items.map((item) => item.lineSubtotalMinor))
    return {
      shopId,
      shopSlug: shopLines[0].shopSlug,
      shopName: shopLines[0].shopName,
      returnPolicy: shopLines[0].returnPolicy,
      position: index + 1,
      itemsSubtotalMinor: subtotalMinor,
      shippingFeeMinor: fee.feeMinor,
      totalMinor: subtotalMinor + fee.feeMinor,
      commissionTotalMinor: sum(items.map((item) => item.commissionMinor)),
      shippingFeeSource: fee.source,
      deliveryZoneCode: fee.zoneCode,
      estMinDays: fee.estMinDays,
      estMaxDays: fee.estMaxDays,
      items,
    }
  })
  const itemsSubtotalMinor = sum(shopOrders.map((shopOrder) => shopOrder.itemsSubtotalMinor))
  const shippingTotalMinor = sum(shopOrders.map((shopOrder) => shopOrder.shippingFeeMinor))
  return {
    shopOrders,
    itemsSubtotalMinor,
    shippingTotalMinor,
    grandTotalMinor: itemsSubtotalMinor + shippingTotalMinor,
  }
}

/*
 * Crockford's base32 without I, L, O and U: the alphabet of `orders_number_check`
 * (04a §11.1). `catalog/domain/identifiers.ts` holds the same string for product
 * IDs, which another module may not import (docs/09 §2.1), so the CHECK and the
 * unit test pin this copy.
 */
const ORDER_NUMBER_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

// `DN-` and 7 random characters of that alphabet; a collision is retried by the insert.
export function newOrderNumber(draw: (below: number) => number = randomInt): string {
  let code = ''
  for (let n = 0; n < 7; n++) code += ORDER_NUMBER_ALPHABET[draw(ORDER_NUMBER_ALPHABET.length)]
  return `DN-${code}`
}

/*
 * The image snapshot of an order line (04a §11.3): the HTTPS URL of the derived
 * WebP the cart shows (`imageSources`: the widest at most 640 px), from the public
 * bucket's base URL. Null when the variant has no ready image, and when the base
 * is not HTTPS (`order_items_snapshot_check` accepts only `https://`; a local
 * object store is plain HTTP) or not set.
 */
export function imageSnapshotUrl(
  keys: Record<string, string> | null,
  mediaBase: string
): string | null {
  if (!keys) return null
  const { src } = imageSources(keys, mediaBase)
  return src.startsWith('https://') ? src : null
}

// What a placed order answers with, before the transformer shapes it (06 §14.4).
export type PlacedOrder = {
  number: string
  status: 'placed'
  paymentMethod: 'cod'
  placedAt: Date
  grandTotalMinor: number
  shopOrders: {
    number: string
    shopSlug: string
    shopName: string
    status: 'awaiting_acceptance'
    totalMinor: number
  }[]
}

// A line of the cart after a refused reservation, for the customer to look at.
export type CartStockLine = {
  cartItemId: string
  variantId: string
  title: string
  variantLabel: string
  quantity: number
  // `on_hand - reserved`, not below 0
  available: number
}

export type StockProblem = LineProblem & { available: number }

/*
 * The `OUT_OF_STOCK` answer of 05 §4.5, read after the rollback: an item for each
 * line whose available units are below its quantity, and always one for the line of
 * `failedVariantId`, with the detail's count. Null when no line is short and the
 * failed line is gone, so the cart changed under the customer rather than ran dry.
 */
export function outOfStock(
  lines: readonly CartStockLine[],
  failedVariantId: string
): { detail: string; errors: StockProblem[] } | null {
  const errors = lines.flatMap((line, index): StockProblem[] => {
    if (line.available >= line.quantity && line.variantId !== failedVariantId) return []
    const name = line.variantLabel === '' ? line.title : `${line.title}, ${line.variantLabel}`
    return [
      {
        field: `lines.${index}`,
        code: 'insufficient_stock',
        message:
          line.available === 0 ? `${name} is sold out.` : `Only ${line.available} left of ${name}.`,
        cart_item_id: line.cartItemId,
        available: line.available,
      },
    ]
  })
  if (errors.length === 0) return null
  const detail =
    errors.length === 1
      ? '1 item is no longer available in the quantity you chose.'
      : `${errors.length} items are no longer available in the quantities you chose.`
  return { detail, errors }
}
