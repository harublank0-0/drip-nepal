import type { HttpContext } from '@adonisjs/core/http'
import { assertShopGate, assertShopPermission } from '#modules/shops/permissions'
import { salesCsv, salesExportQuery } from '#controllers/support/shop_report'

/*
 * `exportShopSales` (docs/06 §13.5, proposed; 01 AC-FR-SHOP-017-1; vendor workspace part V6a): the
 * lines behind a shop's net sales as a CSV file, for the days and the channel asked for. The route
 * is behind `auth` and `seller_context`, so another shop's slug is the 404 of an unknown one
 * (T-SEC-001); then `shop.finance.view` and the "orders view" status gate, as the reports page that
 * links here. It holds nothing of the customer (07 §5.2 rule 3) and, like every API answer, is
 * `private, no-store` (the security headers middleware, docs/03 §12.5).
 */
export default class ShopReportsController {
  async exportShopSales(ctx: HttpContext) {
    assertShopPermission(ctx.shop, 'shop.finance.view')
    assertShopGate(ctx.shop, 'orders_view')
    const { period, channel } = salesExportQuery(ctx, new Date())
    const file = await salesCsv({ shopId: ctx.shop.id, ...period.window, channel })
    const { from, to } = period.span
    ctx.response.header('Content-Type', 'text/csv; charset=utf-8')
    ctx.response.header(
      'Content-Disposition',
      // The slug is letters, digits and hyphens (04a §6.1), so the name needs no quoting of its own.
      `attachment; filename="${ctx.shop.slug}-sales-${from}-to-${to}.csv"`
    )
    return ctx.response.send(file)
  }
}
