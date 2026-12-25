import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { orderSearchSql, type ShopOrderSearch } from '#modules/orders/internal/order_search'
import type { SalesChannel } from '#modules/orders/internal/shop_sales'
import { readListPage, type ListEnd, type ListSeek } from '#modules/platform/list_page'
import { toMinor, type Minor } from '#modules/platform/money'
import { inListOrder, sortedTime, type ListOrder } from '#modules/platform/table_query'
import { CASH_STATES, isCollectedState, type CashState } from '#shared/orders/cash_state'

/*
 * The cash on delivery of a shop, order by order (01 AC-FR-SHOP-017-17, proposed; docs/12 §9,
 * workspace part V6b): the rows behind the amounts of `shopCash`, which the first page shows, on the
 * same conditions, so a test holds the two together (T-ORD-124). Each shop order has one COD payment
 * (`payments_cod_shop_order_key`) and at most one live parcel (`shipments_shop_order_key`), so an order
 * is one row and is in one state.
 *
 * Nothing here says what a courier has passed on, what it charged, or what DripNepal takes: no table
 * holds the first two, and the third is posted with the ledger (05 §7). Only shop orders that reached
 * `awaiting_acceptance` are read (07 §5.2 rule 0).
 *
 * The totals add up every order of the shop that has cash, since a sum cannot stop at a number of
 * rows as a tab's count does (06 §6.2): they cost more as a shop grows (06 note 154).
 */
export const SHOP_CASH_SORTS = [
  'created_desc',
  'created_asc',
  'collected_desc',
  'collected_asc',
] as const
export type ShopCashSort = (typeof SHOP_CASH_SORTS)[number]

type CashFilters = {
  shopId: string
  channel?: SalesChannel
  search?: ShopOrderSearch
  // When it was collected, from and before; it narrows the collected states only.
  collectedFrom?: Date
  collectedBefore?: Date
}

export type ShopCashListFilters = CashFilters & {
  state?: CashState
  sort: ShopCashSort
  limit: number
  seek: ListSeek | null
}

export type ShopCashOrder = {
  number: string
  orderNumber: string
  placedAt: Date
  state: CashState
  amountMinor: Minor
  courierName: string | null
  trackingNumber: string | null
  trackingUrl: string | null
  collectedAt: Date | null
}

export type CashTotal = { orders: number; amountMinor: Minor }

type Reader = TransactionClientContract | typeof db

// Fixed text on the shop order `so`, its payment `p` and its live parcel `s`; `shopCash` says the same.
const STATE_SQL: Record<CashState, string> = {
  to_collect: `(p.status = 'awaiting_collection' AND so.status = 'accepted')`,
  by_courier: `(p.status = 'collected' AND s.logistics_account_id IS NOT NULL)`,
  by_shop: `(p.status = 'collected' AND s.logistics_account_id IS NULL)`,
  not_collected: `(p.status = 'not_collected')`,
}
const ANY_STATE_SQL = `(${CASH_STATES.map((state) => STATE_SQL[state]).join(' OR ')})`
const STATE_COLUMN_SQL = `CASE ${CASH_STATES.map((state) => `WHEN ${STATE_SQL[state]} THEN '${state}'`).join(' ')} END AS state`

const PAYMENT_JOIN = `JOIN payments AS p ON p.shop_order_id = so.id AND p.method = 'cod'
  LEFT JOIN shipments AS s ON s.shop_order_id = so.id AND s.status <> 'cancelled'`
const CHANNEL_SQL = `EXISTS (SELECT 1 FROM orders AS co
  WHERE co.id = so.order_id AND COALESCE(co.purchase_channel, 'unknown') = ?)`

const CREATED = sortedTime('so.created_at', 'so.id')
const COLLECTED = sortedTime('p.captured_at', 'so.id')
const SORTED: Record<ShopCashSort, ListOrder> = {
  created_desc: { by: CREATED, direction: 'desc' },
  created_asc: { by: CREATED, direction: 'asc' },
  collected_desc: { by: COLLECTED, direction: 'desc' },
  collected_asc: { by: COLLECTED, direction: 'asc' },
}

// What every state shares: the shop, its cash, the channel and the search.
function cashOf(client: Reader, { shopId, channel, search }: CashFilters) {
  const query = client
    .from('shop_orders as so')
    .joinRaw(PAYMENT_JOIN)
    .where('so.shop_id', shopId)
    .whereNotNull('so.acceptance_due_at')
  if (channel !== undefined) query.whereRaw(CHANNEL_SQL, [channel])
  if (search) {
    const found = orderSearchSql(search)
    query.whereRaw(found.sql, found.bindings)
  }
  return query
}

