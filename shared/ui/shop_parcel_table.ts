import { DELIVERY_STEPS, isFinishedStep, type DeliveryStep } from '../orders/parcel_step.js'
import { DEFAULT_PAGE_SIZE, type TableQuery } from './table_state.js'

/*
 * The state of the seller's delivery page (docs/08 §2.5 `/delivery`, §7.2; 06 §6.3
 * `listShopParcels`) and its address. No browser API and no React here.
 */
export type ShopParcelTableState = {
  step: DeliveryStep | null
  q: string | null
  sort: string
  limit: number
}

// `all` is what is left to do; the finished parcels have the last two tabs (06 §6.3).
export const PARCEL_TABS = ['all', ...DELIVERY_STEPS] as const
export type ParcelTab = (typeof PARCEL_TABS)[number]

export const PARCEL_SORTS = ['updated_asc', 'updated_desc'] as const
export type ParcelSort = (typeof PARCEL_SORTS)[number]

// What has waited longest is first, but among the finished parcels the latest is.
export const defaultParcelSort = (step: DeliveryStep | null): ParcelSort =>
  isFinishedStep(step) ? 'updated_desc' : 'updated_asc'

// The state on another tab, in its own default order; the search and the page size stay.
export function onParcelTab(state: ShopParcelTableState, tab: ParcelTab): ShopParcelTableState {
  const step = tab === 'all' ? null : tab
  return { ...state, step, sort: defaultParcelSort(step) }
}

// The operation's parameters, without what is the default.
export function shopParcelTableQuery(state: ShopParcelTableState): TableQuery {
  const query: TableQuery = {}
  if (state.step !== null) query.step = state.step
  if (state.q !== null) query.q = state.q
  if (state.sort !== defaultParcelSort(state.step)) query.sort = state.sort
  if (state.limit !== DEFAULT_PAGE_SIZE) query.limit = String(state.limit)
  return query
}
