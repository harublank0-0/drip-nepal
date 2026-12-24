import { shopProductTableQuery, type ShopProductTableState } from './shop_product_table.js'
import type { TableQuery } from './table_state.js'

/*
 * The state of the seller's stock table (docs/08 §2.5 `/inventory`, §7.2; 06 §6.3 `listInventory`)
 * and its address: the products table's, since it lists the same products with the same tabs,
 * search and sorts, and "Out of stock" and "Running low". No browser API and no React here.
 */
export type ShopStockTableState = ShopProductTableState & {
  out_of_stock: boolean
  low_stock: boolean
}

export type StockLevelFilter = 'out_of_stock' | 'low_stock'

// One of the two at a time: every sold-out size is a low one, so both together would only ever
// show the sold-out ones and leave the other button pressed for nothing.
export const onStockLevel = (
  state: ShopStockTableState,
  level: StockLevelFilter | null
): ShopStockTableState => ({
  ...state,
  out_of_stock: level === 'out_of_stock',
  low_stock: level === 'low_stock',
})

export function shopStockTableQuery(state: ShopStockTableState): TableQuery {
  const query = shopProductTableQuery(state)
  if (state.out_of_stock) query.out_of_stock = 'true'
  if (state.low_stock) query.low_stock = 'true'
  return query
}

// "Clear filters": the tab, the sort and the page size stay (08 §7.2).
export const clearedStockFilters = (state: ShopStockTableState): ShopStockTableState => ({
  ...onStockLevel(state, null),
  q: null,
})

// Whether customers find a variant sold out, as `out_of_stock` asks it (06 §6.3): it is on sale and
// has no unit left, because it has none or every one is reserved.
export const isSoldOut = ({
  status,
  available,
}: {
  status: 'active' | 'archived'
  available: number
}) => status === 'active' && available === 0

// Whether a variant on sale is running low but not sold out: at most as many units left as the shop
// chose (01 AC-FR-INV-004-1).
export const isRunningLow = (
  { status, available }: { status: 'active' | 'archived'; available: number },
  threshold: number
) => status === 'active' && available > 0 && available <= threshold
