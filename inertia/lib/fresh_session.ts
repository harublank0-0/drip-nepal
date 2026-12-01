import { router } from '@inertiajs/react'
import { TuyauHTTPError } from '@tuyau/core/client'
import { problemFrom } from '@shared/api/problem'
import { isStaleToken, retryAfterRefresh } from '@shared/ui/checkout_review'

/*
 * A guest's expired session at checkout (docs/07 §3.3; 08 §7.1; R1-S part
 * 4g-iii-b): an anonymous session ends after 2 hours (`anonymousAge`,
 * config/session.ts), and the XSRF token the page holds then belongs to a
 * session the server no longer has, so the next call of `quoteCheckout`,
 * `placeOrder` or `updateCartItem` is answered 403 `FORBIDDEN`
 * ("Your session expired. Reload the page and try again.") though nothing is wrong
 * with the order. A guest has no account to sign in to, so the page does what the
 * message says without asking: `refreshSession` is one partial reload of the
 * checkout page for a prop it already has (`placed_order`), a GET that changes
 * nothing, whose answer sets a new session and a new `XSRF-TOKEN` cookie, which the
 * API client reads for its next call; `retryOnStaleToken` then sends the same call
 * once more (for `placeOrder`, the same key and body). It is for a guest's page
 * only: on a signed-in customer's page the same answer is the end of a session, and
 * the page keeps a draft and asks them to sign in (`sessionEnded`).
 */
const CHECKOUT_COMPONENT = 'storefront/checkout'

// Whether the page's partial reload worked, and is still the checkout page (not a redirect away).
export function refreshSession(): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false
    const settle = (ok: boolean) => {
      if (done) return
      done = true
      resolve(ok)
    }
    router.reload({
      only: ['placed_order'],
      onSuccess: (page) => settle(page.component === CHECKOUT_COMPONENT),
      // Returning false keeps Inertia from opening its own error screen for the failed reload.
      onHttpException: () => {
        settle(false)
        return false
      },
      onNetworkError: () => {
        settle(false)
        return false
      },
      onFinish: () => settle(false),
    })
  })
}

const isStale = (error: unknown) =>
  error instanceof TuyauHTTPError && isStaleToken(problemFrom(error.response, error.status))

// `send` that, on the stale-token answer, refreshes the session once and goes out again.
export const retryOnStaleToken = <T>(send: () => Promise<T>) =>
  retryAfterRefresh(send, { isStale, refresh: refreshSession })
