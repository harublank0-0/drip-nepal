import type { ReactNode } from 'react'
import { Head } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { EyeIcon } from 'lucide-react'
import type { InertiaProps } from '~/types'
import type { ListingProps } from '~/components/catalog/listing_browser'
import { StorePage, type Store } from '~/components/catalog/store_page'
import RootLayout from '~/layouts/root_layout'
import { t } from '~/lib/i18n'

/*
 * `/seller/{shopSlug}/preview` (docs/08 §2.5; 01 AC-FR-SHOP-016-8; store part S4b): the shop's
 * store as customers will see it, for the shop's members, before it is published and after. The
 * same `StorePage` as the store's own address, with the search and the filters working on this
 * page's address, and without the seller layout, so it stands at the width customers see. A bar
 * says what it is and leads back to the settings; the products are shown but open nothing here.
 * The bar scrolls away with the page, however many lines it takes, so the listing's toolbar sticks
 * to the top of the window: there is no header here to stick under (`--header-h`).
 */
type Props = InertiaProps<
  ListingProps & {
    base: { path: string; heading: string }
    store: Store
    seo: { canonical: string; noindex: boolean }
    store_url: string
    published: boolean
  }
>

export default function StorePreview({
  base,
  store,
  store_url: url,
  published,
  ...listing
}: Props) {
  return (
    <div className="[--header-h:0rem]">
      <Head title={t('seller.store.preview_title', { name: store.name })} />
      <aside aria-label={t('seller.store.preview')} className="bg-foreground text-background">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 px-4 py-1 text-sm md:px-6">
          <EyeIcon aria-hidden="true" className="size-4 shrink-0" />
          <p className="min-w-0 flex-1 py-2">
            {t(published ? 'seller.store.preview_published' : 'seller.store.preview_draft')}
          </p>
          <Link
            route="seller.settings"
            routeParams={{ shopSlug: store.slug }}
            className="focus-visible:outline-background inline-flex min-h-11 items-center underline underline-offset-4 focus-visible:outline-2"
          >
            {t('seller.store.preview_back')}
          </Link>
        </div>
      </aside>
      <main id="main" className="px-4 py-4 md:px-6">
        <StorePage
          path={base.path}
          store={store}
          url={url}
          preview
          listing={listing.listing}
          query={listing.query}
          facets={listing.facets}
          brands={listing.brands}
          categories={listing.categories}
          suggestions={listing.suggestions}
        />
      </main>
    </div>
  )
}

// No seller layout: the page is the store's, at the width customers see it.
StorePreview.layout = (page: ReactNode) => <RootLayout>{page}</RootLayout>
