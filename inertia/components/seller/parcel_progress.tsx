import { CheckIcon } from 'lucide-react'
import { parcelProgress, type ProgressState, type ProgressStop } from '@shared/ui/parcel_progress'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'

/*
 * How far the parcel is, in one line of stops (docs/08 §4.3 `ParcelProgress`; `parcelProgress`): a
 * tick for each it has passed, a ring for the one it is at. Where there is no room for five names
 * only that one shows its name; a screen reader hears them all, each with its state in words.
 */
const STOP_LABEL: Record<ProgressStop, Parameters<typeof t>[0]> = {
  placed: 'seller.order.progress.placed',
  accepted: 'seller.order.progress.accepted',
  ready: 'seller.order.progress.ready',
  on_the_way: 'seller.order.progress.on_the_way',
  delivered: 'seller.order.progress.delivered',
  returning: 'seller.order.progress.returning',
  returned: 'seller.order.progress.returned',
}

const STATE_LABEL: Record<ProgressState, Parameters<typeof t>[0]> = {
  done: 'seller.order.progress.state_done',
  now: 'seller.order.progress.state_now',
  to_come: 'seller.order.progress.state_to_come',
}

export function ParcelProgress({
  orderStatus,
  parcel,
}: {
  orderStatus: string
  parcel: string | null
}) {
  const way = parcelProgress(orderStatus, parcel)
  if (way.length === 0) return null
  // The stop whose name shows where there is room for one: where it is, or where it arrived.
  const named = way.findLast(({ state }) => state !== 'to_come')?.stop
  return (
    <ol aria-label={t('seller.order.progress.label')} className="@container/progress flex">
      {way.map(({ stop, state }, index) => (
        <li key={stop} className="relative flex min-w-0 flex-1 flex-col items-center gap-1.5">
          {index > 0 && (
            <span
              aria-hidden="true"
              className={cn(
                'absolute top-2.5 right-[calc(50%+0.875rem)] left-[calc(-50%+0.875rem)] h-px',
                state === 'to_come' ? 'bg-border' : 'bg-foreground'
              )}
            />
          )}
          <span
            aria-hidden="true"
            className={cn(
              'flex size-5 items-center justify-center rounded-full border',
              state === 'done' && 'border-foreground bg-foreground text-background',
              state === 'now' && 'border-foreground bg-card border-4',
              state === 'to_come' && 'border-input bg-card'
            )}
          >
            {state === 'done' && <CheckIcon className="size-3" />}
          </span>
          <span
            className={cn(
              'text-center text-xs whitespace-nowrap',
              state === 'to_come' ? 'text-muted-foreground' : 'font-medium',
              stop !== named && 'sr-only @md/progress:not-sr-only'
            )}
          >
            {t(STOP_LABEL[stop])}
            <span className="sr-only">{t(STATE_LABEL[state])}</span>
          </span>
        </li>
      ))}
    </ol>
  )
}
