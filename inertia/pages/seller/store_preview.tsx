import type { ReactNode } from 'react'
import { Head } from '@inertiajs/react'
import type { InertiaProps } from '~/types'
import { StoreHome, type StoreCategory } from '~/components/catalog/store_home'
import type { ListingCard } from '~/components/catalog/product_card'
import type { Store } from '~/components/catalog/store_page'
import { StorePreviewFrame } from '~/components/seller/store_preview_frame'
import RootLayout from '~/layouts/root_layout'
import { t } from '~/lib/i18n'

/*
 * `/seller/{shopSlug}/preview` (docs/08 §2.5; 01 AC-FR-SHOP-016-8; store part S4b): the shop's
 * home as customers will see it, for the shop's members, before it is published and after. The
 * same `StoreHome` as the store's own address, whose button and tiles lead to the preview of the
 * catalogue; the products are shown but open nothing here.
 */
type Props = InertiaProps<{
  base: { path: string; products_path: string }
  store: Store
  new_arrivals: ListingCard[]
  categories: StoreCategory[]
  seo: { canonical: string; noindex: boolean }
  store_url: string
  published: boolean
}>

export default function StorePreview({
  base,
  store,
  new_arrivals,
  categories,
  store_url: url,
  published,
}: Props) {
  return (
    <StorePreviewFrame slug={store.slug} published={published}>
      <Head title={t('seller.store.preview_title', { name: store.name })} />
      <StoreHome
        productsPath={base.products_path}
        store={store}
        url={url}
        arrivals={new_arrivals}
        categories={categories}
        preview
      />
    </StorePreviewFrame>
  )
}

// No seller layout: the page is the store's, at the width customers see it.
StorePreview.layout = (page: ReactNode) => <RootLayout>{page}</RootLayout>
