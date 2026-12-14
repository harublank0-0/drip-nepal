import { CheckIcon } from 'lucide-react'
import type { Progress } from '@shared/ui/order_tracking'
import { t } from '~/lib/track_text'
import { cn } from '~/lib/utils'

/*
 * The bar above a package (docs/08 §3.1; T-UI-068): Placed, Confirmed, Shipped,
 * Delivered, each reached step filled and ticked. The current step carries
 * `aria-current="step"`, and each says "done" or "not yet" to a screen reader,
 * so the colour is not the only sign (08 §9.1).
 */
export function OrderProgress({ steps }: { steps: Progress }) {
  return (
    <ol className="grid grid-cols-4 gap-1.5 sm:gap-2" aria-label={t('track.progress.label')}>
      {steps.map(({ step, reached, current }) => (
        <li
          key={step}
          className="flex min-w-0 flex-col gap-2"
          aria-current={current ? 'step' : undefined}
        >
          <span
            aria-hidden="true"
            className={cn('h-1.5 rounded-full', reached ? 'bg-primary' : 'bg-muted')}
          />
          <span
            className={cn(
              // On a phone the tick sits above the name, which then has the whole column.
              'flex flex-col items-start gap-0.5 text-xs font-medium sm:flex-row sm:items-center sm:gap-1',
              reached ? 'text-foreground' : 'text-muted-foreground'
            )}
          >
            {/* Kept as a gap on a phone when not reached, so the names stay level. */}
            <CheckIcon
              aria-hidden="true"
              className={cn('size-3 shrink-0', !reached && 'invisible sm:hidden')}
            />
            <span className="min-w-0 break-words">{t(`track.progress.${step}`)}</span>
            <span className="sr-only">
              {' '}
              {reached ? t('track.progress.done') : t('track.progress.not_yet')}
            </span>
          </span>
        </li>
      ))}
    </ol>
  )
}
