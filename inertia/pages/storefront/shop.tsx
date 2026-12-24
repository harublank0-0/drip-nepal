import { Head } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { MapPinIcon } from 'lucide-react'
import { listingUrl } from '@shared/ui/listing_url'
import type { SocialValues } from '@shared/ui/social_links'
import type { InertiaProps } from '~/types'
import { announce } from '~/lib/announce'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'
import { ShopLinks } from '~/components/common/shop_links'
import {
  countText,
  ListingBrowser,
  urlState,
  type ListingProps,
} from '~/components/catalog/listing_browser'
import { ServiceSummary, type DeliveryZone } from '~/components/catalog/service_summary'
import { PageSeo } from '~/components/seo/page_seo'
import { SocialMeta } from '~/components/seo/social_meta'

/*
 * A store's own page `/shops/{shopSlug}` (docs/08 §2.2, §3.1; 01 FR-SRCH-003,
 * FR-SHOP-016; store part S3): the permanent link its owner shares. The store comes
 * first, its cover, logo, name, district, description and links; then its products with
 * the listing's search, filters and sort (`ListingBrowser`), under a row of the
 * categories it sells in where the filter panel is folded away (below `lg`), as links
 * that keep the page and what else is chosen, as the panel's own category does; then how
 * it delivers, takes payment and takes returns, and how to reach it. A store without a
 * cover or a logo shows none: nothing stands in for a picture the owner has not given.
 */
type Image = { src: string; srcset: string }

type Store = {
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

type Props = InertiaProps<
  ListingProps & {
    base: { path: string; heading: string }
    store: Store
    seo: { canonical: string; noindex: boolean }
  }
>

const PRODUCTS_ID = 'store-products'
const CHIP =
  'focus-visible:outline-ring inline-flex min-h-11 items-center rounded-full border px-4 text-sm whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 md:min-h-9'

export default function Shop({ base, store, seo, ...listing }: Props) {
  const { query, categories } = listing
  // One root ("Clothing") says nothing about a store, so the categories below it are offered.
  const collections =
    categories.length === 1 && categories[0].children.length > 0
      ? categories[0].children
      : categories
  const chips = [{ slug: null, name: t('storefront.store.all') }, ...collections]
  const shown = store.banner?.src ? store.banner : null
  const logo = store.logo?.src ? store.logo : null

  return (
    <>
      <Head title={store.name} />
      <SocialMeta
        title={store.name}
        description={store.description ?? undefined}
        image={shown?.src ?? logo?.src ?? null}
      />
      <PageSeo canonical={seo.canonical} noindex={seo.noindex} />
      <div className="mx-auto max-w-7xl pt-2 pb-4">
        <header className="mb-6 md:mb-10">
          {shown ? (
            <div className="bg-surface-media -mx-4 -mt-4 aspect-[3/1] overflow-hidden md:mx-0 md:mt-0 md:aspect-[5/1] md:rounded-sm">
              <img
                src={shown.src}
                srcSet={shown.srcset}
                sizes="(min-width: 80rem) 80rem, 100vw"
                alt=""
                fetchPriority="high"
                decoding="async"
                className="h-full w-full object-cover"
              />
            </div>
          ) : null}
          <div className="mt-4 flex items-center gap-4 md:mt-6 md:gap-6">
            {logo ? (
              <img
                src={logo.src}
                srcSet={logo.srcset}
                sizes="(min-width: 48rem) 6rem, 4rem"
                alt=""
                width={96}
                height={96}
                decoding="async"
                className="bg-surface-media size-16 shrink-0 rounded-sm border object-cover md:size-24"
              />
            ) : null}
            <div className="min-w-0 flex-1">
              <h1
                tabIndex={-1}
                className="font-display text-4xl leading-none font-semibold break-words outline-none md:text-7xl"
              >
                {store.name}
              </h1>
              {store.district ? (
                <p className="text-muted-foreground mt-2 flex items-center gap-1.5 text-sm">
                  <MapPinIcon aria-hidden="true" className="size-4 shrink-0" />
                  {t('storefront.store.based_in', { district: store.district.name })}
                </p>
              ) : null}
            </div>
          </div>
          {store.description ? (
            <p className="mt-4 max-w-prose text-base break-words whitespace-pre-line">
              {store.description}
            </p>
          ) : null}
          <ShopLinks
            className="mt-4"
            social={store.social}
            shop={store.name}
            message={t('common.shop_links.about_shop', { url: seo.canonical })}
          />
        </header>

        {/* Not a region of its own: the results inside it are one, named "Products". */}
        <div>
          <h2
            id={PRODUCTS_ID}
            tabIndex={-1}
            className="font-display mb-2 text-2xl leading-tight font-semibold outline-none md:mb-3 md:text-4xl"
          >
            {t('storefront.store.products_heading')}
          </h2>
          {collections.length > 1 ? (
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
                        href={listingUrl(base.path, {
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
            path={base.path}
            headingId={PRODUCTS_ID}
            withSearch
            store={store.name}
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

        <section aria-labelledby="store-service" className="mt-16 max-w-3xl">
          <h2 id="store-service" className="font-display mb-3 text-3xl leading-tight font-semibold">
            {t('storefront.store.service_heading')}
          </h2>
          <ServiceSummary delivery={store.delivery} returnPolicy={store.return_policy} />
          <p className="mt-4 flex flex-wrap gap-x-3 gap-y-1 text-sm">
            {t('storefront.store.contact')}
            <a
              href={`mailto:${store.contact.email}`}
              className="text-link break-all underline underline-offset-4"
            >
              {store.contact.email}
            </a>
            <a
              href={`tel:${store.contact.phone}`}
              className="text-link whitespace-nowrap underline underline-offset-4"
            >
              {store.contact.phone}
            </a>
          </p>
        </section>
      </div>
    </>
  )
}
