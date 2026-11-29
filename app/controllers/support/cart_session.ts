import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { clearGuestCookie, readGuestToken } from '#controllers/support/cart_cookie'
import { SESSION_KEYS } from '#controllers/support/session'
import { mergeGuestCart } from '#modules/cart/actions/merge_guest_cart'
import { mergeCappedNotice, type CartNotice, type CartView } from '#modules/cart/queries'

/*
 * The guest-cart merge at sign-in and its notices (docs/04a §10.1 "Merge on
 * login"; docs/06 §13.3 `logIn`, §13.4 "Cart notices"; 01 AC-FR-CART-001-3;
 * 02 AC-J03-02; R1-S part 4b). HTTP layer only: `identity` may not import
 * `cart` (docs/09 §2.2), so `logIn` calls `mergeGuestCartAtSignIn` here, after
 * `startSession`, and a cart read adds the notices it left behind.
 *
 * The `merge_capped` notices wait in the session under one key, as the line
 * ID of each notice (null for a guest line the merge dropped), because the
 * notice has nothing else that varies (`SESSION_KEYS.cartMergeNotices`). The
 * session is the one `startSession` made, which also forgets the key of an
 * earlier sign-in, so another browser or a later sign-in never sees them.
 */
const MERGE_NOTICES_KEY = SESSION_KEYS.cartMergeNotices

// What a merge fails with when it only lost a race: a lock timeout and a deadlock.
const LOST_RACE_SQL_STATES: ReadonlySet<string> = new Set(['55P03', '40P01'])

/*
 * For `logIn` only, after the session is started. A request with a
 * well-formed `dripnepal_cart` cookie has that guest cart merged into the
 * user's, and the cookie is cleared whether or not anything merged (the
 * token names no active cart after the merge, and a made-up or old one never
 * did), so the browser's next cart read takes no guest path. The notices go
 * into the session. A merge that throws never fails the sign-in: the error's
 * class and SQLSTATE code are logged (the logger is bound to the request ID),
 * never its message or any value that could be personal, at `warn` for a
 * lost race (lock timeout 55P03, deadlock 40P01, the merge's 409 `CONFLICT`)
 * and at `error` for anything else, so a broken merge shows; and the cookie
 * stays, so the guest cart merges at the next sign-in. A request without a
 * well-formed cookie does nothing.
 */
export async function mergeGuestCartAtSignIn(ctx: HttpContext, userId: string) {
  const held = readGuestToken(ctx)
  if (!held) return
  try {
    const notices = await mergeGuestCart(userId, held.hash)
    clearGuestCookie(ctx)
    keepMergeNotices(ctx, notices)
  } catch (error) {
    // A DomainError's `code` is its problem code, not a SQLSTATE.
    const lost = error instanceof DomainError && error.problemCode === 'CONFLICT'
    const code = error instanceof DomainError ? null : (error as { code?: unknown } | null)?.code
    const sqlState = typeof code === 'string' ? code : null
    const fields = {
      event: 'cart.merge_failed',
      error_class: error instanceof Error ? error.constructor.name : typeof error,
      sql_state: sqlState,
    }
    // A lost race is expected and the next sign-in merges; anything else is a broken merge.
    if (lost || (sqlState !== null && LOST_RACE_SQL_STATES.has(sqlState))) {
      ctx.logger.warn(fields, 'the guest cart was not merged at sign-in')
    } else {
      ctx.logger.error(fields, 'the guest cart was not merged at sign-in')
    }
  }
}

function keepMergeNotices(ctx: HttpContext, notices: CartNotice[]) {
  const kept = notices.filter((notice) => notice.kind === 'merge_capped')
  if (kept.length > 0)
    ctx.session.put(
      MERGE_NOTICES_KEY,
      kept.map((notice) => notice.cartItemId)
    )
}

/*
 * The cart as a signed-in user reads it, with the `merge_capped` notices the
 * sign-in left, once: they are read from the session and removed in the same
 * call, and appended after the cart's own notices. A guest has none, and the
 * session is not touched when there are none to show (a read that always
 * wrote the session would add a statement to every cart read). A notice of
 * a line that is no longer in the cart is left out (06 "Cart notices"), and
 * so is anything in the key that is not a line ID or null, which only an
 * older build could have written. `getCart`, and the cart page of part 4c,
 * read through this; the answers of the cart writes do not carry them.
 */
export function withMergeNotices(ctx: HttpContext, view: CartView): CartView {
  if (!ctx.auth.user) return view
  const stored: unknown = ctx.session.get(MERGE_NOTICES_KEY)
  if (stored === undefined) return view
  ctx.session.forget(MERGE_NOTICES_KEY)
  if (!Array.isArray(stored)) return view
  const lineIds = new Set(view.shops.flatMap((shop) => shop.items.map((item) => item.id)))
  const shown = stored
    .filter((id): id is string | null => id === null || (typeof id === 'string' && lineIds.has(id)))
    .map((id) => mergeCappedNotice(id))
  return shown.length === 0 ? view : { ...view, notices: [...view.notices, ...shown] }
}
