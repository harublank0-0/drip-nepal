import { cartFailure, quantityOptions, type FailedOutcome } from './cart_writes.js'
import { selectedVariant, type Selection, type SelectionAxis } from './variant_selection.js'

/*
 * The product page's "Add to cart" (docs/08 §11.2 "'Add to cart' before every
 * axis is chosen", "Stale availability"; 01 AC-FR-SRCH-004-3; 02 AC-J02-04,
 * AC-J02-05; R1-S part 4c): what the button is, what a press does and what
 * each answer of `addCartItem` says. Pure, so it is tested without a browser
 * (T-UI-015); `inertia/components/catalog/add_to_cart.tsx` draws it.
 */
export type AddAxis = SelectionAxis & { name: string }
export type AddVariant = {
  id: string
  option_values: Record<string, string>
  in_stock: boolean
  available_capped: number
}

/*
 * The button's state, from the props and the customer's choices only:
 * - `sold_out`: every variant is sold out, or the chosen one is; the button
 *   is replaced by the text "Sold out" and there is nothing to press;
 * - `incomplete`: an axis has no value yet; the button stays focusable with
 *   `aria-disabled="true"`, and a press names `missing`, the first axis
 *   without a value, and makes no API call (AC-J02-04); a product without
 *   axes is never incomplete;
 * - `ready`: every axis is chosen; `variant` is the one to add and
 *   `quantities` are the quantities offered, 1 to min(10, available).
 */
export type AddToCartState<V extends AddVariant = AddVariant> =
  | { kind: 'sold_out' }
  | { kind: 'incomplete'; missing: AddAxis }
  | { kind: 'ready'; variant: V; quantities: number[] }

// The first axis, in the props' order, that has no value in `selection`; null when each has one.
export function firstUnchosenAxis(axes: AddAxis[], selection: Selection): AddAxis | null {
  return axes.find((axis) => selection[axis.code] === undefined) ?? null
}

export function addToCartState<V extends AddVariant>(
  axes: AddAxis[],
  variants: V[],
  selection: Selection
): AddToCartState<V> {
  if (variants.every((variant) => !variant.in_stock)) return { kind: 'sold_out' }
  const missing = firstUnchosenAxis(axes, selection)
  if (missing) return { kind: 'incomplete', missing }
  const variant = selectedVariant(axes, variants, selection)
  // Sold-out values cannot be chosen, so this only holds for a choice made stale by a reload.
  if (!variant || !variant.in_stock || variant.available_capped <= 0) return { kind: 'sold_out' }
  return { kind: 'ready', variant, quantities: quantityOptions(variant.available_capped) }
}

// "Select a size": the axis's name in lower case, as the sentence reads (08 §11.2).
export const axisNameInSentence = (axis: AddAxis) => axis.name.toLowerCase()

// The quantity the control holds: the customer's pick, kept within what the chosen variant offers.
export function heldQuantity(wanted: number, quantities: number[]): number {
  const most = quantities.at(-1) ?? 1
  return Math.min(Math.max(wanted, 1), most)
}

/*
 * What `addCartItem` answered (06 §13.4), as the page reacts:
 * - `added`: 200. `count` is the cart's `item_count`, which the header shows
 *   without a round trip; `capped` is the `quantity_capped` notice, "Limited
 *   to 10 per order";
 * - `sold_out`: 409 `OUT_OF_STOCK`, "This size just sold out";
 * - `gone`: 404, "This item is no longer available";
 * - `full`: 422 `too_many`, "Your cart is full: it holds 50 different items at most. Remove one first.";
 * - `rate_limited`: 429, which has its own notice and says nothing more;
 * - `offline` and `failed`: the form-level messages of docs/08 §8.3.
 * `sold_out` and `gone` also reload the product's variant props.
 */
export type AddResult =
  | { kind: 'added'; count: number; capped: boolean }
  | { kind: 'sold_out' | 'gone' | 'full' | 'rate_limited' | 'offline' | 'failed' }

export type AddOutcome =
  | { ok: true; data: { data: { item_count: number; notices: { kind: string }[] } } }
  | ({ ok: false } & FailedOutcome)

export function addResult(outcome: AddOutcome): AddResult {
  if (outcome.ok) {
    const cart = outcome.data.data
    return {
      kind: 'added',
      count: cart.item_count,
      capped: cart.notices.some((notice) => notice.kind === 'quantity_capped'),
    }
  }
  return { kind: cartFailure(outcome) }
}

// Whether the answer means the page's variant props are out of date.
export const staleProduct = (result: AddResult) =>
  result.kind === 'sold_out' || result.kind === 'gone'

/*
 * The axis a "just sold out" message names: the last one ("This size just sold
 * out" for colour and size, 08 §11.2), else the product's only axis; null for a
 * product without axes ("This item just sold out").
 */
export function soldOutAxisName(axes: AddAxis[]): string | null {
  const axis = axes.at(-1)
  return axis ? axisNameInSentence(axis) : null
}
