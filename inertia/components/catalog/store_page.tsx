import { Link } from '@adonisjs/inertia/react'
import { MapPinIcon } from 'lucide-react'
import { listingUrl } from '@shared/ui/listing_url'
import type { SocialValues } from '@shared/ui/social_links'
import { announce } from '~/lib/announce'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'
import {
  countText,
  ListingBrowser,
  urlState,
  type ListingProps,
} from '~/components/catalog/listing_browser'
import type { DeliveryZone } from '~/components/catalog/service_summary'

/*
 * What a store's catalogue shows (docs/08 §2.2, §3.1; 01 FR-SRCH-003, FR-SHOP-016; store part S3):
 * the body of `/shops/{shopSlug}/products` (`storefront/shop_products`) and of the preview its
 * members open before it is published (`seller/store_preview_products`, store part S4b), so both are
 * one design. A compact heading, the logo, the name (a link to the store's home) and the district;
 * then its products with the listing's search, filters and sort (`ListingBrowser`), under a row of
 * the categories it sells in where the filter panel is folded away (below `lg`), as links that keep
 * the page and what else is chosen, as the panel's own category does. How the store delivers, takes
 * returns and can be reached is on its home (`StoreHome`).
 */
type Image = { src: string; srcset: string }

export type Store = {
  slug: string
  name: string
  description: string | null
  logo: Image | null
  banner: Image | null
  district: { code: string; name: string } | null
  return_policy: string
  contact: { email: string; phone: string }
  social: SocialValues
  delivery: DeliveryZone[]
}

const PRODUCTS_ID = 'store-products'
const CHIP =
  'focus-visible:outline-ring inline-flex min-h-11 items-center rounded-full border px-4 text-sm whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 md:min-h-9'

// One root ("Clothing") says nothing about a store, so the categories below it are offered.
export function collectionsOf<T extends { children: T[] }>(categories: T[]): T[] {
  return categories.length === 1 && categories[0].children.length > 0
    ? categories[0].children
    : categories
}

export function StoreCatalogue({
  path,
  homePath,
  store,
  preview = false,
  ...listing
}: ListingProps & {
  // The page's own path, which every filter and page link builds on.
  path: string
  // The store's home, which the heading links.
  homePath: string
  store: Store
  // For the shop's members: the products are shown but not links, since a draft's have no page.
  preview?: boolean
}) {
  const { query, categories } = listing
  const chips = [{ slug: null, name: t('storefront.store.all') }, ...collectionsOf(categories)]
  const logo = store.logo?.src ? store.logo : null

  return (
    <div className="mx-auto max-w-7xl pt-2 pb-4">
      <header className="mb-4 flex items-center gap-3 md:mb-6">
        {logo ? (
          <img
            src={logo.src}
            srcSet={logo.srcset}
            sizes="3rem"
            alt=""
            width={48}
            height={48}
            decoding="async"
            className="bg-surface-media size-12 shrink-0 rounded-lg border object-cover"
          />
        ) : null}
        <div className="min-w-0">
          <h1
            tabIndex={-1}
            className="font-display text-2xl leading-tight font-semibold tracking-tight break-words outline-none md:text-3xl"
          >
            <Link
              href={homePath}
              className="focus-visible:outline-ring rounded-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              {store.name}
            </Link>
          </h1>
          {store.district ? (
            <p className="text-muted-foreground mt-0.5 flex items-center gap-1.5 text-sm">
              <MapPinIcon aria-hidden="true" className="size-4 shrink-0" />
              {t('storefront.store.based_in', { district: store.district.name })}
            </p>
          ) : null}
        </div>
      </header>

      {/* Not a region of its own: the results inside it are one, named "Products". */}
      <div>
        <h2
          id={PRODUCTS_ID}
          tabIndex={-1}
          className="font-display mb-2 text-2xl leading-tight font-semibold tracking-tight outline-none md:mb-3 md:text-3xl"
        >
          {t('storefront.store.products_heading')}
        </h2>
        {chips.length > 2 ? (
          <nav
            aria-label={t('storefront.store.categories')}
            className="-mx-4 mb-1 overflow-x-auto px-4 py-1 md:-mx-6 md:px-6 lg:hidden"
          >
            <ul className="flex gap-2">
              {chips.map((chip) => {
                const current = query.category === chip.slug
                return (
                  <li key={chip.slug ?? 'all'}>
                    <Link
                      href={listingUrl(path, {
                        ...urlState(query),
                        category: chip.slug,
                        page: 1,
                      })}
                      aria-current={current || undefined}
                      // The page and the link's focus stay; the new count is read out.
                      // Replaced like every filter, so Back leaves the store (docs/08 §7.2).
                      replace
                      preserveScroll
                      preserveState
                      onSuccess={(page: { props: unknown }) => {
                        const next = page.props as ListingProps
                        announce(countText(next.listing.meta, next.query.q))
                      }}
                      className={cn(
                        CHIP,
                        current
                          ? 'bg-foreground text-background border-foreground'
                          : 'hover:bg-muted'
                      )}
                    >
                      {chip.name}
                    </Link>
                  </li>
                )
              })}
            </ul>
          </nav>
        ) : null}
        <ListingBrowser
          path={path}
          headingId={PRODUCTS_ID}
          withSearch
          store={store.name}
          linked={!preview}
          empty={
            query.q === null
              ? {
                  heading: t('storefront.listing.empty_heading'),
                  body: t('storefront.store.empty_body', { shop: store.name }),
                  refinedBody: t('storefront.store.empty_refined_body'),
                }
              : {
                  heading: t('storefront.store.empty_search_heading'),
                  body: t('storefront.store.empty_search_body'),
                  refinedBody: t('storefront.store.empty_refined_body'),
                }
          }
          listing={listing.listing}
          query={query}
          facets={listing.facets}
          brands={listing.brands}
          categories={categories}
          suggestions={listing.suggestions}
        />
      </div>
    </div>
  )
}
