import type { HttpContext } from '@adonisjs/core/http'
import { mediaPublicUrl } from '#config/storefront'
import { DomainError } from '#exceptions/domain_error'
import { shopVariant } from '#modules/catalog/queries'
import { variantStockHistory } from '#modules/inventory/queries'
import { assertShopGate, assertShopPermission } from '#modules/shops/permissions'
import { shopRolesOf } from '#modules/shops/queries'
import {
  stockHistoryVariantJson,
  stockMovementJson,
} from '#transformers/seller/inventory_transformer'
import { pathWithoutRefused, tableRequest, type TableRequest } from '#controllers/support/cursor'
import {
  shopStockListQuery,
  shopStockTable,
  type ShopStockListQuery,
} from '#controllers/support/shop_stock_list'

/*
 * `/seller/{shopSlug}/inventory`, the stock page (docs/08 §2.5 `/inventory`
 * row; 02 J-11; R1-S part 2f-iv-a), behind `auth` then `seller_context`
 * (T-SEC-005), rendered in the browser in the seller layout. GET only
 * (ADR-0004); the stock changes are `adjustInventory` ⚷ and
 * `stocktakeInventory` ⚷ under `/api/v1`. Gated as `listInventory`, the
 * operation it reads (07 §4.5 "Page routes"): `shop.products.view`, while
 * the shop is `active` or `suspended` (`products_view`). Never stored
 * (`private, no-store`).
 *
 * Its props are one page of `listInventory` with its counts (`inventory`)
 * and the filters, sort and page size it read from the address (`filters`),
 * which has the operation's own parameters (`shop_stock_list.ts`; 06 §6.3).
 * A parameter the list refuses is dropped by a redirect to the same page
 * without it (08 §7.2), as on the product list.
 *
 * `/seller/{shopSlug}/inventory/{variantId}`, a variant's stock and its
 * history (02 J-11 step 4; R1-S part 2f-iv-b), is gated the same way. The
 * variant is looked up inside the shop, active or archived; another shop's
 * is the 404 of a missing one (T-SEC-001). Its props are the variant with
 * its product and stock now (`variant`), one page of its movements, newest
 * first, with how many there are (`movements`, `cursor` and `limit` only),
 * each naming who made it by role (`movementActor`), and the page size
 * (`filters`).
 */
export default class InventoryController {
  async index(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    assertShopPermission(ctx.shop, 'shop.products.view')
    assertShopGate(ctx.shop, 'products_view')
    let query: ShopStockListQuery
    try {
      query = shopStockListQuery(ctx)
    } catch (error) {
      const path = pathWithoutRefused(ctx, error)
      if (path === null) throw error
      return ctx.response.redirect().toPath(path)
    }
    return ctx.inertia.render('seller/inventory', {
      inventory: await shopStockTable(ctx.shop.id, query),
      media_base: mediaPublicUrl,
      filters: {
        status: query.status ?? null,
        q: query.q ?? null,
        out_of_stock: query.outOfStock,
        low_stock: query.lowStock,
        sort: query.sort,
        limit: query.list.limit,
      },
    })
  }

  async history(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    assertShopPermission(ctx.shop, 'shop.products.view')
    assertShopGate(ctx.shop, 'products_view')
    const variant = await shopVariant(ctx.shop.id, ctx.params.variantId)
    if (!variant) throw new DomainError('NOT_FOUND')
    let list: TableRequest
    try {
      list = tableRequest(ctx, {
        sort: 'created_desc',
        keyKind: 'timestamp',
        parameters: [],
        filters: { variant: variant.id },
      })
    } catch (error) {
      const path = pathWithoutRefused(ctx, error)
      if (path === null) throw error
      return ctx.response.redirect().toPath(path)
    }
    const history = await variantStockHistory({
      shopId: ctx.shop.id,
      variantId: variant.id,
      limit: list.limit,
      seek: list.seek,
    })
    const actors = [...new Set(history.movements.flatMap((movement) => movement.actorUserId ?? []))]
    const roles = await shopRolesOf(ctx.shop.id, actors)
    const viewerId = ctx.auth.getUserOrFail().id
    return ctx.inertia.render('seller/stock_history', {
      variant: stockHistoryVariantJson(variant, history.stock),
      movements: {
        items: history.movements.map((movement) => stockMovementJson(movement, roles, viewerId)),
        meta: list.meta(history, history.total),
      },
      filters: { limit: list.limit },
    })
  }
}
