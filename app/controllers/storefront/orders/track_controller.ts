import type { HttpContext } from '@adonisjs/core/http'
import { hmacKeys } from '#config/crypto'
import { appUrl } from '#config/storefront'
import {
  guestMayRead,
  rememberTrackedOrder,
  trackedMayRead,
} from '#controllers/support/guest_orders'
import { orderPlace, pathsOf } from '#controllers/support/store_pages'
import { DomainError } from '#exceptions/domain_error'
import { isGuestOrder, trackedOrder, verifyOrderLink } from '#modules/orders/queries'
import { shopsActiveJson } from '#transformers/orders/customer_order_transformer'
import { trackedOrderJson } from '#transformers/orders/tracked_order_transformer'

/*
 * The order-tracking pages (docs/08 §2.2; 02 J-07 steps 1 and 2; 01 §4.7; 07 §4.6;
 * R1-S parts 5a and 5b), server-rendered in the storefront layout. None has
 * `auth`: a guest has no account, so the right to read an order is decided here
 * (T-SEC-001). All are personal: `private, no-store`, so no shared cache keeps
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
 *   never reads a guest order, and sign-in forgets both lists. A signed-in
 *   user's miss is the 404 page, whatever the reason: a number that is not an
 *   order, another customer's order, a guest order. With no user signed in, a
 *   miss is 200 with the lookup form (`storefront/track`) and the number filled
 *   in, because a link to `/track/{number}` can be opened in any browser. A
 *   browser whose session lists the number in neither list gets it before the
 *   order is read, so the answer is the same for a guest's order, an account's
 *   and a number that is no order. A listed number that `trackedOrder` does not
 *   find gets it too; nothing does that today, since an order is never deleted and
 *   `orders_guard` keeps its account as it was placed. One exception: a partial
 *   reload of the tracking page (`X-Inertia-Partial-Component`, the read of `chat`
 *   after a chat window) is still the 404 page, which the client drops, so a
 *   background read never puts the form in the page's place. A number of the wrong
 *   shape never reaches this controller: the route's pattern answers 404 for it.
 *   `order`: the order's snapshots, shipment and timeline (`trackedOrderJson`),
 *   never the recipient's name, street, phone or email; `shops_active`
 *   (`shopsActiveJson`), whether each package's shop takes chats, by the shop's slug, for
 *   the Chat button of its package (docs/08 "Chat on these pages"), to the order's account and to a
 *   guest alike and never the shop's status; `seo`: the canonical URL.
 * - `open`, `/track/open/{token}` (R1-S part 5b): the signed link of a guest's
 *   order-placed email (01 §4.7; `orders/domain/order_link.ts`), which opens the
 *   order's tracking page in any browser. Its answers carry the token in their
 *   URL, so each is `private, no-store` and sends no referrer (docs/07 TM-14,
 *   §7.3), as the other token pages do. A signed-in caller gets the 404 page and
 *   nothing is written: an account never reads a guest order (07 §4.6), as with
 *   the lookup. A token that does not verify (a changed number, expiry or
 *   signature, another key's, or past its expiry) or whose number is not a guest
 *   order (`isGuestOrder`: no such order, or an account's) renders the lookup
 *   form with `link_expired`, which says the link has expired or is not valid,
 *   and writes nothing. Otherwise the number joins the session's looked-up
 *   orders (`rememberTrackedOrder`, as a lookup's hit does), so it opens
 *   `/track/{number}` and nothing else (not the order-complete page), and the
 *   answer is a 302 to that page, which takes the token out of the address bar.
 *   The route takes any one segment, so a token of the wrong shape (a link a
 *   mail client mangled) reaches this controller too: `verifyOrderLink` refuses
 *   its shape (`ORDER_LINK_TOKEN_PATTERN`) before any signature or database
 *   work, and the form renders with `link_expired`, with the same headers.
 *
 * An order from a store's own cart is tracked in that store, `/shops/{shopSlug}/track/{orderNumber}`,
 * while the store is open, and any other here (`orderPlace`, store part S3b): once `show` has found
 * the order for its reader, it redirects from one to the other, so the links of the emails and the
 * texts, which name `/track`, lead back into the store. `/shops/{shopSlug}/track` is the same form.
 *
 * `form`, `open` and `show` render the same form page; `link_expired` is true
 * only on `open`'s miss, and `order_number` is set only on `show`'s.
 */

// The lookup form; `linkExpired` when a tracking link did not open the order, `orderNumber` to fill in.
function renderForm(ctx: HttpContext, linkExpired: boolean, orderNumber: string | null) {
  return ctx.inertia.render('storefront/track', {
    seo: { canonical: `${appUrl}${pathsOf(ctx).track()}` },
    link_expired: linkExpired,
    order_number: orderNumber,
  })
}

// `show`'s answer to a browser that does not read the order `number`.
function renderMiss(ctx: HttpContext, number: string) {
  const partial = ctx.request.header('x-inertia-partial-component')
  if (ctx.auth.user || partial === 'storefront/track_order') throw new DomainError('NOT_FOUND')
  return renderForm(ctx, false, number)
}

export default class TrackController {
  form(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    return renderForm(ctx, false, null)
  }

  async open(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    ctx.response.header('Referrer-Policy', 'no-referrer')
    if (ctx.auth.user) throw new DomainError('NOT_FOUND')
    const number = verifyOrderLink(
      hmacKeys.orderLink.release(),
      String(ctx.params.token),
      new Date()
    )
    if (number === null || !(await isGuestOrder(number))) return renderForm(ctx, true, null)
    rememberTrackedOrder(ctx, number)
    return ctx.response.redirect().toPath(`/track/${number}`)
  }

  async show(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    const number = String(ctx.params.orderNumber)
    const user = ctx.auth.user
    const guestMay = guestMayRead(ctx, number) || trackedMayRead(ctx, number)
    if (!user && !guestMay) return renderMiss(ctx, number)
    const order = await trackedOrder(number, {
      customerUserId: user ? String(user.id) : null,
    })
    if (!order) return renderMiss(ctx, number)
    const { here, belongs } = orderPlace(ctx, order.storeSlug)
    if (!here) return ctx.response.redirect().toPath(belongs.track(order.number))
    return ctx.inertia.render('storefront/track_order', {
      order: trackedOrderJson(order),
      shops_active: shopsActiveJson(order),
      seo: { canonical: `${appUrl}${pathsOf(ctx).track(order.number)}` },
    })
  }
}
