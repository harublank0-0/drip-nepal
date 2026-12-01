import { router } from '@inertiajs/react'
import { placedOrderOf, type PlacedOrder } from '@shared/ui/checkout_review'

/*
 * The customer's latest order, read again from the server (docs/08 §11.4
 * "Checking your order…", "Outcomes of 'Place order'"; 02 AC-J05-12, AC-J05-18;
 * R1-S part 4g-iii-a): a partial reload of the checkout page's `placed_order`
 * prop (`router.reload({ only })`, a GET that changes nothing). R1-S has no
 * `listMyOrders`, so this is the order check. It answers:
 * - `read`: the order, or null when the customer has none of the last 72 hours;
 * - `failed`: the network, a 5xx or a refusal, so nothing is known (an Inertia
 *   answer with a status of 400 or more is a failure here, not a page to show,
 *   and its default error screen is not opened);
 * - `left`: the server sent the customer to another page (a cart with nothing
 *   to check out goes to `/cart`), which Inertia is already showing, so there
 *   is nothing to settle.
 * A reload that another visit cancels counts as `failed`: the caller that still
 * wants an answer asks again.
 */
export type PlacedOrderRead =
  | { kind: 'read'; order: PlacedOrder | null }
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
      only: ['placed_order'],
      onSuccess: (page) => {
        if (page.component !== CHECKOUT_COMPONENT) settle({ kind: 'left' })
        else settle({ kind: 'read', order: placedOrderOf(page.props.placed_order) })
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
