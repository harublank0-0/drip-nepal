/*
 * A stale XSRF token, 403 `FORBIDDEN` (`isStaleToken`), is answered to a call before it
 * runs, so the same call may go out again once the page has a fresh token (R1-S part
 * 4g-iii-b). `retryAfterRefresh(send, …)` is `send` with that behaviour: on the error that
 * `isStale` recognises it asks `refresh()` for a fresh token, which says whether the call
 * should go out again, and sends it once more, the same request (for `placeOrder` the
 * same key and body, which is safe, since the key is idempotent, 06 §7). There is one
 * refresh for the whole call (`apiCall` runs `send` again for `IDEMPOTENCY_IN_PROGRESS`,
 * which does not ask for another). A `refresh` that says no gives the first error back,
 * and a second failure of the same call is handled as any other: by `placeOutcomeOf`,
 * `quoteOutcomeOf`. Pure, so a test runs it without a browser. In a file of its own, so the
 * product and cart pages, which need it for a guest too, do not load the checkout's rules.
 *
 * - A guest (a session expires after 2 hours of idleness): `refresh` is one cheap partial
 *   reload of the page, which sets a new session and token, and says yes when it worked.
 *   A guest has no account to sign in to.
 * - A signed-in customer: `retryIfSessionLives`.
 */
export function retryAfterRefresh<T>(
  send: () => Promise<T>,
  options: { isStale: (error: unknown) => boolean; refresh: () => Promise<boolean> }
): () => Promise<T> {
  let refreshed = false
  return async () => {
    try {
      return await send()
    } catch (error) {
      if (refreshed || !options.isStale(error)) throw error
      refreshed = true
      if (!(await options.refresh())) throw error
      return send()
    }
  }
}
