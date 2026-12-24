import { shopProductTableQuery, type ShopProductTableState } from './shop_product_table.js'
import type { TableQuery } from './table_state.js'

/*
 * The state of the seller's stock table (docs/08 §2.5 `/inventory`, §7.2; 06 §6.3 `listInventory`)
 * and its address: the products table's, since it lists the same products with the same tabs,
 * search and sorts, and "Out of stock". No browser API and no React here.
 */
export type ShopStockTableState = ShopProductTableState & { out_of_stock: boolean }

export function shopStockTableQuery(state: ShopStockTableState): TableQuery {
  const query = shopProductTableQuery(state)
  if (state.out_of_stock) query.out_of_stock = 'true'
  return query
}

// "Clear filters": the tab, the sort and the page size stay (08 §7.2).
export const clearedStockFilters = (state: ShopStockTableState): ShopStockTableState => ({
  ...state,
  q: null,
  out_of_stock: false,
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
