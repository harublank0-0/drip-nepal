import { DEFAULT_PAGE_SIZE, type TableQuery } from './table_state.js'

/*
 * The state of the seller's products table (docs/08 §2.5 `/products`, §7.2; 06 §6.3
 * `listShopProducts`) and its address. No browser API and no React here.
 */
export type ShopProductTableState = {
  status: string | null
  q: string | null
  sort: string
  limit: number
}

/*
 * The tabs, in the order they show. "All" is the list without a status, which leaves the archived
 * products out, so they have the last tab to themselves.
 */
export const PRODUCT_TABS = [
  'all',
  'published',
  'draft',
  'unpublished',
  'pending_review',
  'rejected',
  'blocked',
  'archived',
] as const
export type ProductTab = (typeof PRODUCT_TABS)[number]

// A product gets into these by a review or by staff, so most shops never have one: their tabs show
// only when they hold something, or are open.
const RARE: readonly ProductTab[] = ['pending_review', 'rejected', 'blocked']

type Counts = Record<ProductTab, { count: number }>

export const productTabOf = (status: string | null): ProductTab | null =>
  status === null ? 'all' : (PRODUCT_TABS.find((tab) => tab !== 'all' && tab === status) ?? null)

export function shownProductTabs(counts: Counts, status: string | null): ProductTab[] {
  const open = productTabOf(status)
  return PRODUCT_TABS.filter((tab) => !RARE.includes(tab) || tab === open || counts[tab].count > 0)
}

// Whether archived products are all the shop has, for a list that found nothing without a filter.
export const onlyArchived = (counts: Counts) => counts.all.count === 0 && counts.archived.count > 0

export const PRODUCT_SORTS = ['updated_desc', 'updated_asc', 'title_asc', 'title_desc'] as const
export type ProductSort = (typeof PRODUCT_SORTS)[number]
export const DEFAULT_PRODUCT_SORT: ProductSort = 'updated_desc'

// The state on another tab: the search, the sort and the page size stay.
export const onProductTab = <State extends ShopProductTableState>(
  state: State,
  tab: ProductTab
): State => ({ ...state, status: tab === 'all' ? null : tab })

// The operation's parameters, without what is the default.
export function shopProductTableQuery(state: ShopProductTableState): TableQuery {
  const query: TableQuery = {}
  if (state.status !== null) query.status = state.status
  if (state.q !== null) query.q = state.q
  if (state.sort !== DEFAULT_PRODUCT_SORT) query.sort = state.sort
  if (state.limit !== DEFAULT_PAGE_SIZE) query.limit = String(state.limit)
  return query
}

/*
 * What a move answered, shown at once while the list is read again: the product as the answer has
 * it, until a list as new as the answer arrives (each move makes the next `version`, 06 §8).
 */
export type AnsweredMove = { status: string; version: number }

export const asAnswered = <Product extends AnsweredMove>(
  product: Product,
  answer: AnsweredMove | undefined
): Product =>
  answer !== undefined && answer.version > product.version
    ? { ...product, status: answer.status, version: answer.version }
    : product

// A move's outcome, as `useApiMutation` answers it.
type MoveOutcome =
  | { ok: true }
  | { ok: false; offline: true }
  | { ok: false; problem: { code: string; errors?: readonly unknown[] } }

export type AfterMove = {
  // `refused` is the publish gate's list of what is missing, `wait` the limit's countdown.
  show: 'done' | 'refused' | 'wait' | 'offline' | 'problem'
  // The archive dialog stays only while its own button can be pressed again.
  closeDialog: boolean
  // What the page shows is out of date.
  readAgain: boolean
  // The reason stands above the table, which a long one leaves out of view: a toast says so too. A
  // refused publish needs none, since it takes the focus, nor a wait that the dialog shows.
  toast: boolean
}

// The product, the shop's status or the caller's role changed since the page was read.
const OUT_OF_DATE = new Set([
  'INVALID_STATE_TRANSITION',
  'NOT_FOUND',
  'SHOP_NOT_ACTIVE',
  'FORBIDDEN',
])

// What the products page does once a move has its answer (docs/08 §7.2, §7.3).
export function afterMove(outcome: MoveOutcome, fromDialog: boolean): AfterMove {
  if (outcome.ok) return { show: 'done', closeDialog: true, readAgain: true, toast: false }
  if ('offline' in outcome) {
    return { show: 'offline', closeDialog: true, readAgain: false, toast: true }
  }
  const { code, errors } = outcome.problem
  if (code === 'RATE_LIMITED') {
    return { show: 'wait', closeDialog: false, readAgain: false, toast: !fromDialog }
  }
  if (code === 'VALIDATION_FAILED' && errors?.length) {
    return { show: 'refused', closeDialog: true, readAgain: false, toast: false }
  }
  return { show: 'problem', closeDialog: true, readAgain: OUT_OF_DATE.has(code), toast: true }
}
