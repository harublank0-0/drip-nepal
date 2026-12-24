import type { HttpContext } from '@adonisjs/core/http'
import {
  LIST_PRODUCT_STATUSES,
  listShopProducts,
  productListDetails,
  SHOP_PRODUCT_SORTS,
  shopProductCounts,
  type ShopProductSort,
} from '#modules/catalog/queries'
import type { ProductStatus } from '#modules/catalog/domain/product_status'
import { availableOf } from '#modules/inventory/queries'
import { sellerProductListItemJson } from '#transformers/seller/product_transformer'
import { tabCountsJson } from '#transformers/seller/tab_counts_transformer'
import {
  oneOf,
  tableRequest,
  textFilter,
  type SortKeyKind,
  type TableRequest,
} from '#controllers/support/cursor'

/*
 * The query string of `listShopProducts` (docs/06 §6.3, §6.2), read the same way by the JSON
 * operation and the seller's products page, so the page's address holds exactly the operation's
 * parameters (08 §7.2) and a cursor of one works on the other. The parameter list is closed:
 *
 * - `status`, one product status; without it, every product but the archived ones;
 * - `q`, the start of a title or of a SKU, at most 100 characters;
 * - `sort`, `updated_desc` (the default) or `updated_asc`, `title_asc` or `title_desc`;
 * - `cursor`, of the page after or the page before, and `limit` (`tableRequest`).
 *
 * Anything else is 400 `INVALID_QUERY_PARAMETER`, which the page turns into a redirect without the
 * parameter (`pathWithoutRefused`).
 */
const LIST_SHOP_PRODUCT_PARAMETERS = ['status', 'q', 'sort'] as const

// The bound of `q` on seller lists (docs/06 §6.3).
export const SHOP_PRODUCT_SEARCH_MAX = 100

export const SHOP_PRODUCT_SORT_KEY: Record<ShopProductSort, SortKeyKind> = {
  updated_desc: 'timestamp',
  updated_asc: 'timestamp',
  title_asc: 'text',
  title_desc: 'text',
}

export type ShopProductListQuery = {
  status: ProductStatus | undefined
  q: string | undefined
  sort: ShopProductSort
  list: TableRequest
}

export function shopProductListQuery(ctx: HttpContext): ShopProductListQuery {
  const status = oneOf(ctx, 'status', LIST_PRODUCT_STATUSES)
  const q = textFilter(ctx, 'q', SHOP_PRODUCT_SEARCH_MAX)
  const sort = oneOf(ctx, 'sort', SHOP_PRODUCT_SORTS) ?? 'updated_desc'
  const list = tableRequest(ctx, {
    sort,
    keyKind: SHOP_PRODUCT_SORT_KEY[sort],
    parameters: LIST_SHOP_PRODUCT_PARAMETERS,
    filters: { status, q },
  })
  return { status, q, sort, list }
}

/*
 * One page of the list as the operation answers it and as the page's `products` prop holds it: the
 * rows, the way on and back, how many products match, and the number on each tab. The photo, the
 * prices and the stock are read for the rows of the page only. `total` is the open tab's own
 * number, so the two can never differ on one page.
 */
export async function shopProductTable(shopId: string, query: ShopProductListQuery) {
  const { status, q, sort, list } = query
  const [page, counts] = await Promise.all([
    listShopProducts({ shopId, status, q, sort, limit: list.limit, seek: list.seek }),
    shopProductCounts({ shopId, q }),
  ])
  const ids = page.items.map((item) => item.id)
  const [details, available] = await Promise.all([
    productListDetails(shopId, ids),
    availableOf(shopId, ids),
  ])
  return {
    items: page.items.map((item) =>
      sellerProductListItemJson(item, details.get(item.id), available.get(item.id))
    ),
    meta: {
      ...list.meta(page, counts[status ?? 'all']),
      status_counts: tabCountsJson(counts),
    },
  }
}
