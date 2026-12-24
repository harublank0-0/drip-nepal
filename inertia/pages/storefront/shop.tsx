import { Head } from '@inertiajs/react'
import type { InertiaProps } from '~/types'
import type { ListingProps } from '~/components/catalog/listing_browser'
import { StorePage, type Store } from '~/components/catalog/store_page'
import { PageSeo } from '~/components/seo/page_seo'
import { SocialMeta } from '~/components/seo/social_meta'

/*
 * A store's own page `/shops/{shopSlug}` (docs/08 §2.2, §3.1; 01 FR-SRCH-003, FR-SHOP-016; store
 * part S3): the permanent link its owner shares. What it shows is `StorePage`; what it says to
 * search engines and to the apps a link is pasted in is here.
 */
type Props = InertiaProps<
  ListingProps & {
    base: { path: string; heading: string }
    store: Store
    seo: { canonical: string; noindex: boolean }
  }
>

export default function Shop({ base, store, seo, ...listing }: Props) {
  return (
    <>
      <Head title={store.name} />
      <SocialMeta
        title={store.name}
        description={store.description ?? undefined}
        image={store.banner?.src || store.logo?.src || null}
      />
      <PageSeo canonical={seo.canonical} noindex={seo.noindex} />
      <StorePage
        path={base.path}
        store={store}
        url={seo.canonical}
        listing={listing.listing}
        query={listing.query}
        facets={listing.facets}
        brands={listing.brands}
        categories={listing.categories}
        suggestions={listing.suggestions}
      />
    </>
  )
}
