import type { HttpContext } from '@adonisjs/core/http'
import {
  SALES_CHANNELS,
  SHOP_CASH_SORTS,
  shopCashLines,
  shopCashList,
  shopCashTotals,
  type CashTotal,
  type SalesChannel,
  type ShopCashOrder,
  type ShopCashSort,
} from '#modules/orders/queries'
import { CASH_STATES, isCollectedState, type CashState } from '#shared/orders/cash_state'
import { csvText, type CsvCell } from '#shared/format/csv'
import { kathmanduClockOf, kathmanduDayOf, kathmanduDayStart } from '#shared/format/kathmandu'
import { minorToRupeesFixed } from '#shared/format/money'
import { cashSorts, defaultCashSort } from '#shared/ui/shop_cash_table'
import { shopCashOrderJson } from '#transformers/seller/shop_cash_order_transformer'
import { money } from '#transformers/catalog/storefront_transformer'
import {
  closedQuery,
  dateFilter,
  invalidParameter,
  oneOf,
  tableRequest,
  textFilter,
  type TableRequest,
} from '#controllers/support/cursor'
import { ORDER_SEARCH_MAX, shopOrderSearch } from '#controllers/support/shop_order_list'
import { EXPORT_MAX_LINES, tooLongForCsv } from '#controllers/support/shop_report'

/*
 * The query string of the seller's Cash page and of its file `exportShopCash` (06 §13.5, §6.3; 01
 * AC-FR-SHOP-017-17, proposed; docs/12 §9, workspace part V6b), read by one function, so the file is
 * of the rows on the page. The parameter list is closed:
 *
 * - `state`, where the cash stands (`CASH_STATES`); without it the orders of all four;
 * - `from` and `to`, Kathmandu dates, each inclusive: the days the collection was recorded on, so
 *   only with `state` `by_courier` or `by_shop`;
 * - `channel` and `q`, as on `listShopOrders`;
 * - on the page also `sort`, `created_desc` (the default) or `created_asc`, and, where the cash was
 *   collected, `collected_desc` (the default there) or `collected_asc`; `cursor` and `limit`.
 *
 * Anything else is 400 `INVALID_QUERY_PARAMETER`, which the page turns into a redirect without it.
 */
const FILTERS = ['state', 'from', 'to', 'channel', 'q'] as const

type ShopCashFilterQuery = {
  state: CashState | undefined
  from: string | undefined
  to: string | undefined
  channel: SalesChannel | undefined
  q: string | undefined
}
export type ShopCashQuery = ShopCashFilterQuery & { sort: ShopCashSort; list: TableRequest }

function filterQuery(ctx: HttpContext): ShopCashFilterQuery {
  const state = oneOf(ctx, 'state', CASH_STATES)
  const from = dateFilter(ctx, 'from')
  const to = dateFilter(ctx, 'to')
  for (const [name, day] of [
    ['from', from],
    ['to', to],
  ] as const) {
    if (day !== undefined && !isCollectedState(state ?? null)) {
      throw invalidParameter(name, `Send ${name} only with state=by_courier or by_shop.`)
    }
  }
  // Both are `YYYY-MM-DD`, so the text order is the date order.
  if (from !== undefined && to !== undefined && to < from) {
    throw invalidParameter('to', 'Send a to date on or after the from date.')
  }
  const channel = oneOf(ctx, 'channel', SALES_CHANNELS)
  return { state, from, to, channel, q: textFilter(ctx, 'q', ORDER_SEARCH_MAX) }
}

export function shopCashQuery(ctx: HttpContext): ShopCashQuery {
  const filters = filterQuery(ctx)
  const state = filters.state ?? null
  const sort = oneOf(ctx, 'sort', SHOP_CASH_SORTS) ?? defaultCashSort(state)
  if (!cashSorts(state).includes(sort)) {
    throw invalidParameter('sort', `Sort by ${sort} only with state=by_courier or by_shop.`)
  }
  const list = tableRequest(ctx, {
    sort,
    keyKind: 'timestamp',
    parameters: [...FILTERS, 'sort'],
    filters,
  })
  return { ...filters, sort, list }
}

export function cashExportQuery(ctx: HttpContext): ShopCashFilterQuery {
  closedQuery(ctx, FILTERS)
  return filterQuery(ctx)
}

const filtersOf = (shopId: string, { from, to, channel, q }: ShopCashFilterQuery) => ({
  shopId,
  channel,
  search: q === undefined ? undefined : shopOrderSearch(q),
  collectedFrom: from === undefined ? undefined : kathmanduDayStart(from),
  collectedBefore: to === undefined ? undefined : kathmanduDayStart(to, 1),
})

const totalJson = ({ orders, amountMinor }: CashTotal) => ({
  orders,
  amount: money(amountMinor, 'NPR'),
})

/*
 * The page's `cash` prop: one page of the orders, the amount and the number of orders of each state,
 * the number of all of them (`orders`, on whatever day the cash was collected), and the way on and
 * back. `total` is the open tab's own number, from the same totals, which are exact.
 */
export async function shopCashTable(shopId: string, query: ShopCashQuery) {
  const { state, sort, list } = query
  const filters = filtersOf(shopId, query)
  const [page, { orders, byState: totals }] = await Promise.all([
    shopCashList({ ...filters, state, sort, limit: list.limit, seek: list.seek }),
    shopCashTotals(filters),
  ])
  const count = state === undefined ? orders : totals[state].orders
  return {
    items: page.items.map(shopCashOrderJson),
    totals: {
      to_collect: totalJson(totals.to_collect),
      by_courier: totalJson(totals.by_courier),
      by_shop: totalJson(totals.by_shop),
      not_collected: totalJson(totals.not_collected),
    },
    orders,
    meta: list.meta(page, { count, isCapped: false }),
    // A file longer than `exportShopCash` writes is said before the member asks for it.
    csv_too_long: tooLongForCsv(count),
  }
}

/*
 * The names of the columns are fixed, for whoever reads the file with a program. There is nothing of
 * the customer in it (07 §5.2 rule 3) and no row of totals, which a sum over the column would count again.
 */
const COLUMNS = [
  'order_number',
  'placed_on',
  'state',
  'amount_npr',
  'courier',
  'tracking_number',
  'collected_on',
  'collected_at',
] as const

const cellsOf = (order: ShopCashOrder): CsvCell[] => [
  order.number,
  kathmanduDayOf(order.placedAt),
  order.state,
  minorToRupeesFixed(order.amountMinor),
  order.courierName ?? '',
  order.trackingNumber ?? '',
  order.collectedAt === null ? '' : kathmanduDayOf(order.collectedAt),
  order.collectedAt === null ? '' : kathmanduClockOf(order.collectedAt),
]

export async function cashCsv(shopId: string, query: ShopCashFilterQuery, most = EXPORT_MAX_LINES) {
  const lines = await shopCashLines({ ...filtersOf(shopId, query), state: query.state }, most + 1)
  if (tooLongForCsv(lines.length, most)) {
    throw invalidParameter('state', `Choose fewer orders: a file has at most ${most} lines.`)
  }
  return csvText(COLUMNS, lines.map(cellsOf))
}
