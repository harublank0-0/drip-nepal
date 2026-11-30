import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { admit } from '#controllers/support/cart_admission'
import { closedQuery } from '#controllers/support/cursor'
import { auditIpHash } from '#modules/audit/actions/record_audit'
import { placeOrder, PriceChanged } from '#modules/checkout/actions/place_order'
import { quoteCheckout } from '#modules/checkout/actions/quote_checkout'
import { rateLimitKey, rateLimiter } from '#modules/platform/rate_limits'
import { assertCheckoutOpen } from '#modules/platform/settings'
import { placedOrderJson } from '#transformers/checkout/placed_order_transformer'
import { quoteJson } from '#transformers/checkout/quote_transformer'
import { idempotencyScope, sendIdempotent } from '#controllers/support/http'
import { assertKnownMembers, assertKnownObjectMembers } from '#validators/support/strict_keys'
import { PLACE_ORDER_MEMBERS, placeOrderValidator } from '#validators/checkout/place_order'
import {
  QUOTE_GUEST_ADDRESS_MEMBERS,
  QUOTE_GUEST_CONTACT_MEMBERS,
  QUOTE_GUEST_MEMBERS,
  QUOTE_MEMBERS,
  quoteCheckoutValidator,
  quoteGuestCheckoutValidator,
} from '#validators/checkout/quote_checkout'

/*
 * Checkout (docs/06 §13.4; 01 FR-CHK-001; R1-S part 4e: `quoteCheckout`; part
 * 4f: `placeOrder`), on a route group without `auth`
 * (start/routes/api_v1/customer.ts): a guest may check out too (01 §4.7), and
 * `silent_auth` has loaded the user when there is one. The answer of
 * `quoteCheckout` is `{ data: quote }` with the quote of
 * app/transformers/checkout/quote_transformer.ts, and carries `private,
 * no-store` like every API answer.
 *
 * `quoteCheckout`, in this order:
 * 1. The kill switch, before any other work: while `checkout_enabled` is false
 *    the answer is 503 `PROVIDER_UNAVAILABLE` with the banner text as `detail`
 *    and no `Retry-After` (06 §5.2; 02 AC-J05-14), whoever calls.
 * 2. The limits, as the cart's (`admit`, 06 §9.1): a signed-in user takes
 *    `api_user` in the API limits middleware, with no guest point; a guest
 *    whose cookie names an active cart takes `cart_guest` on its token; one
 *    whose token names none takes `cart_guest_ip` and gets 409 `CART_CHANGED`;
 *    one without a well-formed cookie has no cart, so admission reads nothing
 *    and takes no point, and the answer is 409 `CART_CHANGED` once the members
 *    have passed step 3 (step 1 and the validator still run for it, and a bad
 *    body is 422 first). The cart that admission found is handed on, so the
 *    action does not read it again. The quote is a read, so it renews no cookie.
 * 3. No query parameter, and the members of the caller's shape only (T-SEC-003):
 *    a signed-in user sends `{ address_id, payment_method }` and never the guest
 *    members, so a user cannot use the guest path to get round the verified
 *    email check (decided 2026-11-29); a guest sends `{ guest, address,
 *    payment_method }` and never `address_id`.
 * 4. The action: the account and address (403 `EMAIL_NOT_VERIFIED`, 404), then
 *    the cart and its prices (docs/09 §3.5: one entry action).
 * The validation comes before the 409 of a missing cart, as `updateCartItem`'s
 * comes before its 404.
 *
 * `placeOrder` ⚷ (R1-S part 4f-i, the signed-in customer; the guest joins in
 * 4f-ii, which is why its route is in the same group and not behind `auth`), in
 * this order:
 * 1. The kill switch, as the quote's: 503, before anything else (02 AC-J05-14).
 * 2. A caller who is not signed in is 401 (`getUserOrFail`).
 * 3. The `place_order` limit, 10 a minute per user (06 §9.1, AC-J05-16), charged
 *    on every call before any check, an idempotent replay included, so a refused
 *    call takes its point too. The operation is in `OWN_LIMIT_OPERATIONS`, so
 *    `api_user` never charges it a second time.
 * 4. No query parameter, and the five members of the body only: a price, a
 *    total, `shop_id` or a commission rate is 422 `unknown_field` (T-SEC-003).
 * 5. The `Idempotency-Key` (400 `IDEMPOTENCY_KEY_REQUIRED`), kept 72 hours, with
 *    the fingerprint of the validated body: an omitted, null or blank note is
 *    one request, so a retry replays whichever way it was sent (06 §7.2).
 * 6. The action. A 201 carries `Location` of the new order's `getMyOrder`
 *    (06 §3.7), rebuilt from the stored body on a replay, and a replay carries
 *    `Idempotency-Replayed`. Its `PriceChanged` is rendered here as the 409
 *    problem with the fresh quote as `quote` (06 §14.4 variant B): transformers
 *    stay out of modules (09 §3.4).
 */
