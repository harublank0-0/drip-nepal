import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { logisticsSettings } from '#modules/logistics/queries'
import { sellerShopOrderView } from '#modules/orders/queries'
import {
  assertShopGate,
  assertShopPermission,
  shopGateAllows,
  shopMay,
} from '#modules/shops/permissions'
import { settingsJson } from '#transformers/courier_transformer'
import { shopOrderSellerJson } from '#transformers/seller/shop_order_seller_transformer'
import { pathWithoutRefused } from '#controllers/support/cursor'
import { newestShopOrderComments } from '#controllers/support/shop_order_comments'
import {
  shopOrderListQuery,
  shopOrderTable,
  type ShopOrderListQuery,
} from '#controllers/support/shop_order_list'

/*
 * The seller's order pages of docs/08 §2.5 ("Orders list, order detail"; 02 J-12
 * steps 2 and 3; R1-S part 6a), behind `auth` then `seller_context` (T-SEC-005),
 * rendered in the browser in the seller layout with encrypted history (docs/07
 * §3.11), never stored (`private, no-store`): each holds personal data. GET only
 * (ADR-0004); the actions on an order are JSON writes from the page (R1-S parts 6b
 * and 6c-ii), and fulfilment comes with part 6d. Each page is gated as
 * the operation that serves it (docs/07 §4.5 "Page routes": `shop.orders.view` and
 * the `orders_view` gate) and reads what that operation reads, with the same query
 * and transformer (06 §2.1, docs/09 §3.9; app/controllers/api/v1/seller/orders/
 * shop_orders_controller.ts), so a prop and an answer cannot drift:
 *
 * - `index`, `/orders` (`seller/orders`): one cursor page of `listShopOrders`
 *   (`orders`: `items` and `meta`) and the filters the server read from the URL
 *   (`filters`: `status`, `from`, `to`, `late`, `parcel`, `cod_missing`,
 *   `sold`, `channel`, `q` and the `sort` in
 *   force), with the
 *   operation's own parameters (08 §7.2 "URL is the state"), so a cursor of one
 *   works on the other. A parameter the list refuses is dropped by a redirect to
 *   the page without it.
 * - `show`, `/orders/{shopOrderNumber}` (`seller/order`): `getShopOrder`'s answer as
 *   the `order` prop, the recipient unmasked only as 07 §5.2 allows, and the newest
 *   comments on it, as `listShopOrderComments` answers them, as `comments`; and, for a member
 *   with `shop.orders.process` while the `orders_process` gate is open, the
 *   `courier_settings` prop (the mode and whether booking is on, what
 *   `getCourierBookingOptions` answers as `settings`), from which the page offers a
 *   courier booking (R1-S part 6c-ii). Another shop's
 *   number, an unknown one and one that never reached `awaiting_acceptance` are the
 *   404 page with no data in its props (T-SEC-001); a segment that is not a shop
 *   order's number never reaches this controller (the route's pattern).
 *
 * Routes in start/routes/seller.ts.
 */
export default class OrdersController {
  async index(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    assertShopPermission(ctx.shop, 'shop.orders.view')
    assertShopGate(ctx.shop, 'orders_view')
    let query: ShopOrderListQuery
    try {
      query = shopOrderListQuery(ctx)
    } catch (error) {
      const path = pathWithoutRefused(ctx, error)
      if (path === null) throw error
      return ctx.response.redirect().toPath(path)
    }
    return ctx.inertia.render('seller/orders', {
      orders: await shopOrderTable(ctx.shop.id, query, { now: new Date(), logger: ctx.logger }),
      filters: {
        status: query.status ?? null,
        from: query.from ?? null,
        to: query.to ?? null,
        late: query.late ?? null,
        parcel: query.parcel ?? null,
        cod_missing: query.codMissing,
        sold: query.sold,
        channel: query.channel ?? null,
        q: query.q ?? null,
        sort: query.sort,
        limit: query.list.limit,
      },
    })
  }

  async show(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    assertShopPermission(ctx.shop, 'shop.orders.view')
    assertShopGate(ctx.shop, 'orders_view')
    const number = String(ctx.params.shopOrderNumber)
    const shopOrder = await sellerShopOrderView(ctx.shop.id, number)
    if (!shopOrder) throw new DomainError('NOT_FOUND')
    const order = shopOrderSellerJson(
      shopOrder,
      { mayViewContact: shopMay(ctx.shop.actor, 'shop.customer_contact.view') },
      new Date(),
      { logger: ctx.logger }
    )
    // Read alone when the page asks for new comments by itself.
    const comments = () => newestShopOrderComments(ctx, shopOrder.number)
    // The courier settings, what `getCourierBookingOptions` answers as `settings`, only for a
    // member who may book (R1-S part 6c-ii): the page offers the booking from them.
    if (
      shopMay(ctx.shop.actor, 'shop.orders.process') &&
      shopGateAllows(ctx.shop, 'orders_process')
    ) {
      const settings = await logisticsSettings(ctx.shop.id)
      const { fulfillment_mode: mode, is_enabled: enabled } = settingsJson(settings)
      return ctx.inertia.render('seller/order', {
        order,
        comments,
        courier_settings: { fulfillment_mode: mode, is_enabled: enabled },
      })
    }
    return ctx.inertia.render('seller/order', { order, comments })
  }
}
