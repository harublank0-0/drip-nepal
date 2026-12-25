import type { HttpContext } from '@adonisjs/core/http'
import { assertShopGate, assertShopPermission } from '#modules/shops/permissions'
import { pathWithoutRefused } from '#controllers/support/cursor'
import { shopReport, shopReportQuery, type ShopReportQuery } from '#controllers/support/shop_report'

/*
 * The seller's reports of docs/08 §2.5 (`/seller/{shopSlug}/reports`, `seller/reports`; 01
 * FR-SHOP-017; docs/12 §9, workspace part V6a), behind `auth` then `seller_context` (T-SEC-005),
 * rendered in the browser in the seller layout with encrypted history (docs/07 §3.11), never stored
 * (`private, no-store`). GET only (ADR-0004). It shows money, so it is for `shop.finance.view`, as
 * the figures of the first page and the CSV (`exportShopSales`) are. A parameter it refuses is
 * dropped by a redirect to the page without it. Route in start/routes/seller.ts.
 */
export default class ReportsController {
  async index(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    assertShopPermission(ctx.shop, 'shop.finance.view')
    assertShopGate(ctx.shop, 'orders_view')
    const now = new Date()
    let query: ShopReportQuery
    try {
      query = shopReportQuery(ctx, now)
    } catch (error) {
      const path = pathWithoutRefused(ctx, error)
      if (path === null) throw error
      return ctx.response.redirect().toPath(path)
    }
    return ctx.inertia.render('seller/reports', await shopReport(ctx.shop.id, query, now))
  }
}
