import { useEffect, useState } from 'react'
import { Head, router } from '@inertiajs/react'
import { DownloadIcon } from 'lucide-react'
import type { SalesChannelKey } from '@shared/ui/sales_period'
import { defaultGroup, REPORT_MAX_DAYS, type ReportGroup } from '@shared/ui/sales_report'
import type { InertiaProps } from '~/types'
import { urlFor } from '~/client'
import { announce } from '~/lib/announce'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'
import {
  DeliveryOutcomes,
  OrderOutcomes,
  type Deliveries,
  type Outcomes,
} from '~/components/seller/reports/outcomes'
import { ProductsSold, type ReportProduct } from '~/components/seller/reports/products_sold'
import { SalesTable, type ReportRow } from '~/components/seller/reports/sales_table'
import { clockOf, daysText, periodText, type Day } from '~/components/seller/today/day_text'
import {
  ChannelPicker,
  channelText,
  PeriodPicker,
  type PeriodChoice,
} from '~/components/seller/today/period_picker'
import { SalesFigures, type SalesTotals } from '~/components/seller/today/sales_figures'
import { Button } from '~/components/ui/button'

/*
 * `/seller/{shopSlug}/reports` (docs/08 §2.5; 01 FR-SHOP-017), rendered in the browser in the seller
 * layout: what the shop sold in a period of up to a year by day, week or month, by product and size,
 * and what became of the orders and their parcels. The address holds the period, the channel and the
 * length of a row. The file has the lines behind the same net sales, for the same days and channel.
 */
type Props = InertiaProps<{
  day: Day
  by: ReportGroup
  totals: SalesTotals
  rows: ReportRow[]
  products: ReportProduct[]
  outcomes: Outcomes
  deliveries: Deliveries
  csv_too_long: boolean
}>

export default function SellerReports(props: Props) {
  const { day, by, totals, rows, products, outcomes, deliveries, current_shop: shop } = props
  const path = shop ? urlFor('seller.reports', { shopSlug: shop.slug }) : ''
  const busy = useVisitsTo(path)
  if (!shop) return null

  // `by` stays out of the address while it is the period's own choice, so another period has its own.
  function visit(choice: PeriodChoice, channel: SalesChannelKey | null, group?: ReportGroup) {
    router.get(
      path,
      {
        ...(choice.key === 'this_month' ? {} : { period: choice.key }),
        ...(choice.key === 'custom' ? { from: choice.from, to: choice.to } : {}),
        ...(channel === null ? {} : { channel }),
        ...(group === undefined ? {} : { by: group }),
      },
      {
        preserveState: true,
        preserveScroll: true,
        onSuccess: (page) => {
          const shown = page.props.day as Day
          announce(
            t('seller.today.shown', {
              period: periodText(shown),
              channel: channelText(shown.channel),
            })
          )
        },
      }
    )
  }
  const inForce: PeriodChoice = { key: day.key, from: day.from, to: day.to }
  const chosenGroup = by === defaultGroup(day) ? undefined : by
  const days = daysText(day)
  // Another period starts with the lists closed again.
  const shown = `${day.from} ${day.to} ${day.channel ?? ''} ${by}`

  return (
    <>
      <Head title={t('seller.reports.page_title', { name: shop.name })} />
      <div className="max-w-6xl space-y-6">
        <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <div>
            <h1
              tabIndex={-1}
              className="font-display text-3xl font-semibold tracking-tight outline-none md:text-4xl"
            >
              {t('seller.reports.heading')}
            </h1>
            <p className="text-muted-foreground mt-1 text-sm">
              {t('seller.reports.period_line', {
                period: days ?? periodText(day),
                time: clockOf(day.read_at),
              })}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <ChannelPicker
              channel={day.channel}
              onChange={(channel) => visit(inForce, channel, chosenGroup)}
            />
            <PeriodPicker
              day={day}
              maxDays={REPORT_MAX_DAYS}
              onChange={(choice) => visit(choice, day.channel)}
            />
            <Download shopSlug={shop.slug} day={day} tooLong={props.csv_too_long} />
          </div>
        </header>
        <div aria-busy={busy} className={cn('space-y-6', busy && 'opacity-60')}>
          <SalesFigures shopSlug={shop.slug} day={day} totals={totals} />
          <SalesTable
            key={`rows ${shown}`}
            shopSlug={shop.slug}
            day={day}
            by={by}
            rows={rows}
            totals={totals}
            onGroup={(group) =>
              visit(inForce, day.channel, group === defaultGroup(day) ? undefined : group)
            }
          />
          <ProductsSold key={`products ${shown}`} shopSlug={shop.slug} products={products} />
          <div className="grid items-start gap-6 lg:grid-cols-2">
            <OrderOutcomes shopSlug={shop.slug} day={day} outcomes={outcomes} />
            <DeliveryOutcomes deliveries={deliveries} />
          </div>
          <p className="text-muted-foreground max-w-prose text-sm">
            {t('seller.reports.refunds_unavailable')}
          </p>
        </div>
      </div>
    </>
  )
}

// A plain link: the browser saves the file, with the name the server gives it.
function Download({ shopSlug, day, tooLong }: { shopSlug: string; day: Day; tooLong: boolean }) {
  if (tooLong) {
    return (
      <p className="text-muted-foreground max-w-60 text-sm">{t('seller.reports.csv_too_long')}</p>
    )
  }
  const query = new URLSearchParams({
    from: day.from,
    to: day.to,
    ...(day.channel === null ? {} : { channel: day.channel }),
  })
  return (
    <Button asChild variant="outline" className="h-11 md:h-9">
      <a href={`${urlFor('exportShopSales', { shopSlug })}?${query}`} download>
        <DownloadIcon aria-hidden="true" />
        {t('seller.reports.csv')}
      </a>
    </Button>
  )
}

// Whether a visit that changes the report is under way: the figures shown are then the old ones.
function useVisitsTo(path: string) {
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const offStart = router.on('start', ({ detail: { visit } }) => {
      if (!visit.async && visit.url.pathname === path) setBusy(true)
    })
    const offFinish = router.on('finish', ({ detail: { visit } }) => {
      if (!visit.async) setBusy(false)
    })
    return () => {
      offStart()
      offFinish()
    }
  }, [path])
  return busy
}
