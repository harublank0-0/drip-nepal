import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { storeCategoryTree } from '#modules/catalog/queries'
import { assertShopGate } from '#modules/shops/permissions'
import { previewStore } from '#modules/shops/queries'
import { renderListing } from '#controllers/support/listing_page'
import { renderStoreHome } from '#controllers/support/store_home'

/*
 * `/seller/{shopSlug}/preview` and `/preview/products` (docs/08 §2.5; 01 FR-SHOP-016,
 * AC-FR-SHOP-016-8; store part S4b): the shop's store as customers will see it, its home and its
 * catalogue with search and filters, before it is published and after. Behind `auth` then `seller_context`, gated as a `shop.member` route
 * (docs/07 §4.5 "Page routes"), so anyone else gets the 404 page of an unknown shop (T-SEC-001),
 * and the public address of a draft stays a 404 for everybody, its members included. The shop is
 * the one `seller_context` resolved: nothing in the request names it. Never stored, its redirect to
 * the canonical form of the filters included.
 */
export default class StorePreviewController {
  async show(ctx: HttpContext) {
    const store = await previewedStore(ctx)
    return renderStoreHome(ctx, store, { preview: true })
  }

  async products(ctx: HttpContext) {
    const store = await previewedStore(ctx)
    return renderListing(ctx, {
      kind: 'store',
      preview: true,
      path: `/seller/${store.slug}/preview/products`,
      heading: store.name,
      categorySlug: null,
      categoryPath: null,
      audience: null,
      breadcrumbs: [],
      tree: await storeCategoryTree(store.id, { previewOf: store.id }),
      store,
    })
  }
}

// The member's own shop, draft or open; the page and its redirects are never stored.
async function previewedStore(ctx: HttpContext) {
  ctx.response.header('Cache-Control', 'private, no-store')
  assertShopGate(ctx.shop, 'member')
  const store = await previewStore(ctx.shop.id)
  // `seller_context` has just found the shop; shops are never deleted while members remain.
  if (!store) throw new DomainError('NOT_FOUND')
  return store
}
