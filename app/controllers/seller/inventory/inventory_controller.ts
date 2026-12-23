import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { LIST_PRODUCT_STATUSES, onlyArchivedProducts, shopVariant } from '#modules/catalog/queries'
import { listInventory, variantStockHistory } from '#modules/inventory/queries'
import { assertShopGate, assertShopPermission } from '#modules/shops/permissions'
import { shopRolesOf } from '#modules/shops/queries'
import {
  inventoryListItemJson,
  stockHistoryVariantJson,
  stockMovementJson,
} from '#transformers/seller/inventory_transformer'
import {
  listRequest,
  oneOf,
  pathWithoutRefused,
  textFilter,
  type ListRequest,
} from '#controllers/support/cursor'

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
 * Its props are one cursor page of `listInventory` (`inventory`: each
 * product with its active variants' stock; `only_archived`: whether an empty
 * default list hides archived products) and the filters it read
 * (`filters`), with the operation's own parameters (`status`, `q`,
 * `cursor`, `limit`; 06 §6.3). A parameter the list refuses is dropped by a
 * redirect to the same page without it (08 §7.2), as on the product list.
 *
 * `/seller/{shopSlug}/inventory/{variantId}`, a variant's stock and its
 * history (02 J-11 step 4; R1-S part 2f-iv-b), is gated the same way. The
 * variant is looked up inside the shop, active or archived; another shop's
 * is the 404 of a missing one (T-SEC-001). Its props are the variant with
 * its product and stock now (`variant`) and one cursor page of its
 * movements, newest first (`movements`, `cursor` and `limit` only), each
 * naming who made it by role (`movementActor`).
 */
const LIST_PARAMETERS = ['status', 'q'] as const

export default class InventoryController {
  async index(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    assertShopPermission(ctx.shop, 'shop.products.view')
    assertShopGate(ctx.shop, 'products_view')
    let status: (typeof LIST_PRODUCT_STATUSES)[number] | undefined
    let q: string | undefined
    let list: ListRequest
    try {
      status = oneOf(ctx, 'status', LIST_PRODUCT_STATUSES)
      q = textFilter(ctx, 'q', 100)
      list = listRequest(ctx, {
        sort: 'updated_desc',
        keyKind: 'timestamp',
        parameters: LIST_PARAMETERS,
        filters: { status, q },
      })
    } catch (error) {
      const path = pathWithoutRefused(ctx, error)
      if (path === null) throw error
      return ctx.response.redirect().toPath(path)
    }
    const result = await listInventory({
      shopId: ctx.shop.id,
      status,
      q,
      limit: list.limit,
      seek: list.seek,
    })
    return ctx.inertia.render('seller/inventory', {
      inventory: {
        items: result.items.map(inventoryListItemJson),
        meta: list.meta(result.last),
        only_archived: await onlyArchivedProducts(ctx.shop.id, {
          items: result.items,
          filtered: status !== undefined || q !== undefined,
          seek: list.seek,
        }),
      },
      filters: { status: status ?? null, q: q ?? null },
    })
  }

  async history(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    assertShopPermission(ctx.shop, 'shop.products.view')
    assertShopGate(ctx.shop, 'products_view')
    const variant = await shopVariant(ctx.shop.id, ctx.params.variantId)
    if (!variant) throw new DomainError('NOT_FOUND')
    let list: ListRequest
    try {
      list = listRequest(ctx, {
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
        meta: list.meta(history.last),
      },
    })
  }
}
