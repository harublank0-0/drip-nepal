import db from '@adonisjs/lucid/services/db'
import { DELIVERY_STEPS, type DeliveryStep } from '#modules/orders/domain/parcel_step'
import type { ShopOrderCancelReason } from '#modules/orders/domain/shop_order_cancel_reason'
import type { ShopOrderRejectionReason } from '#modules/orders/domain/shop_order_rejection_reason'
import type { ShopOrderStatus } from '#modules/orders/domain/shop_order_status'
import { LIVE_PARCEL_JOIN, STEP_SQL } from '#modules/orders/internal/shop_parcels'
import {
  GONE_SQL,
  NET_COLUMN_SQL,
  NET_SQL,
  placedOrders,
  SOLD_ANY_SQL,
  soldLines,
  UNITS_COLUMN_SQL,
  type SalesChannel,
  type SalesFilters,
} from '#modules/orders/internal/shop_sales'
import { toMinor, type Minor } from '#modules/platform/money'

/*
 * What the shop's reports say beside the sales by day (01 FR-SHOP-017; docs/12 §9, workspace part
 * V6a). All of it is of the orders placed in the period, as `shopSales` counts them, so that:
 *
 * - `sizeSales` adds up to the units and net sales of the period, and `saleLines`, the CSV, to the
 *   same net sales line by line;
 * - `orderOutcomes` says what became of every order that reached the shop: sold, cancelled or
 *   rejected, and `sold` is the period's number of orders;
 * - `deliveryOutcomes` says where the parcels of those orders are, by the steps of the delivery queue.
 */
export type ReportSizeSales = {
  productId: string
  variantId: string
  units: number
  netSalesMinor: Minor
}

export async function sizeSales(filters: SalesFilters): Promise<ReportSizeSales[]> {
  const rows: {
    product_id: string
    variant_id: string
    units: unknown
    net_sales_minor: unknown
  }[] = await soldLines(filters)
    .groupBy('oi.product_id', 'oi.variant_id')
    .havingRaw(SOLD_ANY_SQL)
    .select('oi.product_id', 'oi.variant_id')
    .select(db.raw(UNITS_COLUMN_SQL))
    .select(db.raw(NET_COLUMN_SQL))
    .orderByRaw('units DESC, net_sales_minor DESC, oi.variant_id')
  return rows.map((row) => ({
    productId: row.product_id,
    variantId: row.variant_id,
    units: Number(row.units),
    netSalesMinor: toMinor(row.net_sales_minor),
  }))
}

// The lines of the orders that count, which is how long their CSV is.
const LINES_COLUMN_SQL = 'count(*)::int AS lines'
const ALL_GONE_COLUMN_SQL = `COALESCE(sum(${GONE_SQL}), 0)::bigint AS units`

export type OrderOutcomes = {
  placed: number
  sold: number
  cancelled: { reason: ShopOrderCancelReason; orders: number }[]
  rejected: { reason: ShopOrderRejectionReason; orders: number }[]
  // Units that left an order that still counts: rejected, cancelled or returned one by one.
  unitsGone: number
  // How many lines those orders have: the rows of `saleLines`.
  lines: number
}

export async function orderOutcomes(filters: SalesFilters): Promise<OrderOutcomes> {
  const [rows, [gone]]: [
    {
      status: ShopOrderStatus
      cancel_reason: ShopOrderCancelReason | null
      rejection_reason: ShopOrderRejectionReason | null
      orders: number
    }[],
    { units: unknown; lines: number }[],
  ] = await Promise.all([
    placedOrders(filters)
      .groupBy('so.status', 'so.cancel_reason', 'so.rejection_reason')
      .select('so.status', 'so.cancel_reason', 'so.rejection_reason')
      .select(db.raw('count(*)::int AS orders'))
      .orderByRaw('orders DESC, so.cancel_reason, so.rejection_reason'),
    soldLines(filters).select(db.raw(ALL_GONE_COLUMN_SQL)).select(db.raw(LINES_COLUMN_SQL)),
  ])
  const total = (of: typeof rows) => of.reduce((sum, row) => sum + row.orders, 0)
  return {
    placed: total(rows),
    sold: total(rows.filter((row) => row.status !== 'cancelled' && row.status !== 'rejected')),
    cancelled: rows.flatMap(({ status, cancel_reason: reason, orders }) =>
      status === 'cancelled' && reason !== null ? [{ reason, orders }] : []
    ),
    rejected: rows.flatMap(({ status, rejection_reason: reason, orders }) =>
      status === 'rejected' && reason !== null ? [{ reason, orders }] : []
    ),
    unitsGone: Number(gone.units),
    lines: gone.lines,
  }
}

