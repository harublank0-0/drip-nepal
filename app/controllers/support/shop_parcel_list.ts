import type { HttpContext } from '@adonisjs/core/http'
import type { Logger } from '@adonisjs/core/logger'
import {
  SHOP_PARCEL_SORTS,
  shopParcelCounts,
  shopParcelList,
  type ShopParcelSort,
} from '#modules/orders/queries'
import { DELIVERY_STEPS, isFinishedStep, type DeliveryStep } from '#shared/orders/parcel_step'
import { shopParcelJson } from '#transformers/seller/shop_parcel_transformer'
import { tabCountsJson } from '#transformers/seller/tab_counts_transformer'
import { oneOf, tableRequest, textFilter, type TableRequest } from '#controllers/support/cursor'
import { ORDER_SEARCH_MAX, shopOrderSearch } from '#controllers/support/shop_order_list'

/*
 * The query string of `listShopParcels` (docs/06 §6.3, §6.2), read the same way by the JSON
 * operation and the seller's delivery page, so the page's address holds exactly the operation's
 * parameters (08 §7.2) and a cursor of one works on the other. The parameter list is closed:
 *
 * - `step`, where the parcel stands (`DELIVERY_STEPS`); without it the list holds every parcel that
 *   is left to do;
 * - `q`, as on `listShopOrders`: the start of the order's number or of the tracking number, or the
 *   last four digits of the recipient's phone;
 * - `sort`, `updated_asc` or `updated_desc`, by the parcel's last news: the one that has waited
 *   longest first, but for a finished step, where the latest is first;
 * - `cursor`, of the page after or the page before, and `limit` (`tableRequest`).
 *
 * Anything else is 400 `INVALID_QUERY_PARAMETER`, which the page turns into a redirect without the
 * parameter (`pathWithoutRefused`).
 */
const LIST_SHOP_PARCEL_PARAMETERS = ['step', 'q', 'sort'] as const

export type ShopParcelListQuery = {
  step: DeliveryStep | undefined
  q: string | undefined
  sort: ShopParcelSort
  list: TableRequest
}

export function shopParcelListQuery(ctx: HttpContext): ShopParcelListQuery {
  const step = oneOf(ctx, 'step', DELIVERY_STEPS)
  const q = textFilter(ctx, 'q', ORDER_SEARCH_MAX)
  const sort =
    oneOf(ctx, 'sort', SHOP_PARCEL_SORTS) ??
    (isFinishedStep(step ?? null) ? 'updated_desc' : 'updated_asc')
  const list = tableRequest(ctx, {
    sort,
    keyKind: 'timestamp',
    parameters: LIST_SHOP_PARCEL_PARAMETERS,
    filters: { step, q },
  })
  return { step, q, sort, list }
}

/*
 * One page of the queue as the operation answers it and as the page's `parcels` prop holds it: the
 * rows, the way on and back, how many match, and the number on each tab. `total` is the open tab's
 * own number, so the two can never differ on one page.
 */
export async function shopParcelTable(
  shopId: string,
  query: ShopParcelListQuery,
  options: { logger: Logger }
) {
  const { step, q, sort, list } = query
  const filters = { shopId, search: q === undefined ? undefined : shopOrderSearch(q) }
  const [page, counts] = await Promise.all([
    shopParcelList({ ...filters, step, sort, limit: list.limit, seek: list.seek }),
    shopParcelCounts(filters),
  ])
  return {
    items: page.items.map((parcel) => shopParcelJson(parcel, options)),
    meta: { ...list.meta(page, counts[step ?? 'all']), step_counts: tabCountsJson(counts) },
  }
}
