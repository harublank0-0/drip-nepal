import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { clearGuestCookie, readGuestToken } from '#controllers/support/cart_cookie'
import { SESSION_KEYS } from '#controllers/support/session'
import { mergeGuestCart, type MergeNotice } from '#modules/cart/actions/merge_guest_cart'
import { mergeCappedNotice, type CartView } from '#modules/cart/queries'
import { isLostRace } from '#modules/platform/log_fields'

/*
 * The guest-cart merge at sign-in and its notices (docs/04a §10.1 "Merge on
 * login"; docs/06 §13.3 `logIn`, §13.4 "Cart notices"; 01 AC-FR-CART-001-3;
 * 02 AC-J03-02; R1-S part 4b). HTTP layer only: `identity` may not import
 * `cart` (docs/09 §2.2), so `logIn` calls `mergeGuestCartAtSignIn` here, after
 * `startSession`, and a cart read adds the notices it left behind.
 *
 * The `merge_capped` notices wait in the session under one key, each as the
 * store of its cart (`shop`, null for the marketplace's) and its line's ID
 * (`line`, null for a guest line the merge dropped), because the notice has
 * nothing else that varies (`SESSION_KEYS.cartMergeNotices`). The
 * session is the one `startSession` made, which also forgets the key of an
 * earlier sign-in, so another browser or a later sign-in never sees them.
 */
const MERGE_NOTICES_KEY = SESSION_KEYS.cartMergeNotices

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
    if (lost || isLostRace(sqlState)) {
      ctx.logger.warn(fields, 'the guest cart was not merged at sign-in')
    } else {
      ctx.logger.error(fields, 'the guest cart was not merged at sign-in')
    }
  }
}

type KeptNotice = { shop: string | null; line: string | null }

const isIdOrNull = (value: unknown) => value === null || typeof value === 'string'
function isKept(value: unknown): value is KeptNotice {
  if (typeof value !== 'object' || value === null) return false
  const { shop, line } = value as Record<string, unknown>
  return isIdOrNull(shop) && isIdOrNull(line)
}

function keepMergeNotices(ctx: HttpContext, notices: MergeNotice[]) {
  const kept = notices
    .filter(({ notice }) => notice.kind === 'merge_capped')
    .map(({ shopId, notice }): KeptNotice => ({ shop: shopId, line: notice.cartItemId }))
  if (kept.length > 0) ctx.session.put(MERGE_NOTICES_KEY, kept)
}

/*
 * The cart as a signed-in user reads it, with the `merge_capped` notices the
 * sign-in left in that cart (`shopId`, null for the marketplace's), once: they
 * are read from the session and removed in the same call, and appended after the
 * cart's own notices. Those of another cart stay until it is read. A guest has
 * none, and the
 * session is not touched when there are none to show (a read that always
 * wrote the session would add a statement to every cart read). A notice of
 * a line that is no longer in the cart is left out (06 "Cart notices"), and
 * so is anything in the key that has another shape, which only an
 * older build could have written. `getCart`, and the cart page of part 4c,
 * read through this; the answers of the cart writes do not carry them.
 */
export function withMergeNotices(
  ctx: HttpContext,
  view: CartView,
  shopId: string | null = null
): CartView {
  if (!ctx.auth.user) return view
  const stored: unknown = ctx.session.get(MERGE_NOTICES_KEY)
  if (stored === undefined) return view
  const kept = Array.isArray(stored) ? stored.filter((value) => isKept(value)) : []
  const others = kept.filter((notice) => notice.shop !== shopId)
  if (others.length === 0) ctx.session.forget(MERGE_NOTICES_KEY)
  else if (others.length < kept.length) ctx.session.put(MERGE_NOTICES_KEY, others)
  const lineIds = new Set(view.shops.flatMap((shop) => shop.items.map((item) => item.id)))
  const shown = kept
    .filter(({ shop, line }) => shop === shopId && (line === null || lineIds.has(line)))
    .map(({ line }) => mergeCappedNotice(line))
  return shown.length === 0 ? view : { ...view, notices: [...view.notices, ...shown] }
}
