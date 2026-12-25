import { dayPlus, daysBetween } from '../format/kathmandu.js'
import type { DaySpan, SalesFigures } from './sales_period.js'

/*
 * The rows of the seller's sales report (01 FR-SHOP-017; docs/12 §9, workspace part V6a): the days
 * of the period, or its weeks or months, each the sum of its days. Pure, so the page and its test
 * fold the same figures the first page shows.
 */
export const REPORT_GROUPS = ['day', 'week', 'month'] as const
export type ReportGroup = (typeof REPORT_GROUPS)[number]

// The most days a report covers, a leap year's; the first page's chart takes fewer.
export const REPORT_MAX_DAYS = 366

// A period without a choice of its own: rows that fit one look.
export function defaultGroup({ from, to }: DaySpan): ReportGroup {
  const days = daysBetween(from, to)
  if (days <= 31) return 'day'
  return days <= 92 ? 'week' : 'month'
}

// Nepal's week starts on Sunday.
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay()

// The last day of the group that `day` is in.
function lastDayOf(day: string, by: ReportGroup) {
  if (by === 'day') return day
  if (by === 'week') return dayPlus(day, 6 - weekday(day))
  const [year, month] = day.split('-').map(Number)
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10)
}

export type ReportRow = DaySpan &
  SalesFigures & {
    // The period cuts it short: a week or month with days outside it.
    partial: boolean
  }

/*
 * Every group of the period, the latest first, also one that sold nothing. The first and the last
 * hold only the days of the period, so a row is what its own dates say, and all of them together
 * are the period.
 */
export function reportRows(
  span: DaySpan,
  by: ReportGroup,
  days: readonly (SalesFigures & { at: string })[]
): ReportRow[] {
  const rows: ReportRow[] = []
  let from = span.from
  while (from <= span.to) {
    const last = lastDayOf(from, by)
    const to = last < span.to ? last : span.to
    const starts = by === 'day' || (by === 'week' ? weekday(from) === 0 : from.endsWith('-01'))
    rows.push({ from, to, partial: !starts || to !== last, orders: 0, units: 0, netSalesMinor: 0 })
    from = dayPlus(to, 1)
  }
  for (const day of days) {
    const row = rows.find((one) => one.from <= day.at && day.at <= one.to)
    // The server reads the period's own window, so a day outside it is a mistake, not a sale to drop.
    if (!row) throw new RangeError(`No row for ${day.at}`)
    row.orders += day.orders
    row.units += day.units
    row.netSalesMinor += day.netSalesMinor
  }
  return rows.reverse()
}
