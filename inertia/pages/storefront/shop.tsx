import { Head } from '@inertiajs/react'
import type { InertiaProps } from '~/types'
import { StoreHome, type StoreCategory } from '~/components/catalog/store_home'
import type { ListingCard } from '~/components/catalog/product_card'
import type { Store } from '~/components/catalog/store_page'
import { PageSeo } from '~/components/seo/page_seo'
import { SocialMeta } from '~/components/seo/social_meta'

/*
 * A store's home `/shops/{shopSlug}` (docs/08 §2.2, §3.1; 01 FR-SRCH-003, FR-SHOP-016): the
 * permanent link its owner shares. What it shows is `StoreHome`; what it says to search engines
 * and to the apps a link is pasted in is here.
 */
type Props = InertiaProps<{
  base: { path: string; products_path: string }
  store: Store
  new_arrivals: ListingCard[]
  categories: StoreCategory[]
  seo: { canonical: string; noindex: boolean }
}>

export default function Shop({ base, store, new_arrivals, categories, seo }: Props) {
  return (
    <>
      <Head title={store.name} />
      <SocialMeta
        title={store.name}
        description={store.description ?? undefined}
        image={store.banner?.src || store.logo?.src || null}
      />
      <PageSeo canonical={seo.canonical} noindex={seo.noindex} />
      <StoreHome
        productsPath={base.products_path}
        store={store}
        url={seo.canonical}
        arrivals={new_arrivals}
        categories={categories}
      />
    </>
  )
}
