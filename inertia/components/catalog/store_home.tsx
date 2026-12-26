import { Link } from '@adonisjs/inertia/react'
import { MapPinIcon } from 'lucide-react'
import { EMPTY_LISTING_STATE, listingUrl } from '@shared/ui/listing_url'
import { t } from '~/lib/i18n'
import { Button } from '~/components/ui/button'
import { ShopLinks } from '~/components/common/shop_links'
import { ArrivalsGrid, CategoryTiles, SECTION_HEADING } from '~/components/catalog/home_sections'
import type { ListingCard } from '~/components/catalog/product_card'
import { ServiceSummary } from '~/components/catalog/service_summary'
import { collectionsOf, type Store } from '~/components/catalog/store_page'

/*
 * What a store's home shows (docs/08 §2.2, §3.1 "Store home"; 01 FR-SRCH-003, FR-SHOP-016): the
 * body of `/shops/{shopSlug}` (`storefront/shop`) and of the preview its members open before it is
 * published (`seller/store_preview`), so both are one design. The cover, or a plain band in the
 * footer's blue with the name's first letter when the owner has given none; the logo, only when
 * given; the name, district, description and links; "Shop all products"; a tile for each category
 * when it sells in two or more; its newest products; then how it delivers, takes payment and takes
 * returns, and how to reach it. A section with nothing to show is left out, so a store with one
 * product reads as whole.
 */
export type StoreCategory = { slug: string; name: string; children: StoreCategory[] }

function CoverFallback({ name }: { name: string }) {
  return (
    <div aria-hidden="true" className="bg-footer text-footer-foreground relative h-full w-full">
      <span className="border-footer-foreground/10 absolute -top-24 -right-10 size-64 rounded-full border-[2.5rem] md:size-96 md:border-[3.5rem]" />
      <span className="border-footer-foreground/10 absolute -bottom-32 left-1/3 size-56 rounded-full border-[2rem]" />
      <span className="font-display text-footer-foreground/15 absolute right-6 -bottom-4 text-[9rem] leading-none font-bold uppercase select-none md:right-12 md:text-[14rem]">
        {Array.from(name.trim())[0]}
      </span>
    </div>
  )
}

export function StoreHome({
  productsPath,
  store,
  url,
  arrivals,
  categories,
  preview = false,
}: {
  // The catalogue, which the button and the tiles lead to.
  productsPath: string
  store: Store
  // The store's public address, for the message a customer sends about it.
  url: string
  arrivals: ListingCard[]
  categories: StoreCategory[]
  // For the shop's members: the products are shown but not links, since a draft's have no page.
  preview?: boolean
}) {
  const cover = store.banner?.src ? store.banner : null
  const logo = store.logo?.src ? store.logo : null
  const collections = collectionsOf(categories)

  return (
    <div className="mx-auto max-w-7xl pt-2 pb-4">
      <header>
        <div className="bg-surface-media -mx-4 -mt-4 aspect-[2/1] overflow-hidden sm:aspect-[3/1] md:mx-0 md:mt-0 md:aspect-[4/1] md:rounded-2xl">
          {cover ? (
            <img
              src={cover.src}
              srcSet={cover.srcset}
              sizes="(min-width: 80rem) 80rem, 100vw"
              alt=""
              fetchPriority="high"
              decoding="async"
              className="h-full w-full object-cover"
            />
          ) : (
            <CoverFallback name={store.name} />
          )}
        </div>
        {logo ? (
          <img
            src={logo.src}
            srcSet={logo.srcset}
            sizes="(min-width: 48rem) 7rem, 5rem"
            alt=""
            width={112}
            height={112}
            decoding="async"
            className="bg-surface-media border-background relative -mt-10 size-20 rounded-2xl border-4 object-cover md:-mt-14 md:ml-6 md:size-28"
          />
        ) : null}
        <div className="mt-4 flex flex-col gap-5 md:mt-6 md:flex-row md:items-end md:justify-between md:gap-10">
          <div className="min-w-0">
            <h1
              tabIndex={-1}
              className="font-display text-3xl leading-tight font-semibold tracking-tight break-words outline-none md:text-5xl"
            >
              {store.name}
            </h1>
            {store.district ? (
              <p className="text-muted-foreground mt-2 flex items-center gap-1.5 text-sm">
                <MapPinIcon aria-hidden="true" className="size-4 shrink-0" />
                {t('storefront.store.based_in', { district: store.district.name })}
              </p>
            ) : null}
            {store.description ? (
              <p className="mt-4 max-w-prose text-base break-words whitespace-pre-line">
                {store.description}
              </p>
            ) : null}
            <ShopLinks
              className="mt-4"
              social={store.social}
              shop={store.name}
              message={t('common.shop_links.about_shop', { url })}
            />
          </div>
          {arrivals.length > 0 ? (
            <Button asChild size="lg" className="h-12 w-full shrink-0 px-6 text-base md:w-auto">
              <Link href={productsPath}>{t('storefront.store.shop_all')}</Link>
            </Button>
          ) : null}
        </div>
      </header>

      {collections.length > 1 ? (
        <section aria-labelledby="store-categories" className="mt-12 md:mt-20">
          <h2 id="store-categories" className={`${SECTION_HEADING} mb-6 md:mb-8`}>
            {t('storefront.home.categories')}
          </h2>
          <CategoryTiles
            tiles={collections.map((category) => ({
              key: category.slug,
              name: category.name,
              href: listingUrl(productsPath, { ...EMPTY_LISTING_STATE, category: category.slug }),
            }))}
          />
        </section>
      ) : null}

      {arrivals.length > 0 ? (
        <section aria-labelledby="store-arrivals" className="mt-12 md:mt-20">
          <h2 id="store-arrivals" className={`${SECTION_HEADING} mb-6 md:mb-8`}>
            {t('storefront.home.new_arrivals')}
          </h2>
          <ArrivalsGrid cards={arrivals} onStorePage linked={!preview} />
        </section>
      ) : null}

      <section aria-labelledby="store-service" className="mt-12 max-w-3xl md:mt-20">
        <h2
          id="store-service"
          className="font-display mb-3 text-2xl leading-tight font-semibold tracking-tight"
        >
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
  )
}
