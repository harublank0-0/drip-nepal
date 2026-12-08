import { CheckIcon, CircleAlertIcon } from 'lucide-react'
import { stockLevel } from '@shared/ui/buy_bar'
import { t } from '~/lib/i18n'

/*
 * What the page can say about stock once a variant is chosen (docs/08 §4.3
 * `StockBadge`, §11.2): "In stock", or "Only N left" at 3 or fewer, with an
 * icon and text in a tone, never colour alone (SC 1.4.1). The figure is the
 * server's `available_capped`, never a client counter, and nothing is said
 * before a full choice or for a sold-out variant (the add button's place
 * says "Sold out"). It is not a live region: the choice itself is announced
 * with its stock (`storefront.product.selected_full`).
 */
export function StockBadge({
  variant,
}: {
  variant: { in_stock: boolean; available_capped: number } | null
}) {
  const level = stockLevel(variant)
  if (!level || !variant) return null
  return level === 'low' ? (
    <p className="text-warning flex items-center gap-1.5 text-sm font-medium">
      <CircleAlertIcon aria-hidden="true" className="size-4 shrink-0" />
      {t('storefront.product.only_left', { count: variant.available_capped })}
    </p>
  ) : (
    <p className="text-success flex items-center gap-1.5 text-sm font-medium">
      <CheckIcon aria-hidden="true" className="size-4 shrink-0" />
      {t('storefront.product.stock_in')}
    </p>
  )
}
