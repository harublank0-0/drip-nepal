import type { HttpContext } from '@adonisjs/core/http'
import {
  SHOP_ORDER_SORTS,
  SHOP_ORDER_STATUSES,
  type ShopOrderListFilters,
  type ShopOrderSort,
} from '#modules/orders/queries'
import type { ShopOrderStatus } from '#modules/orders/domain/shop_order_status'
import {
  dateFilter,
  invalidParameter,
  kathmanduDayStart,
  listRequest,
  oneOf,
  type ListRequest,
} from '#controllers/support/cursor'

/*
 * The query string of `listShopOrders` (docs/06 §6.3 `listShopOrders` row, §6.2,
 * §3.3; R1-S part 6a), read the same way by the JSON operation and the seller's
 * order list page, so the page's URL holds exactly the operation's parameters (08
 * §7.2) and a cursor of one works on the other. The parameter list is closed:
 *
 * - `status`, one shop-order status; `awaiting_payment` is accepted and matches
 *   nothing, because the list only holds shop orders that reached
 *   `awaiting_acceptance` (07 §5.2 rule 0);
 * - `from` and `to`, Kathmandu dates (`YYYY-MM-DD`, from the year 2000), each
 *   inclusive, turned into the half-open UTC range `[start of from, start of the day
 *   after to)` on the shop order's creation; a `to` before `from` is refused;
 * - `late`, `true` or `false` (05 §6.1's flag);
 * - `sort`, `created_desc` (the default) or `due_asc`, which needs
 *   `status=awaiting_acceptance` and is its default there;
 * - `cursor` and `limit` (`listRequest`).
 *
 * Anything else, a value outside these, a repeated parameter or a cursor made for
 * another sort or other filters is 400 `INVALID_QUERY_PARAMETER`, which the page
 * turns into a redirect without the parameter (`pathWithoutRefused`). The cursor's
 * key is the sort column (`created_at`, or `acceptance_due_at` for `due_asc`).
 */
export const LIST_SHOP_ORDER_PARAMETERS = ['status', 'from', 'to', 'late', 'sort'] as const

const BOOLEANS = ['true', 'false'] as const

export type ShopOrderListQuery = {
  status: ShopOrderStatus | undefined
  from: string | undefined
  to: string | undefined
  late: boolean | undefined
  sort: ShopOrderSort
  list: ListRequest
}

export function shopOrderListQuery(ctx: HttpContext): ShopOrderListQuery {
  const status = oneOf(ctx, 'status', SHOP_ORDER_STATUSES)
  const from = dateFilter(ctx, 'from')
  const to = dateFilter(ctx, 'to')
  // Both are `YYYY-MM-DD`, so the text order is the date order.
  if (from !== undefined && to !== undefined && to < from) {
    throw invalidParameter('to', 'Send a to date on or after the from date.')
  }
  const lateText = oneOf(ctx, 'late', BOOLEANS)
  const late = lateText === undefined ? undefined : lateText === 'true'
  const sort =
    oneOf(ctx, 'sort', SHOP_ORDER_SORTS) ??
    (status === 'awaiting_acceptance' ? 'due_asc' : 'created_desc')
  if (sort === 'due_asc' && status !== 'awaiting_acceptance') {
    throw invalidParameter('sort', 'Sort by due_asc only with status=awaiting_acceptance.')
  }
  const list = listRequest(ctx, {
    sort,
    keyKind: 'timestamp',
    parameters: LIST_SHOP_ORDER_PARAMETERS,
    filters: { status, from, to, late },
  })
  return { status, from, to, late, sort, list }
}

// The query's filters for the resolved shop, read at `now`.
export function shopOrderListFilters(
  shopId: string,
  query: ShopOrderListQuery,
  now: Date
): ShopOrderListFilters {
  return {
    shopId,
    status: query.status,
    createdFrom: query.from === undefined ? undefined : kathmanduDayStart(query.from),
    createdBefore: query.to === undefined ? undefined : kathmanduDayStart(query.to, 1),
    late: query.late,
    sort: query.sort,
    limit: query.list.limit,
    seek: query.list.seek,
    now,
  }
}
