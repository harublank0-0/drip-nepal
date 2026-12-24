import { ArrowDownRightIcon, ArrowUpRightIcon } from 'lucide-react'
import { Link } from '@adonisjs/inertia/react'
import { formatWorkspaceNPR } from '@shared/format/money'
import { salesChange } from '@shared/ui/sales_period'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'
import { changeText, comparedText, type Day, type Money } from '~/components/seller/today/day_text'

/*
 * What the shop sold in the period (01 AC-FR-SHOP-017-2 to -6; docs/08 §2.5): the four figures as
 * one band, net sales first, each with how it moved against the period before. The arrow only
 * repeats the words. Each opens the orders it adds up: the same days, the same channel, and only
 * the orders that count as a sale (`sold`, 06 §6.3). An average without orders is "—", said in
 * words to a screen reader. The reports show the same band without the period before (`previous`).
 */
export type SalesTotals = {
  orders: number
  units: number
  net_sales: Money
  average_order: Money | null
}

export type Cash = {
  to_collect: { orders: number; amount: Money }
  collected_by_courier: Money
  collected_by_shop: Money
}

const count = (value: number) => t('seller.today.number', { count: value })

// As large as `--figure`, or as its box takes: an amount in crores must not run out of it.
const fittedSize = (text: string) =>
  `min(var(--figure), ${Math.round(1700 / Math.max(text.length, 1)) / 10}cqi)`

export function SalesFigures({
  shopSlug,
  day,
  totals,
  previous,
}: {
  shopSlug: string
  day: Day
  totals: SalesTotals
  previous?: SalesTotals
}) {
  const figures = [
    {
      key: 'net_sales',
      label: t('seller.today.net_sales'),
      now: totals.net_sales.amount_minor,
      before: previous?.net_sales.amount_minor ?? null,
      print: formatWorkspaceNPR,
    },
    {
      key: 'orders',
      label: t('seller.today.orders'),
      now: totals.orders,
      before: previous?.orders ?? null,
      print: count,
    },
    {
      key: 'units',
      label: t('seller.today.units'),
      now: totals.units,
      before: previous?.units ?? null,
      print: count,
    },
    {
      key: 'average',
      label: t('seller.today.average'),
      now: totals.average_order?.amount_minor ?? null,
      before: previous?.average_order?.amount_minor ?? null,
      print: formatWorkspaceNPR,
    },
  ]
  const opens = {
    sold: 'true',
    from: day.from,
    to: day.to,
    ...(day.channel === null ? {} : { channel: day.channel }),
  }
  return (
    <section aria-labelledby="figures-heading" className="bg-card rounded-md border">
      <h2 id="figures-heading" className="sr-only">
        {t('seller.today.figures_heading')}
      </h2>
      <dl className="grid grid-cols-2 lg:grid-cols-[1.6fr_1fr_1fr_1.3fr]">
        {figures.map((figure, index) => {
          const printed = figure.now === null ? '' : figure.print(figure.now)
          const change = salesChange(figure.now, figure.before)
          const up = change.kind === 'amount' || (change.kind === 'percent' && change.up)
          const moved = change.kind === 'amount' || change.kind === 'percent'
          const Arrow = up ? ArrowUpRightIcon : ArrowDownRightIcon
          return (
            <div
              key={figure.key}
              className={cn(
                '@container hover:bg-accent focus-within:bg-accent relative p-4',
                index === 0 && 'max-lg:col-span-full max-lg:border-b',
                index === 1 && 'lg:border-l',
                index === 2 && 'border-l',
                // An amount like NPR 1,12,450 needs a row of its own until the page is wide.
                index === 3 && 'max-lg:col-span-full max-lg:border-t lg:border-l'
              )}
            >
              <dt className="text-muted-foreground text-sm">
                <Link
                  route="seller.orders"
                  routeParams={{ shopSlug }}
                  qs={opens}
                  className="after:absolute after:inset-0"
                >
                  {figure.label}
                </Link>
              </dt>
              <dd
                className={cn(
                  'leading-tight font-semibold tracking-tight tabular-nums',
                  index === 0
                    ? '[--figure:1.875rem] md:[--figure:2.25rem]'
                    : '[--figure:1.25rem] md:[--figure:1.5rem]'
                )}
                style={{ fontSize: fittedSize(printed) }}
              >
                {figure.now === null ? (
                  <>
                    <span aria-hidden="true">{t('seller.today.no_average')}</span>
                    <span className="sr-only">{t('seller.today.no_average_words')}</span>
                  </>
                ) : (
                  printed
                )}
              </dd>
              {previous && (
                <dd className="text-muted-foreground mt-1 flex items-start gap-1 text-xs">
                  {moved && <Arrow aria-hidden="true" className="mt-px size-3.5 shrink-0" />}
                  {changeText(change, figure.print)}
                </dd>
              )}
            </div>
          )
        })}
      </dl>
      <div className="text-muted-foreground flex flex-wrap items-start justify-between gap-x-6 border-t px-4 py-2 text-xs">
        {previous && <p className="py-1">{comparedText(day)}</p>}
        <details>
          <summary className="cursor-pointer py-3 underline underline-offset-4 md:py-1">
            {t('seller.today.counted_heading')}
          </summary>
          <p className="mt-2 max-w-prose">{t('seller.today.counted_body')}</p>
        </details>
      </div>
    </section>
  )
}
