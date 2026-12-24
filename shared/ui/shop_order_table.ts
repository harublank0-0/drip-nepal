import type { ParcelStep } from '../orders/parcel_step.js'
import type { SalesChannelKey } from './sales_period.js'
import { DEFAULT_PAGE_SIZE, type TableQuery } from './table_state.js'

/*
 * The state of the seller's orders table (docs/08 §2.5 `/orders`, §7.2; 06 §6.3 `listShopOrders`)
 * and its address. `awaiting_payment` is no tab: the list never holds such a shop order (07 §5.2
 * rule 0). No browser API and no React here.
 */
export type ShopOrderTableState = {
  status: string | null
  from: string | null
  to: string | null
  late: boolean | null
  parcel: ParcelStep | null
  cod_missing: boolean
  sold: boolean
  channel: SalesChannelKey | null
  q: string | null
  sort: string
  limit: number
}

export const ORDER_TABS = [
  'all',
  'awaiting_acceptance',
  'accepted',
  'completed',
  'cancelled',
  'rejected',
] as const
export type OrderTab = (typeof ORDER_TABS)[number]

// The tab a status belongs to; null for one no tab shows (typed into the address).
export function orderTabOf(status: string | null): OrderTab | null {
  if (status === null) return 'all'
  return ORDER_TABS.find((tab) => tab !== 'all' && tab === status) ?? null
}

// The sort a status lists by when the address names none (06 §6.3).
export const defaultOrderSort = (status: string | null) =>
  status === 'awaiting_acceptance' ? 'due_asc' : 'created_desc'

// The sorts a status can be listed by (06 §6.3): by the deadline only where every row has one to meet.
export const orderSorts = (status: string | null): readonly OrderSort[] =>
  status === 'awaiting_acceptance' ? [...DEADLINE_SORTS, ...EVERY_TAB_SORTS] : EVERY_TAB_SORTS

const DEADLINE_SORTS = ['due_asc', 'due_desc'] as const
const EVERY_TAB_SORTS = ['created_desc', 'created_asc', 'total_desc', 'total_asc'] as const
export type OrderSort = (typeof DEADLINE_SORTS)[number] | (typeof EVERY_TAB_SORTS)[number]

/*
 * The state on another tab: its own default sort, since the deadline sorts belong to the new
 * orders only and the server refuses them elsewhere. The search and the other filters stay.
 */
export function onOrderTab(state: ShopOrderTableState, tab: OrderTab): ShopOrderTableState {
  const status = tab === 'all' ? null : tab
  return { ...state, status, sort: defaultOrderSort(status) }
}

// The state without what narrows it; the tab, the sort and the page size stay.
export const withoutOrderFilters = (state: ShopOrderTableState): ShopOrderTableState => ({
  ...state,
  from: null,
  to: null,
  late: null,
  parcel: null,
  cod_missing: false,
  sold: false,
  channel: null,
  q: null,
})

export const hasOrderFilters = (state: ShopOrderTableState) =>
  state.from !== null ||
  state.to !== null ||
  state.late !== null ||
  state.parcel !== null ||
  state.cod_missing ||
  state.sold ||
  state.channel !== null ||
  state.q !== null

// The operation's parameters, without what is the default.
export function shopOrderTableQuery(state: ShopOrderTableState): TableQuery {
  const query: TableQuery = {}
  if (state.status !== null) query.status = state.status
  if (state.q !== null) query.q = state.q
  if (state.late !== null) query.late = String(state.late)
  if (state.parcel !== null) query.parcel = state.parcel
  if (state.cod_missing) query.cod_missing = 'true'
  if (state.sold) query.sold = 'true'
  if (state.channel !== null) query.channel = state.channel
  if (state.from !== null) query.from = state.from
  if (state.to !== null) query.to = state.to
  if (state.sort !== defaultOrderSort(state.status)) query.sort = state.sort
  if (state.limit !== DEFAULT_PAGE_SIZE) query.limit = String(state.limit)
  return query
}
