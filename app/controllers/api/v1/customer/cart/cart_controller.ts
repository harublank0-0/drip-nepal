import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { closedQuery, shopSlugFilter } from '#controllers/support/cursor'
import { admit, callerCart, cartShopOf } from '#controllers/support/cart_admission'
import { setGuestCookie } from '#controllers/support/cart_cookie'
import { withMergeNotices } from '#controllers/support/cart_session'
import { addCartItem } from '#modules/cart/actions/add_cart_item'
import { removeCartItem } from '#modules/cart/actions/remove_cart_item'
import { updateCartItem } from '#modules/cart/actions/update_cart_item'
import { cartView, emptyCartView } from '#modules/cart/queries'
import { cartJson } from '#transformers/cart/cart_transformer'
import { assertKnownMembers } from '#validators/support/strict_keys'
import {
  ADD_CART_ITEM_MEMBERS,
  UPDATE_CART_ITEM_MEMBERS,
  addCartItemValidator,
  updateCartItemValidator,
} from '#validators/cart/cart'

/*
 * The cart of a signed-in user or a guest (docs/06 §13.4; 01 FR-CART-001,
 * FR-CART-002; 04a §10; R1-S part 4a), on a route group without `auth`
 * (start/routes/api_v1/customer.ts): `silent_auth` has loaded the user when
 * there is one. Every answer is `{ data: cart }` with the cart of
 * app/transformers/cart/cart_transformer.ts, and carries `private,
 * no-store` like every API answer (security_headers_middleware).
 *
 * Which cart (01 FR-SHOP-016, store part S2): a caller has one in the
 * marketplace and one in each store they shop at. `getCart` takes `?shop=` and
 * `addCartItem` the member `shop`, a store's slug, and mean that store's cart;
 * without it they mean the marketplace's. `updateCartItem` and `removeCartItem`
 * name a line, which is in one cart, and answer that cart. A slug that names no
 * open store answers as one where nothing can be bought: `addCartItem` is 404,
 * and `getCart` is the cart the caller still has there, else the empty one.
 *
 * Whose cart (07 §4.6): a signed-in user's is the active cart with their
 * `user_id`, and a `dripnepal_cart` cookie they still hold is ignored; a
 * guest's is the active cart whose `guest_token_hash` is the hash of the
 * cookie's token, and a cookie that is not a well-formed token counts as no
 * cookie. Only a guest's `addCartItem` creates a cart and sets the cookie;
 * every successful guest write renews its 30 days (`setGuestCookie`);
 * `getCart` never creates a cart or sets a cookie. `updateCartItem` and
 * `removeCartItem` of a caller without an active cart are 404, like a line
 * outside it (T-SEC-006).
 *
 * Limits (06 §9.1), all charged by `admit` (app/controllers/support/cart_admission.ts,
 * shared with `quoteCheckout`), first thing, before the
 * query, the members and the validator, so a refused call takes its point;
 * the API limits middleware charges a guest's cart calls nothing. A new
 * random token must never be a new bucket, so a guest's token is trusted
 * only once a `guestCarts` read finds a cart for it, in any store (a plain read before
 * any charge; a race may charge twice, and a read that overlaps the add
 * creating the token's cart may clear the cookie that add just set, leaving
 * that cart to expire; both need two requests at once on one stale token):
 * - A signed-in user's `addCartItem` takes `cart_add` on the user ID; their
 *   `getCart`, `updateCartItem` and `removeCartItem` take `api_user` in the
 *   middleware. A user takes no guest row, even holding a guest cookie.
 * - A guest whose well-formed cookie has an active cart: `getCart`,
 *   `updateCartItem` and `removeCartItem` take `cart_guest` (300 a minute),
 *   and `addCartItem` takes `cart_add` (60 a minute), keyed on the hex of
 *   the token hash.
 * - A guest whose well-formed cookie has no active cart (made up, or its
 *   cart is gone): all four take `cart_guest_ip` (60 a minute) on the client
 *   network instead. `getCart` then answers the empty cart, `updateCartItem`
 *   and `removeCartItem` 404, each also clearing the cookie so the next
 *   read is the free path below, and `addCartItem` makes the cart and keeps
 *   the cookie's token.
 * - A guest without a well-formed cookie: `getCart` (the empty cart),
 *   `updateCartItem` and `removeCartItem` (404) read nothing and take no
 *   point, with no read; `addCartItem` takes `cart_guest_ip` only, not
 *   `cart_add` (a fresh token's bucket would limit nothing), makes a token
 *   and, once it succeeds, sets the cookie.
 * Every write refuses any query parameter and unknown members (T-SEC-003).
 * Routes are named by their operationIds; `:cartItemId` must look like a
 * UUID, or the route does not match and the request answers 404.
 *
 * - `getCart`: the cart, with `version` 0 and no lines when there is none. For
 *   a signed-in user it also shows, once, the `merge_capped` notices that the
 *   sign-in's guest-cart merge left in the session (`withMergeNotices`,
 *   R1-S part 4b); the writes' answers do not carry them.
 * - `addCartItem`: 200 with the cart, `quantity_capped` in its notices when
 *   the add took an existing line to 10.
 * - `updateCartItem`: 200 with the cart.
 * - `removeCartItem`: 200 with the cart (06 §13.4), not 204.
 */
export default class CartController {
  async getCart(ctx: HttpContext) {
    const caller = await admit(ctx, 'read')
    closedQuery(ctx, ['shop'])
    const slug = shopSlugFilter(ctx, 'shop')
    if (!caller) return { data: cartJson(emptyCartView()) }
    const shopId = await cartShopOf(slug)
    const { owner, cart } = callerCart(caller, shopId)
    const view = await cartView(owner, { cart })
    return { data: cartJson(withMergeNotices(ctx, view, shopId)) }
  }

  async addCartItem(ctx: HttpContext) {
    const caller = await admit(ctx, 'add')
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), ADD_CART_ITEM_MEMBERS)
    const input = await ctx.request.validateUsing(addCartItemValidator)
    const { owner } = callerCart(caller, await cartShopOf(input.shop))
    const view = await addCartItem(owner, {
      variantId: input.variant_id,
      quantity: input.quantity,
    })
    if (caller.guest) setGuestCookie(ctx, caller.guest.token)
    return { data: cartJson(view) }
  }

  async updateCartItem(ctx: HttpContext) {
    const caller = await admit(ctx, 'read')
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), UPDATE_CART_ITEM_MEMBERS)
    const input = await ctx.request.validateUsing(updateCartItemValidator)
    if (!caller) throw new DomainError('NOT_FOUND')
    const view = await updateCartItem(caller.owner, {
      cartItemId: ctx.params.cartItemId,
      quantity: input.quantity,
    })
    if (caller.guest) setGuestCookie(ctx, caller.guest.token)
    return { data: cartJson(view) }
  }

  async removeCartItem(ctx: HttpContext) {
    const caller = await admit(ctx, 'read')
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), [])
    if (!caller) throw new DomainError('NOT_FOUND')
    const view = await removeCartItem(caller.owner, ctx.params.cartItemId)
    if (caller.guest) setGuestCookie(ctx, caller.guest.token)
    return { data: cartJson(view) }
  }
}
