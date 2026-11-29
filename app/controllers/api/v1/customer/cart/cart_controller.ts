import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { closedQuery } from '#controllers/support/cursor'
import {
  freshGuestToken,
  readGuestToken,
  setGuestCookie,
  type GuestToken,
} from '#controllers/support/cart_cookie'
import { addCartItem } from '#modules/cart/actions/add_cart_item'
import { removeCartItem } from '#modules/cart/actions/remove_cart_item'
import { updateCartItem } from '#modules/cart/actions/update_cart_item'
import { activeCart, cartView, emptyCartView, type CartOwner } from '#modules/cart/queries'
import { clientNetwork, rateLimitKey, rateLimiter } from '#modules/platform/rate_limits'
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
 * Limits (06 §9.1), all charged here, first thing, before the query, the
 * members and the validator, so a refused call takes its point: the API
 * limits middleware charges a guest's cart calls nothing.
 * - `addCartItem` takes `cart_add` (60 a minute), keyed on the user or, for
 *   a guest, on the hex of the token hash (that of the token the write would
 *   use when there is no valid cookie yet). A guest whose token has no active
 *   cart, which is the one add that makes a cart, also takes `cart_create_ip`
 *   (60 a minute) on the client network, decided by a plain read before the
 *   transaction (a race may charge twice).
 * - A guest's `getCart`, `updateCartItem` and `removeCartItem` with a
 *   well-formed cookie take `cart_guest` (300 a minute) on the token's key;
 *   without one they read nothing (the empty cart, or 404), so they are not
 *   charged.
 * - A signed-in user's `getCart`, `updateCartItem` and `removeCartItem` take
 *   `api_user` in the middleware, and never `cart_guest` or `cart_create_ip`.
 * Every write refuses any query parameter and unknown members (T-SEC-003).
 * Routes are named by their operationIds; `:cartItemId` must look like a
 * UUID, or the route does not match and the request answers 404.
 *
 * - `getCart`: the cart, with `version` 0 and no lines when there is none.
 * - `addCartItem`: 200 with the cart, `quantity_capped` in its notices when
 *   the add took an existing line to 10.
 * - `updateCartItem`: 200 with the cart.
 * - `removeCartItem`: 200 with the cart (06 §13.4), not 204.
 */
export default class CartController {
  async getCart(ctx: HttpContext) {
    const caller = callerOf(ctx)
    await chargeGuest(caller)
    closedQuery(ctx, [])
    return { data: cartJson(caller ? await cartView(caller.owner) : emptyCartView()) }
  }

  async addCartItem(ctx: HttpContext) {
    const caller = callerOf(ctx) ?? newGuest()
    const limitKey =
      caller.owner.kind === 'user' ? caller.owner.userId : caller.owner.tokenHash.toString('hex')
    await rateLimiter('cart_add').consume(rateLimitKey('cart_add', limitKey))
    // A guest with no active cart for the token makes one with this add: a point per network.
    if (caller.guest && !(await activeCart(caller.owner))) {
      const network = clientNetwork(ctx.request.ip())
      await rateLimiter('cart_create_ip').consume(rateLimitKey('cart_create_ip', network))
    }
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), ADD_CART_ITEM_MEMBERS)
    const input = await ctx.request.validateUsing(addCartItemValidator)
    const view = await addCartItem(caller.owner, {
      variantId: input.variant_id,
      quantity: input.quantity,
    })
    if (caller.guest) setGuestCookie(ctx, caller.guest.token)
    return { data: cartJson(view) }
  }

  async updateCartItem(ctx: HttpContext) {
    const caller = callerOf(ctx)
    await chargeGuest(caller)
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
    const caller = callerOf(ctx)
    await chargeGuest(caller)
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), [])
    if (!caller) throw new DomainError('NOT_FOUND')
    const view = await removeCartItem(caller.owner, ctx.params.cartItemId)
    if (caller.guest) setGuestCookie(ctx, caller.guest.token)
    return { data: cartJson(view) }
  }
}

type Caller = { owner: CartOwner; guest: GuestToken | null }

/*
 * The cart owner of a request: the signed-in user, else the guest holding a
 * well-formed cookie; null for a guest without one, who has no cart. `guest`
 * is the token a successful write renews the cookie with.
 */
function callerOf(ctx: HttpContext): Caller | null {
  const user = ctx.auth.user
  if (user) return { owner: { kind: 'user', userId: String(user.id) }, guest: null }
  const guest = readGuestToken(ctx)
  return guest ? { owner: { kind: 'guest', tokenHash: guest.hash }, guest } : null
}

// A guest's call with a cart cookie takes a `cart_guest` point on the token's key; a user's takes none here.
async function chargeGuest(caller: Caller | null) {
  if (!caller?.guest) return
  await rateLimiter('cart_guest').consume(
    rateLimitKey('cart_guest', caller.guest.hash.toString('hex'))
  )
}

// A guest with no valid cookie yet, as a first `addCartItem` meets them: a token for the cart it creates.
function newGuest(): Caller {
  const guest = freshGuestToken()
  return { owner: { kind: 'guest', tokenHash: guest.hash }, guest }
}
