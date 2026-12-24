import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { closedQuery } from '#controllers/support/cursor'
import { publicStore } from '#modules/shops/queries'
import { publicShopJson } from '#transformers/shops/public_shop_transformer'

/*
 * The public shop (docs/06 §13.2; 01 FR-SRCH-003, FR-SHOP-016), open to anyone and
 * charged to `catalog_ip` by the API limits middleware. `getPublicShop` answers an
 * open store by its slug, whether or not the marketplace lists it; a retired slug
 * answers the store with its current `slug` (FR-SHOP-012). An unknown slug, a draft
 * and a shop that is not `active` are one 404, so nobody learns which it is.
 */
export default class PublicShopsController {
  async getPublicShop(ctx: HttpContext) {
    closedQuery(ctx, [])
    const store = await publicStore(String(ctx.params.shopSlug))
    if (!store) throw new DomainError('NOT_FOUND')
    return { data: publicShopJson(store) }
  }
}
