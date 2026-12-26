import type { ReactNode } from 'react'
import { Link } from '@adonisjs/inertia/react'
import { EyeIcon } from 'lucide-react'
import { t } from '~/lib/i18n'

/*
 * Around the two pages of a store's preview (docs/08 §2.5; 01 AC-FR-SHOP-016-8; store part S4b):
 * a bar that says what this is and leads back to the settings, then the page without the seller
 * layout, so it stands at the width customers see. The bar scrolls away with the page, however
 * many lines it takes, so the listing's toolbar sticks to the top of the window: there is no
 * header here to stick under (`--header-h`).
 */
export function StorePreviewFrame({
  slug,
  published,
  children,
}: {
  slug: string
  published: boolean
  children: ReactNode
}) {
  return (
    <div className="[--header-h:0rem]">
      <aside aria-label={t('seller.store.preview')} className="bg-foreground text-background">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 px-4 py-1 text-sm md:px-6">
          <EyeIcon aria-hidden="true" className="size-4 shrink-0" />
          <p className="min-w-0 flex-1 py-2">
            {t(published ? 'seller.store.preview_published' : 'seller.store.preview_draft')}
          </p>
          <Link
            route="seller.settings"
            routeParams={{ shopSlug: slug }}
            className="focus-visible:outline-background inline-flex min-h-11 items-center underline underline-offset-4 focus-visible:outline-2"
          >
            {t('seller.store.preview_back')}
          </Link>
        </div>
      </aside>
      <main id="main" className="px-4 py-4 md:px-6">
        {children}
      </main>
    </div>
  )
}