type CashRow = {
  id: string
  number: string
  order_number: string
  created_at: Date
  state: CashState
  amount_minor: unknown
  courier_name: string | null
  tracking_number: string | null
  tracking_url: string | null
  captured_at: Date | null
  sort_key: string
}

function rowsOf(client: Reader, filters: ShopCashListFilters) {
  const query = cashOf(client, filters)
    .join('orders as o', 'o.id', 'so.order_id')
    .whereRaw(filters.state === undefined ? ANY_STATE_SQL : STATE_SQL[filters.state])
    .select(
      'so.id',
      'so.number',
      'o.number as order_number',
      'so.created_at',
      'p.amount_minor',
      's.courier_name',
      's.tracking_number',
      's.tracking_url',
      'p.captured_at'
    )
    .select(db.raw(STATE_COLUMN_SQL))
  if (filters.collectedFrom) query.where('p.captured_at', '>=', filters.collectedFrom)
  if (filters.collectedBefore) query.where('p.captured_at', '<', filters.collectedBefore)
  return query
}

const orderOf = (row: Omit<CashRow, 'sort_key'>): ShopCashOrder => ({
  number: row.number,
  orderNumber: row.order_number,
  placedAt: row.created_at,
  state: row.state,
  amountMinor: toMinor(row.amount_minor),
  courierName: row.courier_name,
  trackingNumber: row.tracking_number,
  trackingUrl: row.tracking_url,
  collectedAt: row.captured_at,
})

export async function shopCashList(
  filters: ShopCashListFilters,
  options: { client?: Reader } = {}
): Promise<{ items: ShopCashOrder[]; previous: ListEnd | null; next: ListEnd | null }> {
  const client = options.client ?? db
  const page = await readListPage<CashRow>(filters.limit, filters.seek, (seek, limit) =>
    inListOrder(rowsOf(client, filters), SORTED[filters.sort], seek, limit)
  )
  return { items: page.rows.map(orderOf), previous: page.previous, next: page.next }
}

// Every row of the list, the oldest order first, at most `limit`: one more says there are too many.
export async function shopCashLines(
  filters: CashFilters & { state?: CashState },
  limit: number,
  options: { client?: Reader } = {}
): Promise<ShopCashOrder[]> {
  const rows: CashRow[] = await inListOrder(
    rowsOf(options.client ?? db, { ...filters, sort: 'created_asc', limit, seek: null }),
    SORTED.created_asc,
    null,
    limit
  )
  return rows.map(orderOf)
}

// Within the days of the collection, each bound twice; null leaves that end open.
const WITHIN_SQL = `(?::timestamptz IS NULL OR p.captured_at >= ?::timestamptz)
  AND (?::timestamptz IS NULL OR p.captured_at < ?::timestamptz)`
const counted = (state: CashState) =>
  isCollectedState(state) ? `${STATE_SQL[state]} AND ${WITHIN_SQL}` : STATE_SQL[state]

const EVERY_COLUMN_SQL = `count(*) FILTER (WHERE ${ANY_STATE_SQL})::int AS every_order`
const TOTAL_COLUMNS = CASH_STATES.map((state) => ({
  collected: isCollectedState(state),
  ordersSql: `count(*) FILTER (WHERE ${counted(state)})::int AS ${state}_orders`,
  amountSql: `COALESCE(sum(p.amount_minor) FILTER (WHERE ${counted(state)}), 0)::bigint AS ${state}_amount`,
}))

/*
 * The orders and the amount of each state, under the channel and the search. The days of the
 * collection narrow the two collected states and leave the others as they are, since an order whose
 * cash did not come has no such day: each total is what its tab lists. `orders` is every order with
 * cash, on whatever day it was collected: the list without a state, which has no days.
 */
export async function shopCashTotals(
  filters: CashFilters,
  options: { client?: Reader } = {}
): Promise<{ orders: number; byState: Record<CashState, CashTotal> }> {
  const { collectedFrom: from = null, collectedBefore: before = null } = filters
  const query = cashOf(options.client ?? db, filters).select(db.raw(EVERY_COLUMN_SQL))
  for (const { collected, ordersSql, amountSql } of TOTAL_COLUMNS) {
    const days = collected ? [from, from, before, before] : []
    query.select(db.raw(ordersSql, days), db.raw(amountSql, days))
  }
  const [row]: Record<string, unknown>[] = await query
  const byState = Object.fromEntries(
    CASH_STATES.map((state) => [
      state,
      { orders: Number(row[`${state}_orders`]), amountMinor: toMinor(row[`${state}_amount`]) },
    ])
  ) as Record<CashState, CashTotal>
  return { orders: Number(row.every_order), byState }
}
