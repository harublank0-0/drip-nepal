import { Head } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { ChevronRightIcon } from 'lucide-react'
import type { InertiaProps } from '~/types'
import { t } from '~/lib/i18n'
import { PageSeo } from '~/components/seo/page_seo'
import { SocialMeta } from '~/components/seo/social_meta'
import { ListingBrowser, type ListingProps } from '~/components/catalog/listing_browser'

/*
 * The storefront listing pages (docs/08 §2.2, §3.1, §11.1; R1-S part 3d-i):
 * `/men`, `/women`, the navigation entries, `/c/{categorySlug}` and
 * `/search`. The server reads every filter from the URL and decides the
 * canonical link and robots tag (part 3d-i-a). This page renders the
 * breadcrumbs and the heading; the filters, the toolbar, the grid and the page
 * links are `ListingBrowser`'s, with the search field on `/search`.
 */
type Props = InertiaProps<
  ListingProps & {
    base: {
      kind: 'navigation' | 'category' | 'search'
      path: string
      heading: string
      breadcrumbs: { label: string; href: string }[]
    }
    seo: { canonical: string; noindex: boolean }
  }
>

const HEADING_ID = 'listing-heading'

export default function Listing({ base, seo, ...listing }: Props) {
  const isSearch = base.kind === 'search'
  const heading = isSearch ? t('storefront.listing.search_heading') : base.heading
  const breadcrumbs = isSearch
    ? [{ label: t('storefront.listing.search_breadcrumb'), href: '/search' }]
    : base.breadcrumbs

  return (
    <>
      <Head title={heading} />
      <SocialMeta title={heading} />
      <PageSeo canonical={seo.canonical} noindex={seo.noindex} />
      <div className="mx-auto max-w-7xl py-4">
        {breadcrumbs.length > 0 ? (
          <nav aria-label={t('storefront.listing.breadcrumb')} className="mb-3 text-sm">
            <ol className="text-muted-foreground flex flex-wrap items-center gap-1">
              <li>
                <Link href="/" className="hover:underline">
                  {t('storefront.listing.home')}
                </Link>
              </li>
              {breadcrumbs.map((crumb, index) => (
                <li key={crumb.href} className="flex items-center gap-1">
                  <ChevronRightIcon aria-hidden="true" className="size-3.5" />
                  {index === breadcrumbs.length - 1 ? (
                    <span aria-current="page" className="text-foreground">
                      {crumb.label}
                    </span>
                  ) : (
                    <Link href={crumb.href} className="hover:underline">
                      {crumb.label}
                    </Link>
                  )}
                </li>
              ))}
            </ol>
          </nav>
        ) : null}
        <h1
          id={HEADING_ID}
          tabIndex={-1}
          className={
            isSearch
              ? 'font-display mb-3 text-3xl leading-tight font-semibold tracking-tight break-words outline-none md:text-4xl'
              : 'font-display mb-5 text-4xl leading-tight font-semibold tracking-tight break-words outline-none md:text-5xl'
          }
        >
          {heading}
        </h1>
        <ListingBrowser
          path={base.path}
          headingId={HEADING_ID}
          withSearch={isSearch}
          empty={{
            heading: t('storefront.listing.empty_heading'),
            body: t('storefront.listing.empty_body'),
            refinedBody: t('storefront.listing.empty_refined_body'),
          }}
          listing={listing.listing}
          query={listing.query}
          facets={listing.facets}
          brands={listing.brands}
          categories={listing.categories}
          suggestions={listing.suggestions}
        />
      </div>
    </>
  )
}
