import { t } from '~/lib/i18n'
import { useMoneyStyle } from '~/lib/money_style'
import { cn } from '~/lib/utils'

type Money = { amount_minor: number; currency: string }

/*
 * A price as the storefront shows it (docs/08 §4 `PriceTag`, §5.11): one
 * amount, or "Rs 1,299 – Rs 1,599" for a range, formatted by the shared
 * formatter of the surface only; a compare-at price struck through and announced as "was …". A reduced
 * price is the crimson accent (`text-brand`); the struck-through amount and its
 * "was" are what say it is a sale, so the colour is never the only signal.
 */
export function PriceTag({
  min,
  max,
  compareAt,
  className,
}: {
  min: Money
  max?: Money | null
  compareAt?: Money | null
  // The size of the amount, for a context that is not body text (a card: `text-sm`).
  className?: string
}) {
  const { format } = useMoneyStyle()
  const range = max && max.amount_minor !== min.amount_minor
  const price = range
    ? t('storefront.price.range', {
        min: format(min.amount_minor),
        max: format(max.amount_minor),
      })
    : format(min.amount_minor)
  const was = compareAt && compareAt.amount_minor > min.amount_minor ? compareAt : null
  return (
    <span className={cn('inline-flex flex-wrap items-baseline gap-x-2', className)}>
      <span className={cn('font-semibold tabular-nums', was && 'text-brand')}>{price}</span>
      {was ? (
        <s className="text-muted-foreground text-sm tabular-nums">
          <span className="sr-only">{t('storefront.price.was_label')} </span>
          {format(was.amount_minor)}
        </s>
      ) : null}
    </span>
  )
}
