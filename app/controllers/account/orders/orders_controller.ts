import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { listRequest, pathWithoutRefused, type ListRequest } from '#controllers/support/cursor'
import { customerOrder, myOrders } from '#modules/orders/queries'
import {
  customerOrderJson,
  myOrderJson,
  shopsActiveJson,
} from '#transformers/orders/customer_order_transformer'

/*
 * The account's order pages (docs/08 §2.4 `/account/orders` and
 * `/account/orders/{orderNumber}`; 02 J-07 steps 1 and 2; 01 FR-ORD-001; R1-S part
 * 5c), behind `auth`, rendered in the browser in the account layout (ADR-0003,
 * config/inertia.ts) with encrypted history (docs/07 §3.11). GET only (ADR-0004):
 * nothing here writes, since cancellation, support cases and payment retry come
 * with their milestones. Routes in start/routes/account.ts. Each page reads what
 * its JSON operation reads, with the same query and transformer (06 §2.1, docs/09
 * §3.9), so a prop and an answer cannot drift. Each answer holds personal data,
 * so it is never stored (`private, no-store`, docs/07 §3.11, docs/03 §12.5).
 *
 * - `index`, `/account/orders`: one cursor page of `listMyOrders` (`orders`, each
 *   `myOrderJson`, newest first) and the cursor of the next page (`next_cursor`,
 *   null on the last), with the operation's own parameters (`cursor`, `limit`;
 *   06 §6.3) and its sort, so a cursor of one works on the other. A parameter the
 *   list refuses is dropped by a redirect to the same page without it (08 §7.2),
 *   as on the seller lists.
 * - `show`, `/account/orders/{orderNumber}`: `getMyOrder`'s answer as the `order`
 *   prop (`customerOrderJson`: the address snapshot of the caller's own order,
 *   with the phone masked, each package's status, lines, shipment, cash to pay,
 *   late flag and timeline). The order is read with the caller's ID in the query
 *   (07 §4.6), so another customer's order, a guest order and an unknown number
 *   are the same 404 page, with no data in its props (T-SEC-002). A number of the
 *   wrong shape never reaches this controller: the route's pattern answers 404.
 *   A signed-out visit is sent to `/login` with the page as `return_to` (`auth`),
 *   which is where the account's order-placed email links. The page's second prop,
 *   `shops_active` (`shopsActiveJson`), says whether each package's shop takes chats,
 *   for the Chat button (docs/08 "Chat from the order page", `T-UI-072`); it is a
 *   boolean, never the shop's status, which a customer may not learn (docs/07 §4.4).
 *   It comes from the same read, and `order` stays exactly the operation's answer.
 */
export default class OrdersController {
  async index(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    let list: ListRequest
    try {
      list = listRequest(ctx, {
        sort: 'placed_desc',
        keyKind: 'timestamp',
        parameters: [],
        filters: {},
      })
    } catch (error) {
      const path = pathWithoutRefused(ctx, error)
      if (path === null) throw error
      return ctx.response.redirect().toPath(path)
    }
    const result = await myOrders({
      customerUserId: ctx.auth.getUserOrFail().id,
      limit: list.limit,
      seek: list.seek,
    })
    const meta = list.meta(result.last)
    return ctx.inertia.render('account/orders', {
      orders: result.items.map(myOrderJson),
      next_cursor: meta.next_cursor,
    })
  }

  async show(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    const number = String(ctx.params.orderNumber)
    const order = await customerOrder(number, ctx.auth.getUserOrFail().id)
    if (!order) throw new DomainError('NOT_FOUND')
    return ctx.inertia.render('account/order', {
      order: customerOrderJson(order),
      shops_active: shopsActiveJson(order),
    })
  }
}
