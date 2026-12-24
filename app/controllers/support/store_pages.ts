import type { HttpContext } from '@adonisjs/core/http'
import { storefrontPaths, type StorefrontPaths } from '#shared/ui/storefront_paths'

/*
 * The addresses of the shopping pages from where a page is (docs/08 §2.2; store part S3b): inside
 * the store `store_context` found, or the marketplace's.
 */
export const pathsOf = (ctx: HttpContext): StorefrontPaths =>
  storefrontPaths(ctx.store?.slug ?? null)

/*
 * Whether an order's page is where the order belongs (01 AC-FR-SHOP-016-7): an order from a store's
 * own cart in that store while it is open (`storeSlug`), any other on the marketplace's page. The
 * controller redirects to `belongs` when it is not, after it has decided that the caller may read the
 * order, so the redirect tells nobody else about it.
 */
export function orderPlace(ctx: HttpContext, storeSlug: string | null) {
  return { here: (ctx.store?.slug ?? null) === storeSlug, belongs: storefrontPaths(storeSlug) }
}
