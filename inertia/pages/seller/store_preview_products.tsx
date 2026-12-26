import type { ReactNode } from 'react'
import { Head } from '@inertiajs/react'
import type { InertiaProps } from '~/types'
import type { ListingProps } from '~/components/catalog/listing_browser'
import { StoreCatalogue, type Store } from '~/components/catalog/store_page'
import { StorePreviewFrame } from '~/components/seller/store_preview_frame'
import RootLayout from '~/layouts/root_layout'
import { t } from '~/lib/i18n'

/*
 * `/seller/{shopSlug}/preview/products` (docs/08 §2.5; 01 AC-FR-SHOP-016-8): the preview of the
 * shop's catalogue, the same `StoreCatalogue` as the public one, with the search and the filters
 * working on this page's address; the products are shown but open nothing here.
 */
type Props = InertiaProps<
  ListingProps & {
    base: { path: string; heading: string }
    store: Store
    seo: { canonical: string; noindex: boolean }
    published: boolean
  }
>

export default function StorePreviewProducts({ base, store, published, ...listing }: Props) {
  return (
    <StorePreviewFrame slug={store.slug} published={published}>
      <Head title={t('seller.store.preview_title', { name: store.name })} />
      <StoreCatalogue
        path={base.path}
        homePath={base.path.replace(/\/products$/, '')}
        store={store}
        preview
        listing={listing.listing}
        query={listing.query}
        facets={listing.facets}
        brands={listing.brands}
        categories={listing.categories}
        suggestions={listing.suggestions}
      />
    </StorePreviewFrame>
  )
}

// No seller layout: the page is the store's, at the width customers see it.
StorePreviewProducts.layout = (page: ReactNode) => <RootLayout>{page}</RootLayout>
