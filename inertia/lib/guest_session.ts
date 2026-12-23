import { router } from '@inertiajs/react'
import { TuyauHTTPError } from '@tuyau/core/client'
import { isStaleToken, problemFrom, type Problem } from '@shared/api/problem'
import { retryAfterRefresh } from '@shared/ui/retry_after_refresh'

/*
 * A guest's write after their session ended (docs/07 §3.3, docs/08 §8.3; T-UI-089): an
 * anonymous session lasts 2 hours, so the first press on a page left open is answered 403
 * `FORBIDDEN` though nothing is wrong with it. One reload of the cart's count, a GET that changes
 * nothing, brings a new session and token, and the same call goes out once more. As the checkout
 * (`retryOnStaleToken`, fresh_session.ts) and chat (`guestPress`) do. For a guest only: for a
 * signed-in customer the 403 may be the end of the sign-in, and a resend would fill a guest's cart.
 * The forms of a signed-out page (sign in, sign up, a reset link, an order's lookup) are always a
 * guest's. A guest's "Cancel order" needs more of the new session than its token (`cancelAsGuest`).
 */
// The problem of an error that is an answer; null for one that is none (the network, a timeout).
export const problemOf = (error: unknown): Problem | null =>
  error instanceof TuyauHTTPError ? problemFrom(error.response, error.status) : null

const isStale = (error: unknown) => {
  const problem = problemOf(error)
  return problem !== null && isStaleToken(problem)
}

function refreshCount(): Promise<boolean> {
  return new Promise((resolve) => {
    let read = false
    // Returning false keeps Inertia from opening its own error screen for a reload that failed.
    const quiet = () => false
    router.reload({
      only: ['cart_count'],
      onSuccess: () => {
        read = true
      },
      onHttpException: quiet,
      onNetworkError: quiet,
      onFinish: () => resolve(read),
    })
  })
}

export const retryForGuest = <T>(guest: boolean, send: () => Promise<T>): (() => Promise<T>) =>
  guest ? retryAfterRefresh(send, { isStale, refresh: refreshCount }) : send
