import type { HttpContext } from '@adonisjs/core/http'
import { closedQuery } from '#controllers/support/cursor'
import { rememberTrackedOrder } from '#controllers/support/guest_orders'
import { DomainError } from '#exceptions/domain_error'
import { guestOrderNumberByPhone } from '#modules/orders/queries'
import { clientNetwork, rateLimitKey, rateLimiter } from '#modules/platform/rate_limits'
import { LOOKUP_ORDER_MEMBERS, lookupOrderValidator } from '#validators/orders/lookup_order'
import { assertKnownMembers } from '#validators/support/strict_keys'

// The one answer to every lookup that finds nothing; it says nothing about which part was wrong.
const LOOKUP_MISS_DETAIL = "We couldn't find an order with that number and mobile number."

/*
 * `lookupOrder` (name proposed; `POST /api/v1/orders/lookup`; 01 §4.7, 07 §4.6;
 * 02 J-07 steps 1 and 2; R1-S part 5a), on a route group without `auth`
 * (start/routes/api_v1/customer.ts): a guest has no account, so the buyer proves
 * the order is theirs with its number and the mobile number given at checkout, which
 * order numbers alone cannot do because they can be guessed. CSRF applies, and
 * `silent_auth` has loaded the user when there is one. It works whatever
 * `checkout_enabled` says: tracking is not checkout.
 *
 * In this order:
 * 1. `order_lookup`, 30 an hour per client network (06 §9.1, [Assumption]),
 *    charged first, before the body is looked at, so even malformed calls
 *    count; the operation is in `OWN_LIMIT_OPERATIONS`, so `api_user` never
 *    charges a signed-in caller a second time.
 * 2. No query parameter, and the two members of the body only (T-SEC-003), then
 *    the validator (`order_number` normalised, `phone` in E.164): a malformed
 *    body is 422 as usual.
 * 3. `order_lookup_number_ip`, 5 an hour per normalised number from one client
 *    network, then `order_lookup_number`, 20 an hour per number from any
 *    network, the backstop, both charged before anything is read, so nobody can
 *    try phone numbers against a number they know, and nobody can lock the real
 *    buyer out of the lookup with fewer than four networks in one hour (product
 *    owner, 2026-12-01). A network past its own 5 takes no backstop point.
 *    Nothing is refunded: a hit costs a point as a miss does. Every limiter
 *    answers 429 `RATE_LIMITED` with `Retry-After`.
 * 4. The read (`guestOrderNumberByPhone`): the order with this number, no
 *    account and the blind index of this phone, computed on every call before
 *    the read, so a miss and a hit cost the same.
 * 5. A hit puts the number in the session's list of looked-up orders,
 *    `tracked_orders` (`rememberTrackedOrder`), which lets this browser read
 *    `/track/{number}` and nothing else, and answers 200
 *    `{ data: { number, url } }`. It never writes `guest_orders`, the list of
 *    the orders this browser placed (`placeOrder`'s): a lookup does not open the
 *    order-complete page `/checkout/complete/{number}` or the checkout page's
 *    recovery, and it never pushes a placed order off that list. Every
 *    miss answers the same 404 `NOT_FOUND`, with one `detail` and nothing else
 *    that varies but the request ID: an unknown number, a wrong phone, an
 *    account's order (even with its recipient's phone).
 *
 * A signed-in caller never reads a guest order (07 §4.6: the tracking page reads
 * `customer_user_id = :user` for them), so a lookup made while signed in is
 * answered as a miss, after the same work, instead of with a link that would be
 * a 404 page.
 */
export default class OrderLookupController {
  // lookupOrder
  async lookupOrder(ctx: HttpContext) {
    await rateLimiter('order_lookup').consume(
      rateLimitKey('order_lookup', clientNetwork(ctx.request.ip()))
    )
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), LOOKUP_ORDER_MEMBERS)
    const input = await ctx.request.validateUsing(lookupOrderValidator)
    await rateLimiter('order_lookup_number_ip').consume(
      rateLimitKey('order_lookup_number_ip', input.order_number, clientNetwork(ctx.request.ip()))
    )
    await rateLimiter('order_lookup_number').consume(
      rateLimitKey('order_lookup_number', input.order_number)
    )
    const number = await guestOrderNumberByPhone(input.order_number, input.phone)
    if (number === null || ctx.auth.user) {
      throw new DomainError('NOT_FOUND', { detail: LOOKUP_MISS_DETAIL })
    }
    rememberTrackedOrder(ctx, number)
    return { data: { number, url: `/track/${number}` } }
  }
}
