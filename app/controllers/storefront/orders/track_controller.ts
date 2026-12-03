import type { HttpContext } from '@adonisjs/core/http'
import { appUrl } from '#config/storefront'
import { guestMayRead, trackedMayRead } from '#controllers/support/guest_orders'
import { DomainError } from '#exceptions/domain_error'
import { trackedOrder } from '#modules/orders/queries'
import { trackedOrderJson } from '#transformers/orders/tracked_order_transformer'

/*
 * The order-tracking pages (docs/08 §2.2; 02 J-07 steps 1 and 2; 01 §4.7; 07 §4.6;
 * R1-S part 5a), server-rendered in the storefront layout. Neither has `auth`: a
 * guest has no account, so the right to read an order is decided here
 * (T-SEC-001). Both are personal: `private, no-store`, so no shared cache keeps
 * one customer's order for the next; `noindex` (the header of
 * `security_headers_middleware`, which covers `/track`, and the tag); and
 * `/track` is an encrypted-history surface (`config/inertia.ts`), so a signed-in
 * customer's page is not restored from history after sign-out.
 *
 * - `form`, `/track`: the lookup form of `lookupOrder` (06 §13.4), which finds an
 *   order from its number and the mobile number given at checkout. It reads
 *   nothing and sets nothing.
 * - `show`, `/track/{orderNumber}`: where the order is (`trackedOrder`: what the
 *   order-complete page shows, plus each shop order's status and shipment and the
 *   customer-visible timeline), the same rule as the order-complete page. A
 *   signed-in customer reads their own orders, found by their account. A guest
 *   reads an order only when this session holds the number in one of its two
 *   lists (`guest_orders.ts`): `guest_orders`, the orders it placed
 *   (`placeOrder`, `guestMayRead`), or `tracked_orders`, the orders it looked up
 *   (`lookupOrder`, `trackedMayRead`), and only among the orders with no account.
 *   This page is the only one that reads `tracked_orders`: the order-complete
 *   page and the checkout recovery read `guest_orders` alone. A signed-in user
 *   never reads a guest order, and sign-in forgets both lists. Every miss is the
 *   404 page, whatever the reason: a number that is not an order, another
 *   customer's order, a guest session that lists the number in neither list, an
 *   account opening a guest order. A guest who may not read the number gets the
 *   answer before the order is read, so the page cannot tell a real number from
 *   an unknown one. A number of the wrong shape never reaches this controller:
 *   the route's pattern answers 404 for it.
 *   `order`: the order's snapshots, shipment and timeline (`trackedOrderJson`),
 *   never the recipient's name, street, phone or email; `seo`: the canonical URL.
 */
export default class TrackController {
  form(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    return ctx.inertia.render('storefront/track', {
      seo: { canonical: `${appUrl}/track` },
    })
  }

  async show(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    const number = String(ctx.params.orderNumber)
    const user = ctx.auth.user
    const guestMay = guestMayRead(ctx, number) || trackedMayRead(ctx, number)
    if (!user && !guestMay) throw new DomainError('NOT_FOUND')
    const order = await trackedOrder(number, {
      customerUserId: user ? String(user.id) : null,
    })
    if (!order) throw new DomainError('NOT_FOUND')
    return ctx.inertia.render('storefront/track_order', {
      order: trackedOrderJson(order),
      seo: { canonical: `${appUrl}/track/${order.number}` },
    })
  }
}
