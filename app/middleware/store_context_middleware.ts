import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { DomainError } from '#exceptions/domain_error'
import { openStore, type OpenStore } from '#modules/shops/queries'
import { pageOfPath, STORE_ROOT } from '#shared/ui/storefront_paths'

declare module '@adonisjs/core/http' {
  interface HttpContext {
    // The store of its own whose page this is; unset on the marketplace's pages.
    store?: OpenStore
  }
}

/*
 * `store_context` (docs/09 §3.4; 01 FR-SHOP-016, proposed; store part S3b): the store of a page
 * under `/shops/{shopSlug}/…`, before the page's own controller, which is the marketplace's.
 *
 * - An open store (`active`, its storefront published) becomes `ctx.store`: the page then reads that
 *   store's cart, links inside the store and shows its header (the shared prop `current_store`).
 * - A retired slug answers 301 to the same page under the current one, with the query as it came
 *   (ADR-0017 decision 6), so no page under it ever calls the API, whose `shop` takes the current
 *   slug only (06 §13.4).
 * - An unknown slug, a draft and a shop that is not active are one 404 page (AC-FR-SHOP-016-1).
 * - With `orderPage`, the confirmation and tracking of an order: a store that is not open sends
 *   them to the marketplace's page of the same order, for every such slug alike, since an order is
 *   still its customer's after its store closed. That page decides who may read it.
 */
export type StoreContextOptions = { orderPage?: boolean }

export default class StoreContextMiddleware {
  async handle(ctx: HttpContext, next: NextFn, options: StoreContextOptions = {}) {
    const { request, response } = ctx
    const asked = String(ctx.params.shopSlug)
    const store = await openStore(asked)
    if (!store) {
      if (!options.orderPage) throw new DomainError('NOT_FOUND')
      response.header('Cache-Control', 'private, no-store')
      return response.redirect().withQs(false).toPath(pageOfPath(request.url()))
    }
    if (store.slug !== asked) {
      const query = request.parsedUrl.query
      const path = `${STORE_ROOT}/${store.slug}${pageOfPath(request.url())}`
      response.header('Cache-Control', 'private, max-age=86400')
      return response
        .redirect()
        .status(301)
        .withQs(false)
        .toPath(query ? `${path}?${query}` : path)
    }
    ctx.store = store
    return next()
  }
}
