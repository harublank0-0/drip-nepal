import type { HttpContext } from '@adonisjs/core/http'
import { appUrl } from '#config/storefront'
import { guestMayRead } from '#controllers/support/guest_orders'
import { orderPlace, pathsOf } from '#controllers/support/store_pages'
import { DomainError } from '#exceptions/domain_error'
import { orderConfirmation } from '#modules/orders/queries'
import { orderConfirmationJson } from '#transformers/checkout/order_confirmation_transformer'

/*
 * The order-complete page `/checkout/complete/{orderNumber}` (docs/08 §2.2, §3.1;
 * 02 J-05, AC-J05-01; 01 AC-FR-CHK-004-4; 06 §13.4 `placeOrder`'s `next_action`;
 * 07 §4.6; R1-S part 4g-i), server-rendered in the storefront layout, the page
 * `placeOrder` sends the customer to. It has no `auth`: a guest has no account,
 * so the right to read an order is decided here (T-SEC-001).
 *
 * - A signed-in customer reads their own orders, found by their account. A guest
 *   reads an order only when this session placed it (`guestMayRead`, the list
 *   `placeOrder` keeps in the session), and only among the orders with no
 *   account; a signed-in user never reads a guest order, and sign-in forgets the
 *   list.
 * - Every miss is the 404 page, whatever the reason: a number that is not an
 *   order, another customer's order, a guest session that does not list the
 *   number, an account opening a guest order. A guest who may not read the
 *   number gets the answer before the order is read, so the page cannot tell a
 *   real number from an unknown one. A number of the wrong shape never reaches
 *   this controller: the route's pattern answers 404 for it.
 * - `order`: what the customer placed, from the order's snapshots
 *   (`orderConfirmationJson`); `seo`: the page is `noindex` (the header of
 *   `security_headers_middleware`, which covers `/checkout`, and the tag).
 * - An order from a store's own cart is shown in that store, `/shops/{shopSlug}/checkout/complete/
 *   {orderNumber}`, while the store is open, and any other here: a caller who may read the order is
 *   redirected from one to the other (`orderPlace`, store part S3b).
 * - The page is personal: `private, no-store`, so no shared cache keeps one
 *   customer's order for the next. `/checkout` is an encrypted-history surface
 *   (`config/inertia.ts`), so a signed-in customer's page is not restored from
 *   history after sign-out.
 */
export default class CheckoutCompleteController {
  async show(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    const number = String(ctx.params.orderNumber)
    const user = ctx.auth.user
    if (!user && !guestMayRead(ctx, number)) throw new DomainError('NOT_FOUND')
    const order = await orderConfirmation(number, {
      customerUserId: user ? String(user.id) : null,
    })
    if (!order) throw new DomainError('NOT_FOUND')
    const { here, belongs } = orderPlace(ctx, order.storeSlug)
    if (!here) return ctx.response.redirect().toPath(belongs.complete(order.number))
    return ctx.inertia.render('storefront/checkout_complete', {
      order: orderConfirmationJson(order),
      seo: { canonical: `${appUrl}${pathsOf(ctx).complete(order.number)}` },
    })
  }
}
