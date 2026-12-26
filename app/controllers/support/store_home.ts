import type { HttpContext } from '@adonisjs/core/http'
import { appUrl, mediaPublicUrl } from '#config/storefront'
import { LISTING_PARAMETERS } from '#modules/catalog/domain/listing_query'
import {
  listingFilterAttributes,
  newestListings,
  storeCategoryTree,
  type ListingAudience,
} from '#modules/catalog/queries'
import type { PublicStore } from '#modules/shops/queries'
import {
  filterCategoryJson,
  listingPageCardJson,
} from '#transformers/catalog/storefront_transformer'
import { storePageJson } from '#transformers/shops/public_shop_transformer'
import { HOME_ARRIVALS } from '#shared/ui/home_grid'
import { storefrontPaths } from '#shared/ui/storefront_paths'

/*
 * A store's home (docs/08 §2.2, §3.1; 01 FR-SRCH-003, FR-SHOP-016), for its public address
 * `/shops/{shopSlug}` (`ListingController`) and the seller's preview of it
 * (`StorePreviewController`): what the store publishes about itself, its newest products and the
 * categories they are in.
 *
 * The listing was at this address before the home was, so a link with one of the listing's
 * parameters (a shared search, a category) goes to the catalogue with its query as it came, and
 * the catalogue cleans it there. Other parameters, such as the ones apps add to shared links,
 * are left alone. A retired slug goes to the current one. Both are 301; a preview's are 302 and
 * never stored.
 */
export async function renderStoreHome(
  ctx: HttpContext,
  store: PublicStore,
  { preview = false, moved = false }: { preview?: boolean; moved?: boolean }
) {
  const home = preview ? `/seller/${store.slug}/preview` : storefrontPaths(store.slug).home
  const products = `${home}/products`

  const filterable = await listingFilterAttributes()
  const listingNames = new Set<string>([...LISTING_PARAMETERS, ...filterable.keys()])
  const forCatalogue = Object.keys(ctx.request.qs()).some((name) => listingNames.has(name))
  if (moved || forCatalogue) {
    const query = ctx.request.parsedUrl.query
    const target = forCatalogue ? products : home
    ctx.response.header('Cache-Control', preview ? 'private, no-store' : 'private, max-age=86400')
    return ctx.response
      .redirect()
      .status(preview ? 302 : 301)
      .withQs(false)
      .toPath(query ? `${target}?${query}` : target)
  }

  const audience: ListingAudience = preview ? { previewOf: store.id } : 'storefront'
  const [arrivals, tree] = await Promise.all([
    newestListings(HOME_ARRIVALS, { audience, shopId: store.id }),
    storeCategoryTree(store.id, audience),
  ])
  const props = {
    base: { path: home, products_path: products },
    store: storePageJson(store, mediaPublicUrl),
    new_arrivals: arrivals.map((row) => listingPageCardJson(row, mediaPublicUrl)),
    categories: tree.map(filterCategoryJson),
    seo: {
      canonical: `${appUrl}${storefrontPaths(store.slug).home}`,
      noindex: !store.marketplaceListed,
    },
  }
  return preview
    ? ctx.inertia.render('seller/store_preview', {
        ...props,
        // The public address, for the message a customer would send about the store.
        store_url: props.seo.canonical,
        published: store.published,
      })
    : ctx.inertia.render('storefront/shop', props)
}
