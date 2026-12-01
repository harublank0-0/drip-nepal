import { router } from '@inertiajs/react'
import { TuyauHTTPError } from '@tuyau/core/client'
import { problemFrom } from '@shared/api/problem'
import { isStaleToken, retryAfterRefresh, retryIfSessionLives } from '@shared/ui/checkout_review'

/*
 * A stale XSRF token at checkout (docs/07 §3.3; 08 §7.1; R1-S part 4g-iii-b). The
 * token the page holds belongs to a session the server no longer has (an anonymous
 * session ends after 2 hours, `anonymousAge`, config/session.ts), or to a live one
 * whose cookie went stale, so the next call of `quoteCheckout`, `placeOrder`,
 * `updateCartItem` or `updateMe` is answered 403 `FORBIDDEN` ("This page is out of
 * date. Reload the page and try again.", app/exceptions/to_problem.ts) though nothing
 * is wrong with the order. The page does what the message says without asking: one
 * partial reload of the checkout page, a GET that changes nothing, whose answer sets
 * a new session if there was none and a new `XSRF-TOKEN` cookie, which the API client
 * reads for its next call; then the same call goes out once more (for `placeOrder`,
 * the same key and body).
 * - A guest's page (`retryOnStaleToken`) reloads a prop it already has
 *   (`placed_order`); a guest has no account to sign in to.
 * - A signed-in customer's page (`retryWhileSignedIn`) reloads `account`, which says
 *   who the server sees now: still the account, so the 403 was only a stale token and
 *   the call goes out again; no account, so the session ended and the 403 stands, which
 *   the page reads as the end of the session (`sessionEnded`): it keeps a draft and asks
 *   the customer to sign in.
 */
const CHECKOUT_COMPONENT = 'storefront/checkout'

type Reload = { kind: 'read'; value: unknown } | { kind: 'failed' }

// One partial reload of the checkout page for `prop`: its new value, or `failed` (the network, a 5xx, or a visit that ended on another page).
function reloadProp(prop: string): Promise<Reload> {
  return new Promise((resolve) => {
    let done = false
    const settle = (read: Reload) => {
      if (done) return
      done = true
      resolve(read)
    }
    router.reload({
      only: [prop],
      onSuccess: (page) =>
        settle(
          page.component === CHECKOUT_COMPONENT
            ? { kind: 'read', value: page.props[prop] }
            : { kind: 'failed' }
        ),
      // Returning false keeps Inertia from opening its own error screen for the failed reload.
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

// Whether the page's partial reload worked, and is still the checkout page (not a redirect away).
export async function refreshSession(): Promise<boolean> {
  const reloaded = await reloadProp('placed_order')
  return reloaded.kind === 'read'
}

// The `account` prop after a reload, or `undefined` when the reload could not be made.
export async function reloadAccount(): Promise<unknown> {
  const read = await reloadProp('account')
  return read.kind === 'read' ? read.value : undefined
}

const isStale = (error: unknown) =>
  error instanceof TuyauHTTPError && isStaleToken(problemFrom(error.response, error.status))

// A guest's `send` that, on the stale-token answer, refreshes the session once and goes out again.
export const retryOnStaleToken = <T>(send: () => Promise<T>) =>
  retryAfterRefresh(send, { isStale, refresh: refreshSession })

// A signed-in customer's `send` that, on the stale-token answer, goes out again once if the account is still there.
export const retryWhileSignedIn = <T>(send: () => Promise<T>) =>
  retryIfSessionLives(send, { isStale, reloadAccount })
