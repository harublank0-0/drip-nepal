import { StoreIcon } from 'lucide-react'
import { storefrontPaths } from '@shared/ui/storefront_paths'
import { Button } from '~/components/ui/button'
import { t } from '~/lib/i18n'

/*
 * The way from the workspace to the shop's own store, as customers see it, in a tab of its own
 * (docs/08 §2.7; 01 FR-SHOP-016). Shown while the store is open (`current_shop.store_open`); before
 * that the settings have the preview. Its words give way to the icon on a narrow screen.
 */
export function StoreLink({ slug }: { slug: string }) {
  return (
    <Button asChild variant="ghost" className="h-11 shrink-0 px-3 md:h-8">
      <a href={storefrontPaths(slug).home} target="_blank" rel="noreferrer">
        <StoreIcon aria-hidden="true" />
        <span className="max-lg:sr-only">{t('seller.store.view_storefront')}</span>
        <span className="sr-only"> {t('common.new_tab')}</span>
      </a>
    </Button>
  )
}
