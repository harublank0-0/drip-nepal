import type { HttpContext } from '@adonisjs/core/http'
import { errors as limiterErrors } from '@adonisjs/limiter'
import { DomainError } from '#exceptions/domain_error'
import { admit, callerCart, cartShopOf } from '#controllers/support/cart_admission'
import { clearGuestCookie } from '#controllers/support/cart_cookie'
import { closedQuery } from '#controllers/support/cursor'
import { rememberGuestOrder } from '#controllers/support/guest_orders'
import { auditIpHash } from '#modules/audit/actions/record_audit'
import { guestActorScope, guestCarts } from '#modules/cart/queries'
import {
  placeOrder,
  PriceChanged,
  type PlaceOrderCommand,
} from '#modules/checkout/actions/place_order'
import { quoteCheckout } from '#modules/checkout/actions/quote_checkout'
import { keyHoldsAnswer, type IdempotencyScope } from '#modules/platform/idempotency'
import { clientNetwork, rateLimitKey, rateLimiter } from '#modules/platform/rate_limits'
import { assertCheckoutOpen, guestOrdersPerNetworkHour } from '#modules/platform/settings'
import { placedOrderJson } from '#transformers/checkout/placed_order_transformer'
import { quoteJson } from '#transformers/checkout/quote_transformer'
import { idempotencyKey, idempotencyScope, sendIdempotent } from '#controllers/support/http'
import { LOCATION_PIN_MEMBERS } from '#shared/location/pin'
import { assertKnownMembers, assertKnownObjectMembers } from '#validators/support/strict_keys'
import {
  PLACE_ORDER_GUEST_CONTACT_MEMBERS,
  PLACE_ORDER_GUEST_MEMBERS,
  PLACE_ORDER_MEMBERS,
  placeOrderGuestValidator,
  placeOrderValidator,
} from '#validators/checkout/place_order'
import {
  QUOTE_GUEST_ADDRESS_MEMBERS,
  QUOTE_GUEST_CONTACT_MEMBERS,
  QUOTE_GUEST_MEMBERS,
  QUOTE_MEMBERS,
  quoteCheckoutValidator,
  quoteGuestCheckoutValidator,
} from '#validators/checkout/quote_checkout'

// The action's call for both callers: the request's ID and logger, the key kept 72 hours, the stored body.
const run = (ctx: HttpContext, command: PlaceOrderCommand, idempotency: IdempotencyScope) =>
  placeOrder(command, {
    requestId: ctx.request.id() ?? null,
    logger: ctx.logger,
    ipHash: auditIpHash(ctx.request.ip()),
    idempotency: { ...idempotency, ttlHours: 72 },
    present: (placed) => ({ data: placedOrderJson(placed, command.shopId !== null) }),
  })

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
 * `placeOrder` ⚷ (R1-S part 4f-i, the signed-in customer; part 4f-ii, the guest,
 * which is why its route is in the same group and not behind `auth`). The
 * caller's shape is chosen by whether a user is signed in, as the quote's is, and
 * the other shape's members are 422 `unknown_field` (T-SEC-003).
 *
 * A signed-in customer, in this order:
 * 1. The kill switch, as the quote's: 503, before anything else (02 AC-J05-14).
 * 2. The `place_order` limit, 10 a minute per user (06 §9.1, AC-J05-16), charged
 *    on every call before any check, an idempotent replay included, so a refused
 *    call takes its point too. The operation is in `OWN_LIMIT_OPERATIONS`, so
 *    `api_user` never charges it a second time.
 * 3. No query parameter, and the five members of the body only: a price, a
 *    total, `shop_id` or a commission rate is 422 `unknown_field` (T-SEC-003).
 * 4. The `Idempotency-Key` (400 `IDEMPOTENCY_KEY_REQUIRED`), kept 72 hours, with
 *    the fingerprint of the validated body: an omitted, null or blank note is
 *    one request, so a retry replays whichever way it was sent (06 §7.2).
 * 5. The action. A 201 carries `Location` of the new order's `getMyOrder`
 *    (06 §3.7), rebuilt from the stored body on a replay, and a replay carries
 *    `Idempotency-Replayed`.
 *
 * A guest (no user signed in), in this order (06 §9.1, §13.4; 00 A-60):
 * 1. The kill switch (503).
 * 2. The cart's admission, charged as the quote's (`admit(ctx, 'place')`): a token
 *    that names an active cart takes `cart_guest`; one that names none takes
 *    `cart_guest_ip`; no well-formed cookie takes nothing. Unlike the quote's, it
 *    never drops the cookie: the guest's key is scoped by it, so a retry after a
 *    lost 201 must keep it through any refusal (step 7).
 * 3. `place_order_guest`, 10 a minute per client network, charged on every guest
 *    call, an idempotent replay included, as `place_order` is a user's.
 * 4. No query parameter, and the members of a guest's body only (the five of a
 *    user's with `guest` and `address` in place of `address_id`; `guest` takes
 *    `age_confirmed` too), then the validator: `guest.age_confirmed` other than
 *    `true` is 422 `accepted`.
 * 5. The `Idempotency-Key` (400), scoped by the cart cookie (`guestActorScope`,
 *    06 §7.1) and fingerprinted on the validated body, an omitted, null or blank
 *    note, email or landmark being one request. No well-formed cookie has no cart:
 *    409 `CART_CHANGED`, as the quote answers, after the key's 400.
 * 6. `guest_orders`: the cap on the guest orders one client network places in an
 *    hour (the setting `guest_orders_per_network_hour`, 429 `RATE_LIMITED` past
 *    it). It counts placed orders, so one point is consumed right before the
 *    action and given back (`decrement`) when the action throws or answers a
 *    replay, and a refused attempt gives back the point the store counted for it;
 *    a consume-first count is exact under concurrency. A point is given back only
 *    inside the window it was taken from, so a request that spans the window's
 *    end frees nothing in the next one, and a failed give-back is logged and never
 *    replaces the answer. A request whose key already holds an answer
 *    (`keyHoldsAnswer`) is a retry and takes no point, so the retry of an order
 *    placed with the network's last point still answers its 201; one whose key
 *    expired between that read and the claim places an order after all, and
 *    takes its point then.
 * 7. The action. Only a 201 clears the cart cookie, and only when the token names
 *    no active cart any more, read again after the order: a new order converts the
 *    cart it was placed from, the guest's carts in other stores stay theirs, and a
 *    guest who went on shopping after a lost answer keeps the new cart when the
 *    retry replays. Every refusal keeps the cookie, and so does a read that fails.
 *    There is no `Location`, because `getMyOrder` needs a session. Every 201,
 *    a replay's too, puts the order's number in the session's list of guest
 *    orders (`rememberGuestOrder`; R1-S part 4g-i), which lets this browser read
 *    the order-complete page `/checkout/complete/{number}`; a signed-in customer
 *    writes nothing, because the page reads their orders by their account.
 *
 * Both take the member `shop`, a store's slug, and then price or order that store's
 * own cart; without it they mean the marketplace's (01 FR-SHOP-016, store part S2).
 * The key's fingerprint covers it, so a key used for one cart is not a retry for
 * another. A slug that names no shop is a caller without a cart: 409 `CART_CHANGED`.
 *
 * `PriceChanged` is rendered here as the 409 problem with the fresh quote as
 * `quote` (06 §14.4 variant B): transformers stay out of modules (09 §3.4).
 */
