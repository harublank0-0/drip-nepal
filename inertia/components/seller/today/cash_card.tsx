import { Link } from '@adonisjs/inertia/react'
import { formatWorkspaceNPR } from '@shared/format/money'
import { t } from '~/lib/i18n'
import { periodText, type Day } from '~/components/seller/today/day_text'
import type { Cash } from '~/components/seller/today/sales_figures'

/*
 * The cash on delivery, apart from the sales (01 AC-FR-SHOP-017-8): what is still to be collected,
 * and what was collected in the period, by how the parcel went. What a courier has passed on, what it
 * still owes and the last payout are recorded nowhere before the ledger, so they say so and why,
 * and never a number. Each amount opens its orders on the Cash page (`/finance`), which add up to it:
 * what is still to come is of every channel, as here.
 */
const LINK = 'text-link inline-block py-2 underline underline-offset-4 md:py-0.5'

export function CashCard({ shopSlug, day, cash }: { shopSlug: string; day: Day; cash: Cash }) {
  const period = {
    from: day.from,
    to: day.to,
    ...(day.channel === null ? {} : { channel: day.channel }),
  }
  const collected = [
    {
      state: 'by_shop',
      label: t('seller.today.cash.by_shop'),
      value: cash.collected_by_shop,
    },
    {
      state: 'by_courier',
      label: t('seller.today.cash.by_courier'),
      value: cash.collected_by_courier,
    },
  ]
  return (
    <section aria-labelledby="cash-heading" className="bg-card rounded-md border p-4">
      <h2 id="cash-heading" className="font-medium">
        {t('seller.today.cash_heading')}
      </h2>
      <dl className="mt-2 text-sm">
        <dt>
          <Link
            route="seller.finance"
            routeParams={{ shopSlug }}
            qs={{ state: 'to_collect' }}
            className={LINK}
          >
            {t('seller.today.cash.to_collect')}
          </Link>
        </dt>
        <dd className="text-2xl font-semibold tracking-tight tabular-nums">
          {formatWorkspaceNPR(cash.to_collect.amount.amount_minor)}
        </dd>
        <dd className="text-muted-foreground">
          {t('seller.today.cash.from_orders', { count: cash.to_collect.orders })}
        </dd>
      </dl>
      <h3 className="mt-4 border-t pt-3 text-sm font-medium">
        {t('seller.today.cash.collected', { period: periodText(day) })}
      </h3>
      <dl className="mt-1 space-y-1 text-sm">
        {collected.map(({ state, label, value }) => (
          <div key={state} className="flex items-baseline justify-between gap-3">
            <dt>
              <Link
                route="seller.finance"
                routeParams={{ shopSlug }}
                qs={{ state, ...period }}
                className={LINK}
              >
                {label}
              </Link>
            </dt>
            <dd className="font-medium whitespace-nowrap tabular-nums">
              {formatWorkspaceNPR(value.amount_minor)}
            </dd>
          </div>
        ))}
      </dl>
      <dl className="mt-4 space-y-1 border-t pt-3 text-sm">
        {(['seller.today.cash.owed', 'seller.today.cash.last_payout'] as const).map((label) => (
          <div key={label} className="flex items-baseline justify-between gap-3">
            <dt className="text-muted-foreground">{t(label)}</dt>
            <dd>{t('seller.today.cash.unavailable')}</dd>
          </div>
        ))}
      </dl>
      <p className="text-muted-foreground mt-2 text-xs">{t('seller.today.cash.why')}</p>
    </section>
  )
}
