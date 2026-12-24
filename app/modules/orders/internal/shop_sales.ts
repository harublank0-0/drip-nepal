import db from '@adonisjs/lucid/services/db'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import { PURCHASE_CHANNELS } from '#modules/orders/domain/purchase_channel'
import { SHOP_ORDER_STATUSES, type ShopOrderStatus } from '#modules/orders/domain/shop_order_status'
import { toMinor } from '#modules/platform/money'
import { mulDivHalfUp, type Minor } from '#modules/pricing/queries'

/*
 * What a shop sold (docs/01 FR-SHOP-017, proposed; vendor workspace part V1): the one calculation
 * behind the dashboard, the reports and their CSV, so the three can never disagree.
 *
 * - **Which orders.** The shop's own shop orders that reached it (`acceptance_due_at` is set, 07
 *   §5.2 rule 0) and are neither cancelled nor rejected. In an order of several shops each shop
 *   counts its own shop order and nothing of the others. A parcel that came back to the shop ends
 *   its order as `cancelled` (05 §6.1), so it leaves the figures then, not while it is on its way
 *   back. A past day can therefore still fall.
 * - **When.** By placement, `shop_orders.created_at` (one transaction with `orders.placed_at`), in
 *   the half-open range `[from, before)`. A unit cancelled or returned later lowers the day the
 *   order was placed, not the day it came back.
 * - **Units**: those the customer keeps, `quantity` less rejected, cancelled and returned. No refund
 *   is recorded yet; the units of a refund without a return join `GONE_SQL` when they are (M7).
 * - **Net sales**: what those units cost after the discounts allocated to the line, so
 *   `line_total_minor - A(units gone)` with the cumulative rule of 05 §3.2. Without the delivery
 *   fee, which is not merchandise, and without the commission, which is between shop and platform.
 *   `NET_SQL` is that rule in SQL; T-ORD-117 holds it to `amountOfUnits` (pricing) line by line.
 * - **Average order**: net sales by orders, half up; null without orders. An order whose every unit
 *   came back is still an order, of no units.
 *
 * It is order value, not money received: cash collected and money paid out are read elsewhere.
 */
export const GONE_SQL = '(oi.rejected_quantity + oi.cancelled_quantity + oi.returned_quantity)'
export const NET_SQL = `(oi.line_total_minor
  - (2 * oi.line_total_minor * ${GONE_SQL} + oi.quantity) / (2 * oi.quantity::bigint))`
// Fixed text only; the one value, the bucket's format, is a binding.
const AT_COLUMN_SQL = `to_char(so.created_at AT TIME ZONE 'Asia/Kathmandu', ?) AS at`
const ORDERS_COLUMN_SQL = 'count(DISTINCT so.id)::int AS orders'
export const UNITS_COLUMN_SQL = `sum(oi.quantity - ${GONE_SQL})::bigint AS units`
export const NET_COLUMN_SQL = `sum(${NET_SQL})::bigint AS net_sales_minor`
export const SOLD_ANY_SQL = `sum(oi.quantity - ${GONE_SQL}) > 0`

// Every status is one or the other: a new one does not compile until it is decided here.
const IS_SOLD: Record<ShopOrderStatus, boolean> = {
  awaiting_payment: false,
  awaiting_acceptance: true,
  accepted: true,
  completed: true,
  cancelled: false,
  rejected: false,
}
const SOLD_STATUSES = SHOP_ORDER_STATUSES.filter((status) => IS_SOLD[status])

// The same as a condition on `so`, for the orders list that a figure opens (06 §6.3 `sold`).
export const SOLD_SQL = `so.status IN (${SOLD_STATUSES.map((status) => `'${status}'`).join(', ')})`

// `unknown`: placed before the channel was recorded (01 AC-FR-SHOP-016-7).
export const SALES_CHANNELS = [...PURCHASE_CHANNELS, 'unknown'] as const
export type SalesChannel = (typeof SALES_CHANNELS)[number]

// `from` and `before` are moments, for a period may end now; a whole day starts at Nepal's midnight.
export type SalesFilters = {
  shopId: string
  from: Date
  before: Date
  channel?: SalesChannel
}

export type SalesTotals = {
  orders: number
  units: number
  netSalesMinor: Minor
  averageOrderMinor: Minor | null
}

// One hour or day of Nepal's clock, `2026-12-24T09` or `2026-12-24`: a label to print, never to parse
// as a date, which would read it in another zone. An hour or day without a sale has no bucket.
export type SalesBucket = { at: string; orders: number; units: number; netSalesMinor: Minor }

const BUCKET_FORMAT = { hour: 'YYYY-MM-DD"T"HH24', day: 'YYYY-MM-DD' } as const

