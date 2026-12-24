import type { HttpContext } from '@adonisjs/core/http'
import { assertShopGate, assertShopPermission } from '#modules/shops/permissions'
import { cashCsv, cashExportQuery } from '#controllers/support/shop_cash_list'
import { salesCsv, salesExportQuery } from '#controllers/support/shop_report'
import { kathmanduDayOf } from '#shared/format/kathmandu'

/*
 * The seller's two CSV files (docs/06 §13.5; vendor workspace parts V6a and V6b):
 *
 * - `exportShopSales` (proposed; 01 AC-FR-SHOP-017-1): the lines behind a shop's net sales, for the
 *   days and the channel asked for;
 * - `exportShopCash` (proposed; 01 AC-FR-SHOP-017-17): the cash on delivery order by order, for the
 *   filters of the Cash page.
 *
 * The routes are behind `auth` and `seller_context`, so another shop's slug is the 404 of an unknown
 * one (T-SEC-001); then `shop.finance.view` and the "orders view" status gate, as the pages that link
 * here. A file holds nothing of the customer (07 §5.2 rule 3) and, like every API answer, is
 * `private, no-store` (the security headers middleware, docs/03 §12.5).
 */
export default class ShopReportsController {
  async exportShopSales(ctx: HttpContext) {
    assertShopPermission(ctx.shop, 'shop.finance.view')
    assertShopGate(ctx.shop, 'orders_view')
    const { period, channel } = salesExportQuery(ctx, new Date())
    const file = await salesCsv({ shopId: ctx.shop.id, ...period.window, channel })
    const { from, to } = period.span
    return sendCsv(ctx, `sales-${from}-to-${to}`, file)
  }

  async exportShopCash(ctx: HttpContext) {
    assertShopPermission(ctx.shop, 'shop.finance.view')
    assertShopGate(ctx.shop, 'orders_view')
    const file = await cashCsv(ctx.shop.id, cashExportQuery(ctx))
    return sendCsv(ctx, `cash-${kathmanduDayOf(new Date())}`, file)
  }
}

function sendCsv(ctx: HttpContext, name: string, file: string) {
  ctx.response.header('Content-Type', 'text/csv; charset=utf-8')
  ctx.response.header(
    'Content-Disposition',
    // The slug is letters, digits and hyphens (04a §6.1), so the name needs no quoting of its own.
    `attachment; filename="${ctx.shop.slug}-${name}.csv"`
  )
  return ctx.response.send(file)
}
