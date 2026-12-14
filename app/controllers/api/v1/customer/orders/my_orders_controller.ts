import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { closedQuery, listRequest } from '#controllers/support/cursor'
import { idempotencyScope, sendIdempotent } from '#controllers/support/http'
import { cancelShopOrderByCustomer } from '#modules/orders/actions/cancel_shop_order'
import {
  CANCEL_MY_ORDER_MEMBERS,
  cancelMyShopOrderValidator,
} from '#validators/orders/cancel_shop_order'
import { assertKnownMembers } from '#validators/support/strict_keys'
import { customerOrder, myOrders } from '#modules/orders/queries'
import { customerOrderJson, myOrderJson } from '#transformers/orders/customer_order_transformer'

/*
 * The signed-in customer's orders (docs/06 §13.4, §14.5; 02 J-07 steps 1 and 2;
 * 01 FR-ORD-001; R1-S part 5c), behind `auth`: a guest gets 401. Routes in
 * start/routes/api_v1/customer.ts, named by their operationIds; each call is
 * charged to `api_user` (06 §9.1) by the API limits middleware. Both read with the
 * caller's ID in the query (07 §4.6), so another customer's order is never read:
 * it is missing from the list and the same 404 as an unknown number in the detail
 * (T-SEC-002). The account's order pages read the same queries and transformer
 * (app/controllers/account/orders/orders_controller.ts), so the two cannot drift.
 *
 * - `listMyOrders`: a cursor list, newest first by `(placed_at, id)` (06 §6.2, the
 *   sort `placed_desc`; `orders_customer_list_idx`), with `cursor` and `limit`
 *   only (default 25, 1 to 100); any other parameter, a bad `limit` or a foreign
 *   cursor is 400 `INVALID_QUERY_PARAMETER` (06 §6.3). Each item is `myOrderJson`.
 * - `getMyOrder`: one order by its number (any case, the router upper-cases it,
 *   06 §3.1), as `customerOrderJson`; no query parameter.
 */
export default class MyOrdersController {
  async listMyOrders(ctx: HttpContext) {
    const list = listRequest(ctx, {
      sort: 'placed_desc',
      keyKind: 'timestamp',
      parameters: [],
      filters: {},
    })
    const result = await myOrders({
      customerUserId: ctx.auth.getUserOrFail().id,
      limit: list.limit,
      seek: list.seek,
    })
    return { data: result.items.map(myOrderJson), meta: list.meta(result.last) }
  }

  // cancelMyShopOrder ⚷: the order as `getMyOrder` answers it, after the cancellation.
  async cancelMyShopOrder(ctx: HttpContext) {
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), CANCEL_MY_ORDER_MEMBERS)
    const input = await ctx.request.validateUsing(cancelMyShopOrderValidator)
    const userId = ctx.auth.getUserOrFail().id
    const number: string = ctx.params.orderNumber
    const result = await cancelShopOrderByCustomer(
      {
        orderNumber: number,
        shopOrderNumber: ctx.params.shopOrderNumber,
        customerUserId: userId,
        reason: input.reason,
      },
      {
        requestId: ctx.request.id() ?? null,
        idempotency: idempotencyScope(ctx, 'cancelMyShopOrder', input),
        present: async (trx) => ({
          data: customerOrderJson((await customerOrder(number, userId, { client: trx }))!),
        }),
      }
    )
    return sendIdempotent(ctx, result)
  }

  async getMyOrder(ctx: HttpContext) {
    closedQuery(ctx, [])
    const number: string = ctx.params.orderNumber
    const order = await customerOrder(number, ctx.auth.getUserOrFail().id)
    if (!order) throw new DomainError('NOT_FOUND')
    return { data: customerOrderJson(order) }
  }
}
