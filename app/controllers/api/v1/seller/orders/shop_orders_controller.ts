import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { sellerShopOrderView, shopOrderList } from '#modules/orders/queries'
import { assertShopGate, assertShopPermission, shopMay } from '#modules/shops/permissions'
import {
  shopOrderListItemJson,
  shopOrderSellerJson,
} from '#transformers/seller/shop_order_seller_transformer'
import { closedQuery } from '#controllers/support/cursor'
import { shopOrderListFilters, shopOrderListQuery } from '#controllers/support/shop_order_list'

/*
 * The shop's orders, read only (docs/06 §13.5 `listShopOrders`, `getShopOrder`;
 * 02 J-12 steps 1 to 3, AC-J12-01, AC-J12-02; 01 FR-ORD-008; 07 §5.2; R1-S part
 * 6a). Routes in start/routes/api_v1/seller.ts, named by their operationIds,
 * behind `auth` and `seller_context`, which answers another shop's slug, or a
 * caller who is not the shop's owner or an active member, with the 404 of an
 * unknown one (T-SEC-001). Each checks `shop.orders.view` (403 `FORBIDDEN` for a
 * `catalog_editor`), then the "orders view" status gate of 07 §4.4 (`orders_view`:
 * open while `active` or `suspended`), and only then its query parameters, so a
 * member without the permission gets 403 whatever the query string holds. A masked
 * name that does not decrypt is logged on the request's logger (the transformer's
 * `MaskOptions`). Accepting, rejecting and fulfilment come with R1-S parts 6b to
 * 6d. The seller's order pages read the same queries and transformer
 * (app/controllers/seller/orders/orders_controller.ts), so a prop and an answer
 * cannot drift. Like every API answer, each is `private, no-store` (the security
 * headers middleware, docs/03 §12.5).
 *
 * - `listShopOrders`: a cursor list (06 §6.2) of the shop orders that reached
 *   `awaiting_acceptance` (07 §5.2 rule 0), with the closed parameter list of 06
 *   §6.3 (`shopOrderListQuery`): `status`, `from`, `to`, `late`, `sort`. Each row
 *   carries `recipient_masked`, never `recipient`, for every role (07 §5.2 rule 1).
 * - `getShopOrder`: one shop order by its number (any case, the router upper-cases
 *   it, 06 §3.1); another shop's number, an unknown one and one that never reached
 *   `awaiting_acceptance` answer the same 404 (T-SEC-001, AC-FR-ORD-008-1).
 *   `recipient` and `customer_note` are sent for a member with
 *   `shop.customer_contact.view` inside the window of 07 §5.2 rule 2, else null; no
 *   query parameter.
 */
export default class ShopOrdersController {
  // listShopOrders
  async listShopOrders(ctx: HttpContext) {
    assertShopPermission(ctx.shop, 'shop.orders.view')
    assertShopGate(ctx.shop, 'orders_view')
    const query = shopOrderListQuery(ctx)
    const result = await shopOrderList(shopOrderListFilters(ctx.shop.id, query, new Date()))
    return {
      data: result.items.map((item) => shopOrderListItemJson(item, { logger: ctx.logger })),
      meta: query.list.meta(result.last),
    }
  }

  // getShopOrder
  async getShopOrder(ctx: HttpContext) {
    assertShopPermission(ctx.shop, 'shop.orders.view')
    assertShopGate(ctx.shop, 'orders_view')
    closedQuery(ctx, [])
    const number = String(ctx.params.shopOrderNumber)
    const shopOrder = await sellerShopOrderView(ctx.shop.id, number)
    if (!shopOrder) throw new DomainError('NOT_FOUND')
    return {
      data: shopOrderSellerJson(
        shopOrder,
        { mayViewContact: shopMay(ctx.shop.actor, 'shop.customer_contact.view') },
        new Date(),
        { logger: ctx.logger }
      ),
    }
  }
}