export type DeliveryOutcomes = {
  steps: Record<DeliveryStep, number>
  // Of the delivered ones, those that arrived at the first attempt.
  deliveredAtFirst: number
}

// Fixed text: a column for each step of the queue, on the same conditions as its tabs.
const STEP_COLUMNS_SQL = DELIVERY_STEPS.map(
  (step) => `count(*) FILTER (WHERE ${STEP_SQL[step]})::int AS ${step}`
).join(', ')
const AT_FIRST_SQL = `count(*) FILTER (WHERE ${STEP_SQL.delivered} AND s.attempt_count = 1)::int AS at_first`

export async function deliveryOutcomes(filters: SalesFilters): Promise<DeliveryOutcomes> {
  const [row]: (Record<DeliveryStep, number> & { at_first: number })[] = await placedOrders(filters)
    .joinRaw(LIVE_PARCEL_JOIN)
    .select(db.raw(STEP_COLUMNS_SQL))
    .select(db.raw(AT_FIRST_SQL))
  const { at_first: deliveredAtFirst, ...steps } = row
  return { steps, deliveredAtFirst }
}

// One line of an order that counts, in the words the order was placed with; nothing of the customer.
export type SaleLine = {
  orderNumber: string
  placedAt: Date
  channel: SalesChannel
  product: string
  size: string
  sku: string
  unitPriceMinor: Minor
  ordered: number
  gone: number
  discountMinor: Minor
  netSalesMinor: Minor
}

const LINE_NET_COLUMN_SQL = `${NET_SQL} AS net_sales_minor`
const LINE_GONE_COLUMN_SQL = `${GONE_SQL} AS gone`
const LINE_CHANNEL_SQL = `(SELECT COALESCE(placed.purchase_channel, 'unknown') FROM orders AS placed
  WHERE placed.id = so.order_id) AS channel`

/*
 * The lines behind the period's net sales, the oldest order first. A line whose every unit went is
 * there with 0, so its order can be found. At most `limit` of them: one more says there are too many.
 */
export async function saleLines(filters: SalesFilters, limit: number): Promise<SaleLine[]> {
  const rows: {
    number: string
    created_at: Date
    channel: SalesChannel
    product_title_snapshot: string
    variant_label_snapshot: string
    sku_snapshot: string
    unit_price_minor: unknown
    quantity: number
    gone: number
    discount_minor: unknown
    net_sales_minor: unknown
  }[] = await soldLines(filters)
    .select('so.number', 'so.created_at')
    .select(db.raw(LINE_CHANNEL_SQL))
    .select('oi.product_title_snapshot', 'oi.variant_label_snapshot', 'oi.sku_snapshot')
    .select('oi.unit_price_minor', 'oi.quantity', 'oi.discount_minor')
    .select(db.raw(LINE_GONE_COLUMN_SQL))
    .select(db.raw(LINE_NET_COLUMN_SQL))
    .orderBy([
      { column: 'so.created_at', order: 'asc' },
      { column: 'so.id', order: 'asc' },
      { column: 'oi.id', order: 'asc' },
    ])
    .limit(limit)
  return rows.map((row) => ({
    orderNumber: row.number,
    placedAt: row.created_at,
    channel: row.channel,
    product: row.product_title_snapshot,
    size: row.variant_label_snapshot,
    sku: row.sku_snapshot,
    unitPriceMinor: toMinor(row.unit_price_minor),
    ordered: row.quantity,
    gone: row.gone,
    discountMinor: toMinor(row.discount_minor),
    netSalesMinor: toMinor(row.net_sales_minor),
  }))
}
