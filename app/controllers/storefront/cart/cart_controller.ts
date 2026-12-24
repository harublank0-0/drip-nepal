import type { HttpContext } from '@adonisjs/core/http'
import { appUrl, mediaPublicUrl } from '#config/storefront'
import { readCartOwner } from '#controllers/support/cart_cookie'
import { withMergeNotices } from '#controllers/support/cart_session'
import { pathsOf } from '#controllers/support/store_pages'
import { cartView, emptyCartView } from '#modules/cart/queries'
import { cartPageJson } from '#transformers/cart/cart_transformer'

/*
 * The cart page `/cart` (docs/08 §2.2, §11.3; 02 J-03, AC-J03-01; R1-S part
 * 4c), server-rendered in the storefront layout, open to guests and signed-in
 * customers alike: no `guest` and no `auth` (T-UI-025). `/shops/{shopSlug}/cart` is the same page
 * for the caller's cart in that store (`ctx.store`, store part S3b).
 *
 * - `cart`: what `getCart` answers (`cartView`, the same lines, notices and
 *   totals; never computed in the browser), with each line's image as
 *   `{ alt, src, srcset }` URLs. A signed-in user also gets, once, the
 *   `merge_capped` notices the sign-in's guest-cart merge left in the session
 *   (`withMergeNotices`): the cart page is a cart read, so it shows and
 *   consumes them, and the shared `cart_count` does not.
 * - A guest without a well-formed `dripnepal_cart` cookie, or whose cookie
 *   names no active cart, sees the empty cart. The page reads only: it makes
 *   no cart and sets no cookie, and charges no limiter (`getCart` does, as an
 *   API call).
 * - `seo`: the page is `noindex` (the header of `security_headers_middleware`
 *   and the tag), so its canonical link is only a courtesy.
 * - The page is personal: `private, no-store`, so no shared cache keeps one
 *   customer's lines for the next. Inertia still restores a page the browser
 *   shows from history (Back) from its own history state, without a request,
 *   with the lines of when it was left; `/cart` is not in
 *   `ENCRYPTED_HISTORY_SURFACES`, so the page reloads `cart` and `cart_count`
 *   when it is shown from history (`useRefreshCartOnHistory`).
 */
export default class CartController {
  async show(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    const owner = readCartOwner(ctx)
    const view = owner ? await cartView(owner) : emptyCartView()
    return ctx.inertia.render('storefront/cart', {
      cart: cartPageJson(withMergeNotices(ctx, view, ctx.store?.id ?? null), mediaPublicUrl),
      seo: { canonical: `${appUrl}${pathsOf(ctx).cart}` },
    })
  }
}
