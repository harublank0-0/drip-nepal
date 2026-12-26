import { Head } from '@inertiajs/react'
import { storefrontPaths } from '@shared/ui/storefront_paths'
import type { InertiaProps } from '~/types'
import type { ListingProps } from '~/components/catalog/listing_browser'
import { StoreCatalogue, type Store } from '~/components/catalog/store_page'
import { PageSeo } from '~/components/seo/page_seo'
import { SocialMeta } from '~/components/seo/social_meta'
import { t } from '~/lib/i18n'

/*
 * A store's catalogue `/shops/{shopSlug}/products` (docs/08 §2.2, §3.1; 01 FR-SRCH-003,
 * FR-SHOP-016). What it shows is `StoreCatalogue`; what it says to search engines and to the apps
 * a link is pasted in is here.
 */
type Props = InertiaProps<
  ListingProps & {
    base: { path: string; heading: string }
    store: Store
    seo: { canonical: string; noindex: boolean }
  }
>

export default function ShopProducts({ base, store, seo, ...listing }: Props) {
  const title = t('storefront.store.catalogue_title', { shop: store.name })
  return (
    <>
      <Head title={title} />
      <SocialMeta
        title={title}
        description={store.description ?? undefined}
        image={store.banner?.src || store.logo?.src || null}
      />
      <PageSeo canonical={seo.canonical} noindex={seo.noindex} />
      <StoreCatalogue
        path={base.path}
        homePath={storefrontPaths(store.slug).home}
        store={store}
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
