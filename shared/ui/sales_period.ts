import {
  dayPlus,
  daysBetween,
  kathmanduDayOf,
  kathmanduDayStart,
  kathmanduHourOf,
} from '../format/kathmandu.js'

/*
 * The period of the seller's first page and what it is held against (01 FR-SHOP-017; docs/12 §9,
 * workspace part V2b), in days of Nepal's clock. Pure: the server reads the figures for the period
 * it works out here, and the browser prints the same days.
 */
export const SALES_PERIODS = ['today', 'yesterday', 'last_7_days', 'this_month', 'custom'] as const
export type SalesPeriodKey = (typeof SALES_PERIODS)[number]

// Where an order was bought, `unknown` for one from before it was recorded (01 AC-FR-SHOP-016-7).
export const SALES_CHANNEL_KEYS = ['storefront', 'marketplace', 'unknown'] as const
export type SalesChannelKey = (typeof SALES_CHANNEL_KEYS)[number]

// The most days one chart shows; longer ranges are the reports' (part V6).
export const SALES_PERIOD_MAX_DAYS = 92

// Kathmandu days, both included.
export type DaySpan = { from: string; to: string }
export type SalesWindow = { from: Date; before: Date }

export type SalesPeriod = {
  key: SalesPeriodKey
  span: DaySpan
  by: 'hour' | 'day'
  // It ends now, not at a midnight: its last day is today.
  running: boolean
  window: SalesWindow
  // The period it is held against, through the same time of day while it runs.
  previous: { span: DaySpan; window: SalesWindow; throughSameTime: boolean }
}

export function salesPeriod(key: SalesPeriodKey, now: Date, custom?: DaySpan): SalesPeriod {
  const today = kathmanduDayOf(now)
  const span = spanOf(key, today, custom)
  const running = span.to === today
  const before = running ? now : kathmanduDayStart(span.to, 1)
  const held = previousSpan(key, span)
  const wholeDay = kathmanduDayStart(held.to, 1)
  // The same time of day, unless the month before has no such day: then it is held against all of it.
  const throughSameTime = running && !held.cut
  const previousBefore = throughSameTime
    ? new Date(
        kathmanduDayStart(held.to).getTime() + (now.getTime() - kathmanduDayStart(today).getTime())
      )
    : wholeDay
  return {
    key,
    span,
    by: span.from === span.to ? 'hour' : 'day',
    running,
    window: { from: kathmanduDayStart(span.from), before },
    previous: {
      span: { from: held.from, to: held.to },
      window: { from: kathmanduDayStart(held.from), before: previousBefore },
      throughSameTime,
    },
  }
}

function spanOf(key: SalesPeriodKey, today: string, custom?: DaySpan): DaySpan {
  switch (key) {
    case 'today':
      return { from: today, to: today }
    case 'yesterday':
      return { from: dayPlus(today, -1), to: dayPlus(today, -1) }
    case 'last_7_days':
      return { from: dayPlus(today, -6), to: today }
    case 'this_month':
      return { from: `${today.slice(0, 8)}01`, to: today }
    case 'custom':
      if (!custom) throw new RangeError('A custom period needs its two days')
      return custom
  }
}

// As many days just before; for this month, the month before through the same day of it.
function previousSpan(key: SalesPeriodKey, span: DaySpan): DaySpan & { cut: boolean } {
  if (key !== 'this_month') {
    const days = daysBetween(span.from, span.to)
    return { from: dayPlus(span.from, -days), to: dayPlus(span.from, -1), cut: false }
  }
  const last = dayPlus(span.from, -1)
  const from = `${last.slice(0, 8)}01`
  const to = `${last.slice(0, 8)}${span.to.slice(8)}`
  return to > last ? { from, to: last, cut: true } : { from, to, cut: false }
}

export type SalesFigures = { orders: number; units: number; netSalesMinor: number }
export type SalesSlot = SalesFigures & {
  // `2026-12-24T09` or `2026-12-24`, on Nepal's clock.
  at: string
  // Still to come: it has no figures, not none.
  ahead: boolean
}

/*
 * Every hour of the day, or every day of the period, in order: the server answers only those with
 * a sale. `now` tells the hours still to come from the ones that sold nothing.
 */
export function salesSlots(
  period: Pick<SalesPeriod, 'span' | 'by' | 'running'>,
  buckets: readonly (SalesFigures & { at: string })[],
  now: Date
): SalesSlot[] {
  const found = new Map(buckets.map((bucket) => [bucket.at, bucket]))
  const { from, to } = period.span
  const names =
    period.by === 'hour'
      ? Array.from({ length: 24 }, (_, hour) => `${from}T${String(hour).padStart(2, '0')}`)
      : Array.from({ length: daysBetween(from, to) }, (_, day) => dayPlus(from, day))
  const lastHour = kathmanduHourOf(now)
  return names.map((at, index) => {
    const { orders, units, netSalesMinor } = found.get(at) ?? NOTHING
    const ahead = period.running && period.by === 'hour' && index > lastHour
    return { at, orders, units, netSalesMinor, ahead }
  })
}

const NOTHING: SalesFigures = { orders: 0, units: 0, netSalesMinor: 0 }

/*
 * How a figure moved against the period before: in whole percent, or by the amount itself where
 * the period before had nothing to take a percentage of. `none` where either has no figure (an
 * average without orders).
 */
export type SalesChange =
  | { kind: 'none' }
  | { kind: 'same' }
  | { kind: 'amount'; up: true; by: number }
  | { kind: 'percent'; up: boolean; by: number }

export function salesChange(now: number | null, before: number | null): SalesChange {
  if (now === null || before === null) return { kind: 'none' }
  if (now === before) return { kind: 'same' }
  if (before === 0) return { kind: 'amount', up: true, by: now }
  // At least 1: a figure that moved is never said to be 0% away.
  const by = Math.max(1, Math.round((Math.abs(now - before) * 100) / before))
  return { kind: 'percent', up: now > before, by }
}

/*
 * The steps of the chart's scale, in paisa from 0 up: at most four round steps of whole rupees that
 * hold the highest column. A chart of nothing still has a step, so its axis is drawn.
 */
export function salesScale(highestMinor: number): number[] {
  const rupees = Math.max(highestMinor / 100, 1)
  const power = 10 ** Math.max(0, Math.floor(Math.log10(rupees / 4)))
  const step = [1, 2, 5, 10].map((n) => n * power).find((n) => n * 4 >= rupees)!
  const steps = Math.ceil(rupees / step)
  return Array.from({ length: steps + 1 }, (_, index) => index * step * 100)
}

/*
 * Which columns of the chart have their name under them: at most seven, evenly spread, every sixth
 * hour of a day. More than four do not fit a phone, so every second one is then for a wider screen
 * (`wideOnly`). `each`: every column has one.
 */
export function salesTicks(columns: number) {
  const every = columns === 24 ? 6 : Math.ceil(columns / 7)
  // The last one has as much room as the others.
  const named = Array.from({ length: Math.floor(columns / every) }, (_, tick) => tick)
  return {
    each: every === 1,
    ticks: named.map((tick) => ({
      index: tick * every,
      wideOnly: named.length > 4 && tick % 2 === 1,
    })),
  }
}
