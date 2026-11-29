import { useEffect } from 'react'
import { router } from '@inertiajs/react'
import { cartPropsToReload } from '@shared/ui/cart_writes'

/*
 * The cart's numbers after Back and Forward (docs/08 §2.7, §11.3; R1-S part
 * 4c). Inertia shows a page from history without asking the server, so the
 * header's count is the one of when the page was left, and the cart page's lines
 * are too: after listing, product, "Add to cart", Back, the count would be one
 * short. Inertia's own `navigate` event says when a page came from history
 * (`detail.type` is `history`, for Back and Forward and for a back-forward load
 * of the document); then the storefront page reloads `cart_count`, and `/cart`
 * also `cart` (`cartPropsToReload`). A plain visit asks the server anyway, so
 * it does nothing. The root layout calls it once, so it listens for every page,
 * whichever surface the history entry before it was on.
 */
export function useRefreshCartOnHistory() {
  useEffect(
    () =>
      router.on('navigate', (event) => {
        if (event.detail.type !== 'history') return
        const only = cartPropsToReload(event.detail.page.component)
        if (only) router.reload({ only })
      }),
    []
  )
}
