import type { AddAxis, AddToCartState } from './add_to_cart.js'

/*
 * What the product page's buy area says about stock and about the phone's
 * sticky bar (docs/08 §6.2, §11.2; T-UI-054). Pure, so both are tested
 * without a browser.
 *
 * Stock: "Only 2 left" at 3 or fewer available (08 §11.2 [Assumption from
 * J-02 step 4]), "In stock" otherwise, nothing before a full choice or for a
 * variant that is sold out (the button's place says "Sold out"). The figure
 * is the server's `available_capped`, never a client counter.
 *
 * The bar: a phone's long page puts "Add to cart" far from the price, so a
 * bar with the price and the button shows while the page's own button is out
 * of view and hides while it is in view, so there are never two visible
 * buttons. It is hidden for a sold-out product, unless an add was just
 * answered that the choice sold out and the page's own "Sold out" line, which
 * carries that answer, is out of view: then it keeps the answer as a notice
 * (the reload turned the state sold out, so the button is gone), and it goes
 * when that line comes into view. It is also hidden until the browser has
 * said whether the button is in view (`null`, what the server HTML and the
 * first client render know), so it is never in the server markup. Before
 * every axis is chosen it says "Select a size" and a press leads to the first
 * axis without a value, as the page's own button does.
 */
export const LOW_STOCK = 3

export type StockLevel = 'in_stock' | 'low'

export function stockLevel(
  variant: { in_stock: boolean; available_capped: number } | null
): StockLevel | null {
  if (!variant || !variant.in_stock) return null
  return variant.available_capped <= LOW_STOCK ? 'low' : 'in_stock'
}

export type StickyBar =
  | { kind: 'hidden' }
  | { kind: 'select'; axis: AddAxis }
  | { kind: 'add' }
  | { kind: 'notice' }

// `inlineInView`: whether the page's own button is in view, or, for a sold-out choice, whether its
// "Sold out" line is; null until the browser has said.
export function stickyBar(
  state: AddToCartState,
  inlineInView: boolean | null,
  answered = false
): StickyBar {
  if (state.kind === 'sold_out') {
    return answered && inlineInView === false ? { kind: 'notice' } : { kind: 'hidden' }
  }
  if (inlineInView !== false) return { kind: 'hidden' }
  return state.kind === 'incomplete' ? { kind: 'select', axis: state.missing } : { kind: 'add' }
}
