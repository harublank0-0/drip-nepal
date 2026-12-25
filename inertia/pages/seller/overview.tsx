import { useEffect, useState } from 'react'
import { Head, router } from '@inertiajs/react'
import { CircleCheckIcon, RefreshCwIcon } from 'lucide-react'
import { toast } from 'sonner'
import type { SalesChannelKey } from '@shared/ui/sales_period'
import type { InertiaProps } from '~/types'
import { urlFor } from '~/client'
import { useQuietReload } from '~/hooks/use_quiet_reload'
import { announce } from '~/lib/announce'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'
import { StatusBadge } from '~/components/common/status_badge'
import { SetupChecklist, type ChecklistItem } from '~/components/seller/setup_checklist'
import type { ShopOrderListItem } from '~/components/seller/shop_orders_table'
import { BestSellersList, type BestSellers } from '~/components/seller/today/best_sellers'
import { CashCard } from '~/components/seller/today/cash_card'
import { clockOf, daysText, periodText, type Day } from '~/components/seller/today/day_text'
import {
  ChannelPicker,
  channelText,
  PeriodPicker,
  type PeriodChoice,
} from '~/components/seller/today/period_picker'
import { RecentOrders } from '~/components/seller/today/recent_orders'
import { SalesChart, type SalesBucket } from '~/components/seller/today/sales_chart'
import { SalesFigures, type Cash, type SalesTotals } from '~/components/seller/today/sales_figures'
import { WorkList, type Work } from '~/components/seller/today/work_list'
import { Button } from '~/components/ui/button'

/*
 * `/seller/{shopSlug}`, "Today" (docs/08 §2.5 root row; 01 FR-SHOP-017), rendered in the browser in
 * the seller layout. It answers three questions in this order: what the shop sold, what waits for
 * it, and how much money is still to come; then the chart, what sold best and the newest orders. Each part is there
 * only when the server sent its prop (`shopToday`): a member who may not read the figures sees no
 * zeros in their place.
 *
 * The period and the channel are in the address and change the figures, the chart, the best sellers
 * and the cash collected; the work, the cash to collect and the newest orders are always those of now. The page
 * reads itself again every minute while it is shown, and says when it last did.
 *
 * Until the shop is set up, the "before you can sell" list comes first (`SetupChecklist`). A shop
 * whose status opens no orders has that list alone, under its name.
 */
type Props = InertiaProps<{
  checklist: ChecklistItem[]
  day: Day
  sales?: { totals: SalesTotals; previous: SalesTotals; buckets: SalesBucket[] }
  cash?: Cash
  best_sellers?: BestSellers
  work?: Work
  recent_orders?: ShopOrderListItem[]
}>

const READ_AGAIN_MS = 60_000
const OF_THE_PERIOD = ['day', 'sales', 'cash', 'best_sellers']
const EVERYTHING = [...OF_THE_PERIOD, 'work', 'recent_orders']

