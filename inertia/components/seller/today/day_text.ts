import { formatDay, formatDayAndClock } from '@shared/format/date'
import { formatWorkspaceNPR } from '@shared/format/money'
import type {
  SalesChange,
  SalesChannelKey,
  SalesPeriodKey,
  SalesSlot,
} from '@shared/ui/sales_period'
import { t } from '~/lib/i18n'

/*
 * The words of the seller's first page (docs/08 §2.5 root row): the period in force, what it is
 * held against, an hour or a day of the chart, and how a figure moved. Every time is Nepal's.
 */
export type Money = { amount_minor: number; currency: string }

// The page's `day` prop (app/controllers/support/shop_today.ts).
export type Day = {
  key: SalesPeriodKey
  from: string
  to: string
  by: 'hour' | 'day'
  running: boolean
  previous: { from: string; to: string; through_same_time: boolean }
  channel: SalesChannelKey | null
  today: string
  read_at: string
}

type TextKey = Parameters<typeof t>[0]

export const PERIOD_LABEL: Record<Exclude<SalesPeriodKey, 'custom'>, TextKey> = {
  today: 'seller.today.period.today',
  yesterday: 'seller.today.period.yesterday',
  last_7_days: 'seller.today.period.last_7_days',
  this_month: 'seller.today.period.this_month',
}

export const CHANNEL_LABEL: Record<SalesChannelKey, TextKey> = {
  storefront: 'seller.today.channel.storefront',
  marketplace: 'seller.today.channel.marketplace',
  unknown: 'seller.today.channel.unknown',
}

export const spanText = ({ from, to }: { from: string; to: string }) =>
  from === to
    ? formatDay(from)
    : t('seller.table.dates_between', { from: formatDay(from), to: formatDay(to) })

export const periodText = (day: Day) =>
  day.key === 'custom' ? spanText(day) : t(PERIOD_LABEL[day.key])

// The days themselves, under a heading that only names them; the heading of chosen dates is them.
export const daysText = (day: Day) => (day.key === 'custom' ? null : spanText(day))

export const clockOf = (iso: string) => formatDayAndClock(iso).clock

export function comparedText(day: Day): string {
  const time = clockOf(day.read_at)
  if (day.key === 'today') return t('seller.today.compared.today', { time })
  if (day.key === 'yesterday') return t('seller.today.compared.yesterday')
  if (day.key === 'last_7_days') return t('seller.today.compared.last_7_days', { time })
  const period = spanText(day.previous)
  return day.previous.through_same_time
    ? t('seller.today.compared.period_until', { period, time })
    : t('seller.today.compared.period', { period })
}

const hourText = (hour: number) =>
  t(hour % 24 < 12 ? 'seller.today.hour_am' : 'seller.today.hour_pm', {
    hour: hour % 12 === 0 ? 12 : hour % 12,
  })

// `2026-12-24T09` is an hour of Nepal's clock: read as text, for `Date` would take another zone.
const hourOf = (at: string) => Number(at.slice(11, 13))

export const slotText = (at: string) =>
  at.length === 10
    ? formatDay(at)
    : t('seller.today.hour_range', { from: hourText(hourOf(at)), to: hourText(hourOf(at) + 1) })

// Under the chart, where there is little room: "6 am", "24 Dec".
export const slotTick = (at: string) =>
  at.length === 10 ? formatDay(at).replace(/ \d{4}$/, '') : hourText(hourOf(at))

export const slotFigures = (slot: SalesSlot) =>
  t('seller.today.slot', {
    amount: formatWorkspaceNPR(slot.netSalesMinor),
    orders: slot.orders,
    units: slot.units,
  })

export function changeText(change: SalesChange, amount: (by: number) => string): string {
  switch (change.kind) {
    case 'none':
      return t('seller.today.change.none')
    case 'same':
      return t('seller.today.change.same')
    case 'amount':
      return t('seller.today.change.more', { by: amount(change.by) })
    case 'percent':
      return t(
        change.up ? 'seller.today.change.percent_more' : 'seller.today.change.percent_less',
        {
          by: change.by,
        }
      )
  }
}