// A point is given back only this long before its window ends, so it is never given to the next window.
const CAP_WINDOW_MARGIN_MS = 2000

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
      const quote = await quoteCheckout(
        {
          kind: 'user',
          shopId: await cartShopOf(input.shop),
          userId: String(user.id),
          account: { status: user.status, emailVerified: user.emailVerifiedAt !== null },
          addressId: input.address_id,
        },
        { logger: ctx.logger }
      )
      return { data: quoteJson(quote) }
    }

    assertKnownMembers(body, QUOTE_GUEST_MEMBERS)
    assertKnownObjectMembers(body, 'guest', QUOTE_GUEST_CONTACT_MEMBERS)
    assertKnownObjectMembers(body, 'address', QUOTE_GUEST_ADDRESS_MEMBERS)
    assertKnownObjectMembers(body, 'address.location', LOCATION_PIN_MEMBERS)
    const input = await ctx.request.validateUsing(quoteGuestCheckoutValidator)
    // No well-formed cookie: no cart to price, and nothing was read or charged.
    if (!caller?.guest) {
      throw new DomainError('CART_CHANGED', {
        detail: 'Your cart is empty or has changed. Check it and try again.',
      })
    }
    const shopId = await cartShopOf(input.shop)
    const quote = await quoteCheckout(
      {
        kind: 'guest',
        shopId,
        tokenHash: caller.guest.hash,
        cart: callerCart(caller, shopId).cart,
        place: {
          provinceCode: input.address.province_code,
          districtCode: input.address.district_code,
          localLevelCode: input.address.local_level_code,
          wardNo: input.address.ward_no,
          areaTole: input.address.area_tole,
          location: input.address.location ?? null,
        },
        recipientPhoneE164: input.guest.phone,
      },
      { logger: ctx.logger }
    )
    return { data: quoteJson(quote) }
  }

  // placeOrder ⚷
  async placeOrder(ctx: HttpContext) {
    await assertCheckoutOpen()
    const user = ctx.auth.user
    try {
      if (user) {
        const userId = String(user.id)
        await rateLimiter('place_order').consume(rateLimitKey('place_order', userId))
        closedQuery(ctx, [])
        assertKnownMembers(ctx.request.body(), PLACE_ORDER_MEMBERS)
        const input = await ctx.request.validateUsing(placeOrderValidator)
        const customerNote = input.customer_note ?? null
        const result = await run(
          ctx,
          {
            kind: 'user',
            shopId: await cartShopOf(input.shop),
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
          idempotencyScope(ctx, 'placeOrder', {
            ...input,
            customer_note: customerNote,
            shop: input.shop ?? undefined,
          })
        )
        ctx.response.header('Location', `/api/v1/me/orders/${result.body.data.number}`)
        return sendIdempotent(ctx, result)
      }

      const caller = await admit(ctx, 'place')
      const network = clientNetwork(ctx.request.ip())
      await rateLimiter('place_order_guest').consume(rateLimitKey('place_order_guest', network))
      closedQuery(ctx, [])
      const body = ctx.request.body()
      assertKnownMembers(body, PLACE_ORDER_GUEST_MEMBERS)
      assertKnownObjectMembers(body, 'guest', PLACE_ORDER_GUEST_CONTACT_MEMBERS)
      assertKnownObjectMembers(body, 'address', QUOTE_GUEST_ADDRESS_MEMBERS)
      assertKnownObjectMembers(body, 'address.location', LOCATION_PIN_MEMBERS)
      const input = await ctx.request.validateUsing(placeOrderGuestValidator)
      const customerNote = input.customer_note ?? null
      const email = input.guest.email ?? null
      const streetLandmark = input.address.street_landmark ?? null
      // The key's 400 comes first, as for any caller; then no cookie is no cart, as the quote says.
      if (!caller?.guest) {
        idempotencyKey(ctx)
        throw new DomainError('CART_CHANGED', {
          detail: 'Your cart is empty or has changed. Check it and try again.',
        })
      }
      const idempotency = idempotencyScope(
        ctx,
        'placeOrder',
        {
          ...input,
          guest: { ...input.guest, email },
          address: {
            ...input.address,
            street_landmark: streetLandmark,
            location: input.address.location ?? null,
          },
          customer_note: customerNote,
          shop: input.shop ?? undefined,
        },
        guestActorScope(caller.guest.hash)
      )
      // The key counts placed orders only: a refused attempt took its point too (the store counts
      // past the cap), and a call that does not place a new order gives its point back.
      const cap = rateLimiter('guest_orders', { requests: await guestOrdersPerNetworkHour() })
      const capKey = rateLimitKey('guest_orders', network)
      // Gives one point back, only while the window it came from has time left to run. The
      // limiter rounds `availableIn` up to a second, so the margin is two.
      const giveBack = async (windowEndsAt: number) => {
        if (Date.now() >= windowEndsAt - CAP_WINDOW_MARGIN_MS) return
        try {
          await cap.decrement(capKey)
        } catch (error) {
          ctx.logger.warn(
            { err: error, event: 'checkout.guest_cap_refund_failed' },
            'guest order cap point kept'
          )
        }
      }
      // A key that holds an answer is a retry of a placed order (or a reused key): no point.
      const charged = !(await keyHoldsAnswer(idempotency))
      let windowEndsAt = 0
      if (charged) {
        // Timed from before the call; `availableIn` may still overshoot by under a second.
        const before = Date.now()
        try {
          const taken = await cap.consume(capKey)
          windowEndsAt = before + taken.availableIn * 1000
        } catch (error) {
          if (error instanceof limiterErrors.E_TOO_MANY_REQUESTS) {
            await giveBack(before + error.response.availableIn * 1000)
          }
          throw error
        }
      }
      let placedNew = false
      try {
        const shopId = await cartShopOf(input.shop)
        const result = await run(
          ctx,
          {
            kind: 'guest',
            shopId,
            tokenHash: caller.guest.hash,
            cart: callerCart(caller, shopId).cart,
            contact: { name: input.guest.name, phoneE164: input.guest.phone, email },
            place: {
              provinceCode: input.address.province_code,
              districtCode: input.address.district_code,
              localLevelCode: input.address.local_level_code,
              wardNo: input.address.ward_no,
              areaTole: input.address.area_tole,
              streetLandmark,
              location: input.address.location ?? null,
            },
            paymentMethod: input.payment_method,
            expectedGrandTotalMinor: input.expected_grand_total_minor,
            cartVersion: input.cart_version,
            customerNote,
          },
          idempotency
        )
        placedNew = !result.replayed
        // A key that expired between the read and the claim executed after all: count its order.
        if (placedNew && !charged) {
          try {
            await cap.increment(capKey)
          } catch (error) {
            ctx.logger.warn(
              { err: error, event: 'checkout.guest_cap_count_failed' },
              'guest order left uncounted'
            )
          }
        }
        // The order's own cart is converted; a cart the token names in another store keeps the
        // cookie. Read again, since another tab may have made one after admission read them. The
        // order stands whatever this read does: when it fails the cookie stays, and the next read
        // of the cart drops one that names nothing.
        try {
          const left = await guestCarts(caller.guest.hash)
          if (left.length === 0) clearGuestCookie(ctx)
        } catch (error) {
          ctx.logger.warn(
            { err: error, event: 'checkout.guest_cookie_check_failed' },
            'guest cart cookie kept'
          )
        }
        // The order-complete page lets this session read the order, a replay's too.
        if (result.status === 201) rememberGuestOrder(ctx, result.body.data.number)
        return sendIdempotent(ctx, result)
      } finally {
        if (charged && !placedNew) await giveBack(windowEndsAt)
      }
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
