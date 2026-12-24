import { CASH_STATES, isCollectedState, type CashState } from '../orders/cash_state.js'
import type { SalesChannelKey } from './sales_period.js'
import { DEFAULT_PAGE_SIZE, type TableQuery } from './table_state.js'

/*
 * The state of the seller's Cash page (docs/08 §2.5 `/finance`, §7.2; 01 FR-SHOP-017) and its
 * address. The days are those of the collection, so they belong to the two tabs of collected cash
 * and go when another is opened. No browser API and no React here.
 */
export type ShopCashTableState = {
  state: CashState | null
  from: string | null
  to: string | null
  channel: SalesChannelKey | null
  q: string | null
  sort: string
  limit: number
}

export const CASH_TABS = ['all', ...CASH_STATES] as const
export type CashTab = (typeof CASH_TABS)[number]

const EVERY_TAB_SORTS = ['created_desc', 'created_asc'] as const
const COLLECTED_SORTS = ['collected_desc', 'collected_asc'] as const
export type CashSort = (typeof EVERY_TAB_SORTS)[number] | (typeof COLLECTED_SORTS)[number]

export const cashSorts = (state: CashState | null): readonly CashSort[] =>
  isCollectedState(state) ? [...COLLECTED_SORTS, ...EVERY_TAB_SORTS] : EVERY_TAB_SORTS

// The latest order is first, and among the collected ones the latest collection.
export const defaultCashSort = (state: CashState | null): CashSort =>
  isCollectedState(state) ? 'collected_desc' : 'created_desc'

/*
 * The state on another tab, in its own default order; the search, the channel and the page size
 * stay, and the days too between the two tabs that have them.
 */
export function onCashTab(table: ShopCashTableState, tab: CashTab): ShopCashTableState {
  const state = tab === 'all' ? null : tab
  const days = isCollectedState(state) ? {} : { from: null, to: null }
  return { ...table, ...days, state, sort: defaultCashSort(state) }
}

export const withoutCashFilters = (table: ShopCashTableState): ShopCashTableState => ({
  ...table,
  from: null,
  to: null,
  channel: null,
  q: null,
})

export const hasCashFilters = ({ from, to, channel, q }: ShopCashTableState) =>
  from !== null || to !== null || channel !== null || q !== null

// What the page and the file both narrow by; the file has its own order and no pages.
export function shopCashFilterQuery(table: ShopCashTableState): TableQuery {
  const query: TableQuery = {}
  if (table.state !== null) query.state = table.state
  if (table.q !== null) query.q = table.q
  if (table.channel !== null) query.channel = table.channel
  if (table.from !== null) query.from = table.from
  if (table.to !== null) query.to = table.to
  return query
}

// The page's parameters, without what is the default.
export function shopCashTableQuery(table: ShopCashTableState): TableQuery {
  const query = shopCashFilterQuery(table)
  if (table.sort !== defaultCashSort(table.state)) query.sort = table.sort
  if (table.limit !== DEFAULT_PAGE_SIZE) query.limit = String(table.limit)
  return query
}