export default class CheckoutController {
  async quoteCheckout(ctx: HttpContext) {
    await assertCheckoutOpen()
    const caller = await admit(ctx, 'read')
    closedQuery(ctx, [])
    const body = ctx.request.body()
    const user = ctx.auth.user
    if (user) {
      assertKnownMembers(body, QUOTE_MEMBERS)
      const input = await ctx.request.validateUsing(quoteCheckoutValidator)
      const quote = await quoteCheckout({
        kind: 'user',
        userId: String(user.id),
        account: { status: user.status, emailVerified: user.emailVerifiedAt !== null },
        addressId: input.address_id,
      })
      return { data: quoteJson(quote) }
    }

    assertKnownMembers(body, QUOTE_GUEST_MEMBERS)
    assertKnownObjectMembers(body, 'guest', QUOTE_GUEST_CONTACT_MEMBERS)
    assertKnownObjectMembers(body, 'address', QUOTE_GUEST_ADDRESS_MEMBERS)
    const input = await ctx.request.validateUsing(quoteGuestCheckoutValidator)
    // No well-formed cookie: no cart to price, and nothing was read or charged.
    if (!caller?.guest) {
      throw new DomainError('CART_CHANGED', {
        detail: 'Your cart is empty or has changed. Check it and try again.',
      })
    }
    const quote = await quoteCheckout({
      kind: 'guest',
      tokenHash: caller.guest.hash,
      cart: caller.cart,
      place: {
        provinceCode: input.address.province_code,
        districtCode: input.address.district_code,
        localLevelCode: input.address.local_level_code,
        wardNo: input.address.ward_no,
      },
      recipientPhoneE164: input.guest.phone,
    })
    return { data: quoteJson(quote) }
  }

  // placeOrder ⚷
  async placeOrder(ctx: HttpContext) {
    await assertCheckoutOpen()
    const user = ctx.auth.getUserOrFail()
    const userId = String(user.id)
    await rateLimiter('place_order').consume(rateLimitKey('place_order', userId))
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), PLACE_ORDER_MEMBERS)
    const input = await ctx.request.validateUsing(placeOrderValidator)
    const customerNote = input.customer_note ?? null
    try {
      const result = await placeOrder(
        {
          userId,
          account: {
            status: user.status,
            emailVerified: user.emailVerifiedAt !== null,
            hasPhone: user.phoneEnc !== null,
            email: user.email,
          },
          addressId: input.address_id,
          paymentMethod: input.payment_method,
          expectedGrandTotalMinor: input.expected_grand_total_minor,
          cartVersion: input.cart_version,
          customerNote,
        },
        {
          requestId: ctx.request.id() ?? null,
          ipHash: auditIpHash(ctx.request.ip()),
          idempotency: {
            ...idempotencyScope(ctx, 'placeOrder', { ...input, customer_note: customerNote }),
            ttlHours: 72,
          },
          present: (placed) => ({ data: placedOrderJson(placed) }),
        }
      )
      ctx.response.header('Location', `/api/v1/me/orders/${result.body.data.number}`)
      return sendIdempotent(ctx, result)
    } catch (error) {
      if (error instanceof PriceChanged) {
        throw new DomainError('PRICE_CHANGED', {
          detail: error.options.detail,
          extensions: { quote: quoteJson(error.quote) },
        })
      }
      throw error
    }
  }
}
