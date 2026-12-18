/*
 * The cart as every cart answer shows it (docs/06 §13.4 `getCart`, "Cart
 * notices"; 01 FR-CART-002; 08 §11.3), and the pure rules behind it: which
 * notice a line gets, what a line is worth, and what the subtotals add up.
 * No I/O: `app/modules/cart/queries.ts` reads the lines, this decides. No
 * shipping estimate in R1-S: the live rate at checkout replaces it (01 §5.5,
 * "FR-CART-003 partly").
 *
 * - A line is `unavailable` when its product is not `published`, its variant
 *   is archived or its shop is not `active`; it gets that notice alone.
 * - Otherwise `price_changed` when the variant's current price differs from
 *   the one stored when the line was added (up or down; `previous_unit_price`
 *   is the stored one), and `out_of_stock` when nothing is available or
 *   `insufficient_stock` (with `available`) when some is, but less than the
 *   line's quantity. A line can carry `price_changed` and a stock notice.
 * - `quantity_capped` is not derived from a line: an `addCartItem` that took
 *   an existing line to the maximum adds it to its answer.
 * - `merge_capped` is not derived from a line either: the guest-cart merge at
 *   sign-in makes it (`mergeGuestCart`), one for a line it capped at 10 and
 *   one with no line for each guest line it dropped over 50, and the next
 *   `getCart` shows it once (AC-J03-02).
 * - A line is worth its current unit price times its quantity, whatever its
 *   notices. The subtotals leave out the `out_of_stock` and `unavailable`
 *   lines (08 §11.3); the item count (the header badge) counts every unit.
 * - Money is integer paisa (ADR-0007): lines, shops and the cart add up to
 *   far less than 2^53, so plain number sums are exact.
 */

export type CartNoticeKind =
  | 'price_changed'
  | 'insufficient_stock'
  | 'out_of_stock'
  | 'unavailable'
  | 'quantity_capped'
  | 'merge_capped'

export type CartNotice = {
  kind: CartNoticeKind
  // Null only for a `merge_capped` notice of a guest line the merge dropped.
  cartItemId: string | null
  // The stored unit price of a `price_changed` line; else null.
  previousUnitPriceMinor: number | null
  // The available quantity of an `insufficient_stock` line; else null.
  available: number | null
}

export type LineFacts = {
  id: string
  shopId: string
  quantity: number
  // `cart_items.unit_price_minor_at_add`
  storedUnitPriceMinor: number
  // The variant's `price_minor` now
  unitPriceMinor: number
  // `on_hand - reserved`, not below 0; a variant without a stock row has 0
  available: number
  unavailable: boolean
}

export type LineAssessment = {
  id: string
  lineTotalMinor: number
  // False for an out-of-stock or an unavailable line: the subtotals leave it out.
  counted: boolean
  notices: CartNotice[]
}

export type CartAssessment = {
  lines: LineAssessment[]
  itemCount: number
  // The subtotal of each shop (by `shopId`) that has a line.
  shopSubtotalsMinor: Map<string, number>
  itemsSubtotalMinor: number
  // Every line's notices, in line order.
  notices: CartNotice[]
}

const notice = (
  kind: CartNoticeKind,
  cartItemId: string | null,
  extra: Partial<Pick<CartNotice, 'previousUnitPriceMinor' | 'available'>> = {}
): CartNotice => ({
  kind,
  cartItemId,
  previousUnitPriceMinor: extra.previousUnitPriceMinor ?? null,
  available: extra.available ?? null,
})

export function assessLine(line: LineFacts): LineAssessment {
  const notices: CartNotice[] = []
  let counted = true
  if (line.unavailable) {
    notices.push(notice('unavailable', line.id))
    counted = false
  } else {
    if (line.unitPriceMinor !== line.storedUnitPriceMinor) {
      notices.push(
        notice('price_changed', line.id, { previousUnitPriceMinor: line.storedUnitPriceMinor })
      )
    }
    if (line.available <= 0) {
      notices.push(notice('out_of_stock', line.id))
      counted = false
    } else if (line.available < line.quantity) {
      notices.push(notice('insufficient_stock', line.id, { available: line.available }))
    }
  }
  return {
    id: line.id,
    lineTotalMinor: line.unitPriceMinor * line.quantity,
    counted,
    notices,
  }
}

export function assessCart(lines: readonly LineFacts[]): CartAssessment {
  const assessed = lines.map(assessLine)
  const shopSubtotalsMinor = new Map<string, number>()
  let itemsSubtotalMinor = 0
  let itemCount = 0
  lines.forEach((line, index) => {
    itemCount += line.quantity
    const subtotal = shopSubtotalsMinor.get(line.shopId) ?? 0
    const worth = assessed[index].counted ? assessed[index].lineTotalMinor : 0
    shopSubtotalsMinor.set(line.shopId, subtotal + worth)
    itemsSubtotalMinor += worth
  })
  return {
    lines: assessed,
    itemCount,
    shopSubtotalsMinor,
    itemsSubtotalMinor,
    notices: assessed.flatMap((line) => line.notices),
  }
}

// The notice of an add that took an existing line to the maximum (AC-FR-CART-001-2).
export const quantityCappedNotice = (cartItemId: string) => notice('quantity_capped', cartItemId)

// The notice of the sign-in merge: a line capped at 10, or (null) a guest line dropped over 50.
export const mergeCappedNotice = (cartItemId: string | null) => notice('merge_capped', cartItemId)

export type CartViewLine = {
  id: string
  variantId: string
  product: { publicId: string; slug: string; title: string }
  // The variant's option values: colour first, then by the product's axis order.
  options: { name: string; label: string }[]
  // The variant colour's first ready image, else the product's first; null when it has none.
  image: { alt: string; keys: Record<string, string> } | null
  quantity: number
  unitPriceMinor: number
  compareAtMinor: number | null
  lineTotalMinor: number
  // What can be bought now; 0 for an unavailable line.
  available: number
}

export type CartViewShop = {
  // `shops.id`: the checkout prices each group's delivery by it; no answer shows it.
  id: string
  slug: string
  name: string
  // `shops.status`: only `cartPageJson` reads it, to tell the cart and checkout pages whether the
  // shop takes chats (`chatEntryVisible`); the status itself reaches no page, and `getCart` has none.
  status: string
  items: CartViewLine[]
  itemsSubtotalMinor: number
}

export type CartView = {
  // `carts.version`, or 0 when the caller has no active cart.
  version: number
  itemCount: number
  // Groups ordered by their earliest line.
  shops: CartViewShop[]
  itemsSubtotalMinor: number
  notices: CartNotice[]
}

export function emptyCartView(): CartView {
  return { version: 0, itemCount: 0, shops: [], itemsSubtotalMinor: 0, notices: [] }
}