export default function SellerOverview(props: Props) {
  const { checklist, day, sales, cash, work, current_shop: shop } = props
  const { best_sellers: best, recent_orders: recent } = props
  const path = shop ? urlFor('seller.overview', { shopSlug: shop.slug }) : ''
  const busy = usePeriodVisits(path)
  const { readAgain, asking } = useQuietReload(EVERYTHING, READ_AGAIN_MS, (landed) =>
    landed ? announce(t('seller.today.refreshed')) : toast.error(t('seller.today.refresh_failed'))
  )
  if (!shop) return null

  const suspension =
    shop.suspension_mode === 'fulfill_existing'
      ? t('seller.overview.suspension.fulfill_existing')
      : shop.suspension_mode === 'frozen'
        ? t('seller.overview.suspension.frozen')
        : null
  // It can sell: active, with its agreement, its shipping, a live product and its storefront
  // published (01 FR-SHOP-016), without which customers see nothing of it. The server leaves
  // out an item this member or status may not read, so each must be present and done. A pickup
  // address is only for booking the courier.
  const done = (item: ChecklistItem['item']) =>
    checklist.some((entry) => entry.item === item && entry.done)
  const live =
    shop.status === 'active' &&
    done('seller_agreement') &&
    done('shipping_rates') &&
    done('product_live') &&
    done('storefront_published')
  // Set up: live, and nothing left to do, so the checklist gives way.
  const ready = live && checklist.every((entry) => entry.done)
  // Nothing of the day may be read: the shop's name and its list are the page.
  const hasDay = sales !== undefined || work !== undefined

  function visit(choice: PeriodChoice, channel: SalesChannelKey | null) {
    router.get(
      path,
      {
        ...(choice.key === 'today' ? {} : { period: choice.key }),
        ...(choice.key === 'custom' ? { from: choice.from, to: choice.to } : {}),
        ...(channel === null ? {} : { channel }),
      },
      {
        preserveState: true,
        preserveScroll: true,
        only: OF_THE_PERIOD,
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
  const days = daysText(day)

  return (
    <>
      <Head title={t('seller.overview.page_title', { name: shop.name })} />
      <div className="max-w-6xl space-y-6">
        <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <div>
            <p className="text-muted-foreground flex flex-wrap items-center gap-2 text-sm">
              {hasDay && shop.name}
              {(!hasDay || shop.status !== 'active') && (
                <>
                  <span className="sr-only">{t('seller.overview.status')}</span>
                  <StatusBadge entity="shop" state={shop.status} />
                </>
              )}
            </p>
            <h1
              tabIndex={-1}
              className="font-display text-3xl font-semibold tracking-tight outline-none md:text-4xl"
            >
              {hasDay ? (sales ? periodText(day) : t('seller.today.period.today')) : shop.name}
            </h1>
            {suspension && <p className="text-muted-foreground mt-1">{suspension}</p>}
            {hasDay && (
              <div className="text-muted-foreground mt-1 flex flex-wrap items-center gap-x-2 text-sm">
                {sales && days !== null && <span>{days}</span>}
                <span className="flex items-center gap-x-1 whitespace-nowrap">
                  {t('seller.today.updated', { time: clockOf(day.read_at) })}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-lg"
                    className="-my-2"
                    aria-label={t('seller.today.refresh')}
                    onClick={readAgain}
                  >
                    <RefreshCwIcon
                      aria-hidden="true"
                      className={cn(asking && 'animate-spin motion-reduce:animate-none')}
                    />
                  </Button>
                </span>
              </div>
            )}
          </div>
          {sales && (
            <div className="flex flex-wrap gap-2">
              <ChannelPicker
                channel={day.channel}
                onChange={(channel) => visit(inForce, channel)}
              />
              <PeriodPicker day={day} onChange={(choice) => visit(choice, day.channel)} />
            </div>
          )}
        </header>
        {!ready && <SetupChecklist shop={shop} checklist={checklist} live={live} />}
        {ready && !hasDay && (
          <p className="flex items-center gap-2 font-medium">
            <CircleCheckIcon aria-hidden="true" className="text-success size-5 shrink-0" />
            {t('seller.overview.ready')}
          </p>
        )}
        <div aria-busy={busy} className={cn('space-y-6', busy && 'opacity-60')}>
          {sales && (
            <SalesFigures
              shopSlug={shop.slug}
              day={day}
              totals={sales.totals}
              previous={sales.previous}
            />
          )}
          <div
            className={cn(
              'grid items-start gap-6',
              cash && work && 'lg:grid-cols-[minmax(0,1fr)_20rem]'
            )}
          >
            {work && <WorkList shopSlug={shop.slug} work={work} readAt={day.read_at} />}
            {cash && <CashCard shopSlug={shop.slug} day={day} cash={cash} />}
          </div>
          {/* Another period starts with no column chosen. */}
          {sales && (
            <SalesChart
              key={`${day.key} ${day.from} ${day.to} ${day.channel ?? ''}`}
              day={day}
              buckets={sales.buckets}
            />
          )}
          {best && <BestSellersList shopSlug={shop.slug} best={best} />}
        </div>
        {recent && <RecentOrders shopSlug={shop.slug} orders={recent} />}
      </div>
    </>
  )
}

// Whether a visit that changes the period is under way: the figures shown are then the old ones.
function usePeriodVisits(path: string) {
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
