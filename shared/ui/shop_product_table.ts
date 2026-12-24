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
export const onProductTab = (
  state: ShopProductTableState,
  tab: ProductTab
): ShopProductTableState => ({ ...state, status: tab === 'all' ? null : tab })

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
