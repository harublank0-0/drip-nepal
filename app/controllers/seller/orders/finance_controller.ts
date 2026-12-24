import type { HttpContext } from '@adonisjs/core/http'
import { assertShopGate, assertShopPermission } from '#modules/shops/permissions'
import { pathWithoutRefused } from '#controllers/support/cursor'
import {
  shopCashQuery,
  shopCashTable,
  type ShopCashQuery,
} from '#controllers/support/shop_cash_list'

/*
 * The seller's Cash page of docs/08 §2.5 (`/seller/{shopSlug}/finance`, `seller/finance`; 01
 * FR-SHOP-017; docs/12 §9, workspace part V6b), the first part of the finance page: the cash on
 * delivery order by order. The balance, the statement and the payouts join it with the ledger (M7).
 * Behind `auth` then `seller_context` (T-SEC-005), rendered in the browser in the seller layout with
 * encrypted history (docs/07 §3.11), never stored (`private, no-store`), GET only (ADR-0004). It
 * shows money of orders, so it needs `shop.finance.view` and the `orders_view` gate, as its file
 * (`exportShopCash`) does. A parameter it refuses is dropped by a redirect to the page without it.
 * Route in start/routes/seller.ts.
 */
export default class FinanceController {
  async index(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    assertShopPermission(ctx.shop, 'shop.finance.view')
    assertShopGate(ctx.shop, 'orders_view')
    let query: ShopCashQuery
    try {
      query = shopCashQuery(ctx)
    } catch (error) {
      const path = pathWithoutRefused(ctx, error)
      if (path === null) throw error
      return ctx.response.redirect().toPath(path)
    }
    return ctx.inertia.render('seller/finance', {
      cash: await shopCashTable(ctx.shop.id, query),
      filters: {
        state: query.state ?? null,
        from: query.from ?? null,
        to: query.to ?? null,
        channel: query.channel ?? null,
        q: query.q ?? null,
        sort: query.sort,
        limit: query.list.limit,
      },
    })
  }
}
