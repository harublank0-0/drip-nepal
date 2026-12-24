import type { HttpContext } from '@adonisjs/core/http'
import { assertShopGate, assertShopPermission } from '#modules/shops/permissions'
import { pathWithoutRefused } from '#controllers/support/cursor'
import {
  shopParcelListQuery,
  shopParcelTable,
  type ShopParcelListQuery,
} from '#controllers/support/shop_parcel_list'

/*
 * The seller's delivery page of docs/08 §2.5 (`/seller/{shopSlug}/delivery`, `seller/delivery`; 01
 * FR-SHOP-017; docs/12 §9, workspace part V4a), behind `auth` then `seller_context` (T-SEC-005),
 * rendered in the browser in the seller layout with encrypted history (docs/07 §3.11), never stored
 * (`private, no-store`). GET only (ADR-0004): one cursor page of `listShopParcels` (`parcels`:
 * `items` and `meta`) and the filters the server read from the address (`filters`), under the
 * operation's permission and gate, with its query and transformer, so a prop and an answer cannot
 * drift (06 §2.1). A parameter the list refuses is dropped by a redirect to the page without it.
 * Route in start/routes/seller.ts.
 */
export default class DeliveryController {
  async index(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    assertShopPermission(ctx.shop, 'shop.orders.view')
    assertShopGate(ctx.shop, 'orders_view')
    let query: ShopParcelListQuery
    try {
      query = shopParcelListQuery(ctx)
    } catch (error) {
      const path = pathWithoutRefused(ctx, error)
      if (path === null) throw error
      return ctx.response.redirect().toPath(path)
    }
    return ctx.inertia.render('seller/delivery', {
      parcels: await shopParcelTable(ctx.shop.id, query, { logger: ctx.logger }),
      filters: {
        step: query.step ?? null,
        q: query.q ?? null,
        sort: query.sort,
        limit: query.list.limit,
      },
    })
  }
}
