import type { HttpContext } from '@adonisjs/core/http'
import type { ProductStatus } from '#modules/catalog/domain/product_status'
import {
  LIST_PRODUCT_STATUSES,
  SHOP_PRODUCT_SORTS,
  type ShopProductSort,
} from '#modules/catalog/queries'
import { listInventory, stockTableCounts } from '#modules/inventory/queries'
import { NO_DETAILS, productListDetails } from '#modules/catalog/queries'
import { unitsSoldOf } from '#modules/orders/queries'
import { lowStockThreshold } from '#modules/shops/queries'
import { SOLD_LATELY_DAYS } from '#shared/constants/inventory'
import { kathmanduDayOf, kathmanduDayStart } from '#shared/format/kathmandu'
import { inventoryListItemJson } from '#transformers/seller/inventory_transformer'
import { tabCountsJson } from '#transformers/seller/tab_counts_transformer'
import { oneOf, tableRequest, textFilter, type TableRequest } from '#controllers/support/cursor'
import {
  SHOP_PRODUCT_SEARCH_MAX,
  SHOP_PRODUCT_SORT_KEY,
} from '#controllers/support/shop_product_list'

/*
 * The query string of `listInventory` (docs/06 §6.3, §6.2), read the same way by the JSON
 * operation and the seller's stock page, so the page's address holds exactly the operation's
 * parameters (08 §7.2) and a cursor of one works on the other. The parameter list is closed:
 *
 * - `status`, `q` and `sort`, as on `listShopProducts` (shop_product_list.ts);
 * - `out_of_stock` and `low_stock`, which take only `true`: the products with a sold-out size, and
 *   those with a size that has at most as many units left as the shop calls running low;
 * - `cursor`, of the page after or the page before, and `limit`, in products (`tableRequest`).
 *
 * Anything else is 400 `INVALID_QUERY_PARAMETER`, which the page turns into a redirect without the
 * parameter (`pathWithoutRefused`).
 */
const LIST_INVENTORY_PARAMETERS = ['status', 'q', 'out_of_stock', 'low_stock', 'sort'] as const

export type ShopStockListQuery = {
  status: ProductStatus | undefined
  q: string | undefined
  outOfStock: boolean
  lowStock: boolean
  sort: ShopProductSort
  list: TableRequest
}

export function shopStockListQuery(ctx: HttpContext): ShopStockListQuery {
  const status = oneOf(ctx, 'status', LIST_PRODUCT_STATUSES)
  const q = textFilter(ctx, 'q', SHOP_PRODUCT_SEARCH_MAX)
  const outOfStock = oneOf(ctx, 'out_of_stock', ['true'] as const) === 'true'
  const lowStock = oneOf(ctx, 'low_stock', ['true'] as const) === 'true'
  const sort = oneOf(ctx, 'sort', SHOP_PRODUCT_SORTS) ?? 'updated_desc'
  const list = tableRequest(ctx, {
    sort,
    keyKind: SHOP_PRODUCT_SORT_KEY[sort],
    parameters: LIST_INVENTORY_PARAMETERS,
    // Left out of the cursor when they are off, as a filter that was not sent.
    filters: {
      status,
      q,
      out_of_stock: outOfStock || undefined,
      low_stock: lowStock || undefined,
    },
  })
  return { status, q, outOfStock, lowStock, sort, list }
}

/*
 * One page of the list as the operation answers it and as the page's `inventory` prop holds it: the
 * products with their variants' stock, the way on and back, how many products match, and the number
 * on each tab. `total` is the open tab's own number, so the two can never differ on one page.
 */
export async function shopStockTable(shopId: string, query: ShopStockListQuery) {
  const { status, q, outOfStock, lowStock, sort, list } = query
  const runsLowAt = await lowStockThreshold(shopId)
  const filters = { shopId, q, outOfStock, runsLowAt: lowStock ? runsLowAt : undefined }
  const [page, counts] = await Promise.all([
    listInventory({ ...filters, status, sort, limit: list.limit, seek: list.seek }),
    stockTableCounts(filters),
  ])
  const now = new Date()
  const [sold, details] = await Promise.all([
    unitsSoldOf(
      shopId,
      page.items.flatMap((item) => item.variants.map((variant) => variant.id)),
      { from: kathmanduDayStart(kathmanduDayOf(now), 1 - SOLD_LATELY_DAYS), before: now }
    ),
    productListDetails(
      shopId,
      page.items.map((item) => item.productId)
    ),
  ])
  return {
    items: page.items.map((item) =>
      inventoryListItemJson(item, {
        sold,
        imageKeys: (details.get(item.productId) ?? NO_DETAILS).primaryImageKeys,
      })
    ),
    meta: {
      ...list.meta(page, counts[status ?? 'all']),
      status_counts: tabCountsJson(counts),
      low_stock_threshold: runsLowAt,
    },
  }
}
