import { createHash } from 'node:crypto'
import type { HttpContext } from '@adonisjs/core/http'
import { closedQuery } from '#controllers/support/cursor'
import { guestMayRead, trackedMayRead } from '#controllers/support/guest_orders'
import { idempotencyScope, sendIdempotent } from '#controllers/support/http'
import { DomainError } from '#exceptions/domain_error'
import { cancelShopOrderByCustomer } from '#modules/orders/actions/cancel_shop_order'
import { guestOrderNumberByPhone } from '#modules/orders/queries'
import { clientNetwork, rateLimitKey, rateLimiter } from '#modules/platform/rate_limits'
import {
  CANCEL_TRACKED_ORDER_MEMBERS,
  cancelTrackedShopOrderValidator,
} from '#validators/orders/cancel_shop_order'
import { assertKnownMembers } from '#validators/support/strict_keys'

/*
 * `cancelTrackedShopOrder` ⚷ (docs/06 §13.4; 07 §4.6; T-ORD-114): a guest
 * cancels a package from the tracking page, on a route group without `auth`,
 * with CSRF. The browser must have placed or looked up the order, and the
 * order's mobile number is given again, so a forwarded tracking link alone
 * cancels nothing. In this order: `order_cancel_ip`, then the strict body,
 * then `order_cancel_number_ip` before anything is read; every miss, and any
 * signed-in caller (who has `cancelMyShopOrder`), is the same 404.
 */
export default class TrackedOrdersController {
  async cancelTrackedShopOrder(ctx: HttpContext) {
    const network = clientNetwork(ctx.request.ip())
    await rateLimiter('order_cancel_ip').consume(rateLimitKey('order_cancel_ip', network))
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), CANCEL_TRACKED_ORDER_MEMBERS)
    const input = await ctx.request.validateUsing(cancelTrackedShopOrderValidator)
    const number: string = ctx.params.orderNumber
    await rateLimiter('order_cancel_number_ip').consume(
      rateLimitKey('order_cancel_number_ip', number, network)
    )
    const known = guestMayRead(ctx, number) || trackedMayRead(ctx, number)
    const matched = await guestOrderNumberByPhone(number, input.phone)
    if (!known || matched === null || ctx.auth.user) throw new DomainError('NOT_FOUND')

    // A guest has no user to scope the key by: the order and the number that proves it.
    const scope = createHash('sha256').update(`${number}\n${input.phone}`).digest('hex')
    const result = await cancelShopOrderByCustomer(
      {
        orderNumber: number,
        shopOrderNumber: ctx.params.shopOrderNumber,
        customerUserId: null,
        reason: input.reason,
      },
      {
        requestId: ctx.request.id() ?? null,
        idempotency: idempotencyScope(
          ctx,
          'cancelTrackedShopOrder',
          { reason: input.reason },
          `guest:${scope}`
        ),
        // As `lookupOrder` answers: the page reads the order again.
        present: async () => ({ data: { number, url: `/track/${number}` } }),
      }
    )
    return sendIdempotent(ctx, result)
  }
}