// The shop orders that reached the shop, whatever became of them, under one set of filters.
export function placedOrders(
  filters: SalesFilters,
  options: { client?: QueryClientContract } = {}
) {
  const query = (options.client ?? db)
    .from('shop_orders as so')
    .where('so.shop_id', filters.shopId)
    // True of every sold status (04a §11.2); said here because `shop_orders_seller_list_idx` is partial.
    .whereNotNull('so.acceptance_due_at')
    .where('so.created_at', '>=', filters.from)
    .where('so.created_at', '<', filters.before)
  if (filters.channel !== undefined) {
    query.join('orders as o', 'o.id', 'so.order_id')
    if (filters.channel === 'unknown') query.whereNull('o.purchase_channel')
    else query.where('o.purchase_channel', filters.channel)
  }
  return query
}

// The lines of the orders that count: every figure of sales, here and in the reports, reads these.
export const soldLines = (filters: SalesFilters, options: { client?: QueryClientContract } = {}) =>
  placedOrders(filters, options)
    .join('order_items as oi', 'oi.shop_order_id', 'so.id')
    .whereIn('so.status', [...SOLD_STATUSES])

// Half up, and none without orders: for a period, and for each row of a report.
export const averageOrder = (netSalesMinor: Minor, orders: number): Minor | null =>
  orders === 0 ? null : mulDivHalfUp(netSalesMinor, 1, orders)

export async function shopSales(
  filters: SalesFilters,
  by: keyof typeof BUCKET_FORMAT,
  options: { client?: QueryClientContract } = {}
): Promise<{ totals: SalesTotals; buckets: SalesBucket[] }> {
  const query = soldLines(filters, options)
    .select(db.raw(AT_COLUMN_SQL, [BUCKET_FORMAT[by]]))
    .select(db.raw(ORDERS_COLUMN_SQL))
    .select(db.raw(UNITS_COLUMN_SQL))
    .select(db.raw(NET_COLUMN_SQL))
    .groupByRaw('1')
    .orderByRaw('1')
  const rows: { at: string; orders: number; units: unknown; net_sales_minor: unknown }[] =
    await query
  const buckets = rows.map((row) => ({
    at: row.at,
    orders: row.orders,
    units: Number(row.units),
    netSalesMinor: toMinor(row.net_sales_minor),
  }))
  // The totals are the sum of what the chart shows: an order stands in one hour and one day only.
  const sum = (of: 'orders' | 'units' | 'netSalesMinor') =>
    buckets.reduce((total, bucket) => total + bucket[of], 0)
  const orders = sum('orders')
  const netSalesMinor = toMinor(sum('netSalesMinor'))
  return {
    totals: {
      orders,
      units: sum('units'),
      netSalesMinor,
      averageOrderMinor: averageOrder(netSalesMinor, orders),
    },
    buckets,
  }
}

// What one size sold. An order's line keeps its size's ID for good (04a §11.3, RESTRICT).
export type SizeSales = { variantId: string; units: number; netSalesMinor: Minor }

/*
 * The sizes that sold most units, the ones that brought in more first among equals (01
 * AC-FR-SHOP-017-14): the lines of `shopSales`, so what every size of a period sold adds up to that
 * period's units and net sales. A size whose every unit came back sold nothing and is left out.
 */
export async function bestSellers(filters: SalesFilters, limit: number): Promise<SizeSales[]> {
  const rows: { variant_id: string; units: unknown; net_sales_minor: unknown }[] = await soldLines(
    filters
  )
    .groupBy('oi.variant_id')
    .havingRaw(SOLD_ANY_SQL)
    .select('oi.variant_id')
    .select(db.raw(UNITS_COLUMN_SQL))
    .select(db.raw(NET_COLUMN_SQL))
    .orderByRaw('units DESC, net_sales_minor DESC, oi.variant_id')
    .limit(limit)
  return rows.map((row) => ({
    variantId: row.variant_id,
    units: Number(row.units),
    netSalesMinor: toMinor(row.net_sales_minor),
  }))
}

// The units these sizes sold since `from`; one that sold none is not in the answer.
export async function unitsSoldOf(
  shopId: string,
  variantIds: readonly string[],
  window: { from: Date; before: Date }
): Promise<Map<string, number>> {
  if (variantIds.length === 0) return new Map()
  const rows: { variant_id: string; units: unknown }[] = await soldLines({ shopId, ...window })
    .whereIn('oi.variant_id', [...variantIds])
    .groupBy('oi.variant_id')
    .havingRaw(SOLD_ANY_SQL)
    .select('oi.variant_id')
    .select(db.raw(UNITS_COLUMN_SQL))
  return new Map(rows.map((row) => [row.variant_id, Number(row.units)]))
}
