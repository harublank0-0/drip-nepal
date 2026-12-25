import { ChevronRightIcon } from 'lucide-react'
import { Link } from '@adonisjs/inertia/react'
import { formatDateTime } from '@shared/format/date'
import { waited } from '@shared/ui/waited'
import { t } from '~/lib/i18n'

/*
 * What waits for the shop (01 FR-SHOP-017; docs/08 §2.5 root row), in the server's order, the most
 * pressing first. Each line says how many, since when the oldest waits and what to do, and opens
 * the list its count counted, with the same filter. A kind with nothing waiting is not shown.
 */
export type WorkKind =
  | 'to_confirm'
  | 'delivery_failed'
  | 'booking_problem'
  | 'ready_for_pickup'
  | 'to_pack'
  | 'cod_missing'
  | 'returning'
  | 'low_stock'

export type Work = {
  items: { kind: WorkKind; count: number; is_capped: boolean; since: string | null }[]
  confirm_by: string | null
}

type TextKey = Parameters<typeof t>[0]

type WorkText = {
  title: TextKey
  next: TextKey
  route: 'seller.orders' | 'seller.delivery' | 'seller.inventory'
  qs: Record<string, string>
}

const WORK: Record<WorkKind, WorkText> = {
  to_confirm: {
    title: 'seller.today.work.to_confirm',
    next: 'seller.today.work.to_confirm_next',
    route: 'seller.orders',
    qs: { status: 'awaiting_acceptance' },
  },
  delivery_failed: {
    title: 'seller.today.work.delivery_failed',
    next: 'seller.today.work.delivery_failed_next',
    route: 'seller.delivery',
    qs: { step: 'delivery_failed' },
  },
  booking_problem: {
    title: 'seller.today.work.booking_problem',
    next: 'seller.today.work.booking_problem_next',
    route: 'seller.delivery',
    qs: { step: 'booking_problem' },
  },
  ready_for_pickup: {
    title: 'seller.today.work.ready_for_pickup',
    next: 'seller.today.work.ready_for_pickup_next',
    route: 'seller.delivery',
    qs: { step: 'ready_for_pickup' },
  },
  to_pack: {
    title: 'seller.today.work.to_pack',
    next: 'seller.today.work.to_pack_next',
    route: 'seller.delivery',
    qs: { step: 'to_pack' },
  },
  cod_missing: {
    title: 'seller.today.work.cod_missing',
    next: 'seller.today.work.cod_missing_next',
    route: 'seller.orders',
    qs: { cod_missing: 'true' },
  },
  returning: {
    title: 'seller.today.work.returning',
    next: 'seller.today.work.returning_next',
    route: 'seller.delivery',
    qs: { step: 'returning' },
  },
  low_stock: {
    title: 'seller.today.work.low_stock',
    next: 'seller.today.work.low_stock_next',
    route: 'seller.inventory',
    qs: { status: 'published', low_stock: 'true' },
  },
}

const WAITED = {
  minutes: 'seller.today.work.waited_minutes',
  hours: 'seller.today.work.waited_hours',
  days: 'seller.today.work.waited_days',
} as const

export function WorkList({
  shopSlug,
  work,
  readAt,
}: {
  shopSlug: string
  work: Work
  readAt: string
}) {
  const waiting = work.items.filter((item) => item.count > 0)
  const overdue = work.confirm_by !== null && work.confirm_by <= readAt
  return (
    <section aria-labelledby="work-heading" className="bg-card rounded-md border">
      <h2 id="work-heading" className="px-4 pt-4 pb-2 font-medium">
        {t('seller.today.work_heading')}
      </h2>
      {waiting.length === 0 ? (
        <p className="text-muted-foreground px-4 pb-4 text-sm">{t('seller.today.work_none')}</p>
      ) : (
        <ul className="divide-y border-t">
          {waiting.map((item) => {
            const { title, next, route, qs } = WORK[item.kind]
            const wait = item.since === null ? null : waited(item.since, readAt)
            return (
              <li key={item.kind}>
                <Link
                  route={route}
                  routeParams={{ shopSlug }}
                  qs={qs}
                  className="hover:bg-accent flex min-h-14 items-center gap-4 px-4 py-2.5"
                >
                  <span className="min-w-9 text-2xl font-semibold tabular-nums">
                    {t(item.is_capped ? 'seller.table.count_capped' : 'seller.table.count', {
                      count: item.count,
                    })}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{t(title, { count: item.count })}</span>
                    {item.kind === 'to_confirm' && work.confirm_by !== null && (
                      <span
                        className={
                          overdue
                            ? 'text-destructive block text-sm font-medium'
                            : 'text-foreground block text-sm'
                        }
                      >
                        {t(
                          overdue
                            ? 'seller.today.work.confirm_overdue'
                            : 'seller.today.work.confirm_by',
                          { time: formatDateTime(work.confirm_by) }
                        )}
                      </span>
                    )}
                    <span className="text-muted-foreground block text-sm">
                      {wait === null
                        ? t(next)
                        : t('seller.today.work.next_and_waited', {
                            next: t(next),
                            waited: t(WAITED[wait.unit], { count: wait.count }),
                          })}
                    </span>
                  </span>
                  <ChevronRightIcon
                    aria-hidden="true"
                    className="text-muted-foreground size-5 shrink-0"
                  />
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
