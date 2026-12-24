import type { HttpContext } from '@adonisjs/core/http'
import { appUrl, mediaPublicUrl } from '#config/storefront'
import { pathsOf } from '#controllers/support/store_pages'
import { DomainError } from '#exceptions/domain_error'
import { publicIdFromPath } from '#modules/catalog/domain/identifiers'
import { storefrontProduct } from '#modules/catalog/queries'
import { storefrontPaths } from '#shared/ui/storefront_paths'
import {
  jsonLdScript,
  productHref,
  productJsonLd,
  storefrontProductPageJson,
} from '#transformers/catalog/storefront_transformer'

/*
 * The storefront product page `/p/{slug}-{publicId}` (docs/08 §2.2, §11.2;
 * ADR-0017 decisions 1, 6 and 8; 02 AC-J02-01, -02, -07; R1-S part 3d-ii).
 *
 * - Only the public ID identifies the product: the 8 characters after the
 *   last hyphen, in any case, Crockford aliases mapped (`publicIdFromPath`).
 *   A segment with none, an unknown ID, or a product the storefront does
 *   not show (not published, or its store not open) is the 404 page.
 * - The canonical path is the current slug and the lowercase ID. Any other
 *   form (an old or wrong slug, no slug, another case) answers 301 to it
 *   with `Cache-Control: private, max-age=86400`, keeping only `variant`,
 *   the page's one parameter (08 §11.2).
 * - `/shops/{shopSlug}/p/{slug}-{publicId}` is the same page inside a store of its own (`ctx.store`,
 *   store part S3b), for that store's products only: another shop's is the 404 page. A product of a
 *   store the marketplace does not list has that page only, so `/p/…` answers 302 to it, not 301,
 *   since the store may join the marketplace (AC-FR-SHOP-016-4). It is `noindex`.
 * - The page names its canonical URL and carries the JSON-LD `Product`. A product of a listed store has
 *   one canonical URL, `/p/…`, on both pages.
 * - `?variant={id}` preselects that variant when it is one of the product's
 *   active variants with stock, so a shared link renders its price and
 *   colour on the server; a sold-out one is named for the page's notice
 *   instead, and any other value is ignored (08 §11.2, part 3d-ii-b).
 */
const PAGE_PARAMETERS = ['variant']

export default class ProductController {
  async show(ctx: HttpContext) {
    const publicId = publicIdFromPath(String(ctx.params.segment))
    if (publicId === null) throw new DomainError('NOT_FOUND')
    const product = await storefrontProduct(publicId)
    if (!product) throw new DomainError('NOT_FOUND')
    if (ctx.store && ctx.store.slug !== product.shop.slug) throw new DomainError('NOT_FOUND')

    const { marketplaceListed } = product.shop
    const own = productHref(product.slug, product.publicId)
    // The page belongs to its store when the marketplace does not list the store.
    const moved = !ctx.store && !marketplaceListed
    const paths = moved ? storefrontPaths(product.shop.slug) : pathsOf(ctx)
    const path = paths.product(own)
    if (ctx.request.url() !== path) {
      const query = new URLSearchParams()
      const asked = ctx.request.qs()
      for (const name of PAGE_PARAMETERS) {
        if (typeof asked[name] === 'string') query.set(name, asked[name])
      }
      const search = query.toString()
      ctx.response.header('Cache-Control', moved ? 'private, no-store' : 'private, max-age=86400')
      return ctx.response
        .redirect()
        .status(moved ? 302 : 301)
        .toPath(search === '' ? path : `${path}?${search}`)
    }

    const asked = ctx.request.qs().variant
    const linked =
      typeof asked === 'string'
        ? product.variants.find((variant) => variant.id === asked)
        : undefined
    // A store outside the marketplace is found by its link, never by a search engine (FR-SHOP-016).
    if (!marketplaceListed) ctx.response.header('X-Robots-Tag', 'noindex')
    const page = storefrontProductPageJson(product, mediaPublicUrl)
    const canonical = `${appUrl}${marketplaceListed ? own : path}`
    const images = page.media.map((item) => item.src).filter((src) => src !== '')
    return ctx.inertia.render('storefront/product', {
      product: page,
      selection: {
        variant_id: linked && linked.available > 0 ? linked.id : null,
        sold_out_variant_id: linked && linked.available <= 0 ? linked.id : null,
      },
      seo: {
        canonical,
        json_ld: jsonLdScript(productJsonLd(product, canonical, images)),
      },
    })
  }
}
