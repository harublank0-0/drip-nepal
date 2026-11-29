import { CART_LIMITS } from '../constants/limits.js'

/*
 * What the product page's "Add to cart" and the cart page share (docs/08
 * §11.2, §11.3; 01 AC-FR-SRCH-004-3; 02 AC-J03-05; R1-S part 4c). Pure, so the
 * rules are tested without a browser (T-UI-015, T-UI-016). The server decides
 * every limit again (`addCartItem` and `updateCartItem` refuse a quantity
 * outside 1 to 10, 06 §13.4); these only keep the control from offering what
 * it would refuse.
 */

/*
 * The quantities a control offers: 1 to min(10, what can be bought), and the
 * line's current quantity even when it is above that, so the control never
 * shows a value it does not hold (a cart line whose stock has since fallen
 * below its quantity, or a sold-out one). `availableCapped` is the variant's
 * `available_capped` (the available quantity capped at 10, 06 §13.2). Without
 * stock and without a current quantity there is nothing to offer.
 */
export function quantityOptions(availableCapped: number, current: number | null = null): number[] {
  const { min, max } = CART_LIMITS.quantity
  const most = Math.min(max, Math.max(0, Math.floor(availableCapped)))
  const options: number[] = []
  for (let quantity = min; quantity <= most; quantity++) options.push(quantity)
  const held =
    current !== null && Number.isInteger(current) && current >= min && current <= max
      ? current
      : null
  if (held !== null && !options.includes(held)) options.push(held)
  return options.sort((a, b) => a - b)
}

/*
 * Why a cart write failed, for the message that goes with it. A 429 has its
 * own notice and announcement (`useApiMutation`, `RateLimitNotice`), so it
 * has no message here; `sold_out` is the 409 `OUT_OF_STOCK` of `addCartItem`;
 * `gone` is the 404 of a line, variant or product that is not there (a line
 * another tab removed, a product no longer shown); `offline` is a network
 * failure or timeout; everything else is `failed`.
 */
export type CartFailure = 'sold_out' | 'gone' | 'rate_limited' | 'offline' | 'failed'

export type FailedOutcome = { offline: true } | { problem: { code: string; status: number } }

export function cartFailure(outcome: FailedOutcome): CartFailure {
  if ('offline' in outcome) return 'offline'
  const { code, status } = outcome.problem
  if (code === 'RATE_LIMITED' || status === 429) return 'rate_limited'
  if (code === 'OUT_OF_STOCK') return 'sold_out'
  if (code === 'NOT_FOUND' || status === 404) return 'gone'
  return 'failed'
}
