/*
 * What the checkout page asks of the cart before it renders (docs/08 §2.2; 02
 * J-05 "Empty" row, AC-J05-01; R1-S part 4g-ii). Pure, so the rule is tested
 * without a request (T-CHK-018).
 *
 * A line can be bought now unless the cart shows it as `out_of_stock` or
 * `unavailable`, the two notices that leave a line out of every subtotal and
 * that `placeOrder` refuses (05 §4.3 step 5). A line that is only
 * `price_changed` or `insufficient_stock` is the customer's to review, so it
 * counts: the review step shows it with its message. A cart with no line, or
 * none that can be bought, has nothing to check out, so `/checkout` sends the
 * customer back to `/cart`, where each line says why.
 */
const GONE_KINDS: ReadonlySet<string> = new Set(['out_of_stock', 'unavailable'])

// The part of a `CartView` this reads: the lines of each shop and the notices.
type CartLines = {
  shops: { items: { id: string }[] }[]
  notices: { kind: string; cartItemId: string | null }[]
}

export function hasBuyableLine(view: CartLines): boolean {
  const gone = new Set<string>()
  for (const notice of view.notices) {
    if (notice.cartItemId !== null && GONE_KINDS.has(notice.kind)) gone.add(notice.cartItemId)
  }
  return view.shops.some((shop) => shop.items.some((line) => !gone.has(line.id)))
}
