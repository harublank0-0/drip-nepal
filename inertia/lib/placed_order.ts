import { router } from '@inertiajs/react'
import { cartHasNoLines, placedOrderOf, type PlacedOrder } from '@shared/ui/checkout_review'

/*
 * The customer's latest order, read again from the server with their cart
 * (docs/08 §11.4 "Checking your order…", "Outcomes of 'Place order'"; 02
 * AC-J05-12, AC-J05-18; R1-S part 4g-iii-a): a partial reload of the checkout
 * page's `placed_order` and `cart` props (`router.reload({ only })`, a GET that
 * changes nothing). A guest cannot call `listMyOrders` (R1-S part 5c), so this,
 * for either caller, is the order check. The
 * cart comes with the order because an order proves nothing about this cart
 * unless the cart is empty: `cartEmpty` says it has no line. The server never
 * redirects a partial reload of this page, so a customer with nothing to check
 * out gets `order` null and an empty cart, not the cart page. It answers:
 * - `read`: the order, or null when the customer has none of the last 72 hours,
 *   and whether the cart has no line (`cartHasNoLines`);
 * - `failed`: the network, a 5xx or a refusal, so nothing is known (an Inertia
 *   answer with a status of 400 or more is a failure here, not a page to show,
 *   and its default error screen is not opened);
 * - `left`: the visit ended on another page, which Inertia is already showing
 *   (the page's own redirect for an expired session, for one), so there is
 *   nothing to settle.
 * A reload that another visit cancels counts as `failed`: the caller that still
 * wants an answer asks again. The reload replaces the page's `cart` and
 * `placed_order` props, so what a page decides at its first render
 * (`CheckoutScreen`'s `recovery`) must not follow them.
 */
export type PlacedOrderRead =
  | { kind: 'read'; order: PlacedOrder | null; cartEmpty: boolean }
  | { kind: 'failed' }
  | { kind: 'left' }

const CHECKOUT_COMPONENT = 'storefront/checkout'

export function readPlacedOrder(): Promise<PlacedOrderRead> {
  return new Promise((resolve) => {
    let done = false
    const settle = (read: PlacedOrderRead) => {
      if (done) return
      done = true
      resolve(read)
    }
    router.reload({
      only: ['placed_order', 'cart'],
      onSuccess: (page) => {
        if (page.component !== CHECKOUT_COMPONENT) {
          settle({ kind: 'left' })
        } else {
          settle({
            kind: 'read',
            order: placedOrderOf(page.props.placed_order),
            cartEmpty: cartHasNoLines(page.props.cart),
          })
        }
      },
      // Returning false keeps Inertia from opening its own error screen for the failed read.
      onHttpException: () => {
        settle({ kind: 'failed' })
        return false
      },
      onNetworkError: () => {
        settle({ kind: 'failed' })
        return false
      },
      onFinish: () => settle({ kind: 'failed' }),
    })
  })
}
