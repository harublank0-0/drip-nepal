import type { HttpContext } from '@adonisjs/core/http'
import {
  clearGuestCookie,
  freshGuestToken,
  readGuestToken,
  type GuestToken,
} from '#controllers/support/cart_cookie'
import { activeCart, type ActiveCart, type CartOwner } from '#modules/cart/queries'
import {
  clientNetwork,
  rateLimitKey,
  rateLimiter,
  type RateLimitName,
} from '#modules/platform/rate_limits'

/*
 * Who is calling a cart or checkout operation, and what the call is charged
 * (docs/06 §9.1; R1-S parts 4a and 4e). One rule for `CartController` and
 * `CheckoutController`, so a guest's cart calls and a guest's `quoteCheckout`
 * are limited alike. The full rule, with the limits, is the header of
 * app/controllers/api/v1/customer/cart/cart_controller.ts; in short:
 *
 * - A signed-in user's cart is found by `user_id`, a guest cookie they still
 *   hold is ignored, and they take no guest point. Their `addCartItem` takes
 *   `cart_add` on the user ID; every other call takes `api_user`, which the
 *   API limits middleware charges.
 * - A guest whose well-formed cookie names an active cart takes `cart_guest`
 *   (`cart_add` for an add) on the hex of the token hash. One whose token names
 *   none (made up, or its cart is gone) takes `cart_guest_ip` on the client
 *   network, so a new random token is never a new bucket, and a read drops
 *   the cookie so the next one is the free path. One without a well-formed
 *   cookie has no cart: an add takes `cart_guest_ip`, makes a token and sets the
 *   cookie once it succeeds; a read (`null`) reads nothing and takes no point.
 *
 * `admit` charges first thing, before the query, the members and the
 * validator, so a refused call takes its point. `read` is every call but the
 * add: `getCart`, `updateCartItem`, `removeCartItem` and `quoteCheckout`.
 */

/*
 * `guest` is the token a successful guest write renews the cookie with; null for a signed-in user.
 * `cart` is what the admission read for a guest's token (null: it names no active cart); undefined
 * when it read nothing (a signed-in user, a fresh token), so a caller that reads the cart next can
 * pass it on instead of finding it again.
 */
export type Caller = { owner: CartOwner; guest: GuestToken | null; cart?: ActiveCart | null }

const charge = (name: RateLimitName, key: string) =>
  rateLimiter(name).consume(rateLimitKey(name, key))

/*
 * `add` is `addCartItem`, which always has a caller, a guest with a fresh token
 * when there is no cookie; `read` is the other calls, which have none for a
 * guest without a well-formed cookie (null: no cart, nothing to read, no
 * charge).
 */
/*
 * `place` is a guest's `placeOrder` (R1-S part 4f-ii): charged as `read`, but it
 * never drops the cookie. The guest's idempotency key is scoped by the cookie,
 * so a retry after a lost 201, whose cart is converted by now, must keep it even
 * when this request is refused (a limit, a 5xx); `placeOrder` drops it only with
 * a 201.
 */
export async function admit(ctx: HttpContext, call: 'add'): Promise<Caller>
export async function admit(ctx: HttpContext, call: 'read' | 'place'): Promise<Caller | null>
export async function admit(
  ctx: HttpContext,
  call: 'add' | 'read' | 'place'
): Promise<Caller | null> {
  const user = ctx.auth.user
  if (user) {
    const userId = String(user.id)
    if (call === 'add') await charge('cart_add', userId)
    return { owner: { kind: 'user', userId }, guest: null }
  }
  const network = () => clientNetwork(ctx.request.ip())
  const held = readGuestToken(ctx)
  if (!held) {
    if (call !== 'add') return null
    await charge('cart_guest_ip', network())
    const guest = freshGuestToken()
    return { owner: { kind: 'guest', tokenHash: guest.hash }, guest }
  }
  const owner: CartOwner = { kind: 'guest', tokenHash: held.hash }
  const cart = await activeCart(owner)
  if (cart) {
    await charge(call === 'add' ? 'cart_add' : 'cart_guest', held.hash.toString('hex'))
  } else {
    await charge('cart_guest_ip', network())
    // An old or made-up token: a read drops it, so the next read takes the free no-cookie path.
    if (call === 'read') clearGuestCookie(ctx)
  }
  return { owner, guest: held, cart }
}
