import type { HttpContext } from '@adonisjs/core/http'
import type { Logger } from '@adonisjs/core/logger'
import {
  SALES_CHANNELS,
  SHOP_ORDER_SORTS,
  SHOP_ORDER_STATUSES,
  shopOrderCounts,
  shopOrderList,
  type SalesChannel,
  type ShopOrderListFilters,
  type ShopOrderSearch,
  type ShopOrderSort,
} from '#modules/orders/queries'
import type { ShopOrderStatus } from '#modules/orders/domain/shop_order_status'
import { orderNumberStart } from '#shared/constants/orders'
import { kathmanduDayStart } from '#shared/format/kathmandu'
import { PARCEL_STEPS, type ParcelStep } from '#shared/orders/parcel_step'
import { shopOrderListItemJson } from '#transformers/seller/shop_order_seller_transformer'
import { tabCountsJson } from '#transformers/seller/tab_counts_transformer'
import {
  dateFilter,
  invalidParameter,
  oneOf,
  tableRequest,
  textFilter,
  type SortKeyKind,
  type TableRequest,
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
 * - `parcel`, a step of an accepted order's parcel (`PARCEL_STEPS`), and `cod_missing`, only
 *   `true`: the orders whose cash outcome is not recorded yet;
 * - `sold`, only `true`: the orders that count as a sale, those the workspace's figures add up,
 *   and `channel`, where they were bought (`unknown` for one from before it was recorded);
 * - `q`, at most 100 characters: the start of the order's number, with or without its
 *   `DN-` (`orderNumberStart`), the start of its parcel's tracking number, or, when it is
 *   four digits, the last four of the recipient's phone, which each row shows. Never a
 *   whole phone or a name, which the list hides (07 §5.2 rule 1);
 * - `sort`, `created_desc` (the default) or `created_asc`, `total_desc` or
 *   `total_asc`, and `due_asc` or `due_desc`, which need `status=awaiting_acceptance`,
 *   where `due_asc` is the default;
 * - `cursor`, of the page after or the page before, and `limit` (`tableRequest`).
 *
 * Anything else, a value outside these, a repeated parameter or a cursor made for
 * another sort or other filters is 400 `INVALID_QUERY_PARAMETER`, which the page
 * turns into a redirect without the parameter (`pathWithoutRefused`). The cursor's
 * key is the sort column (`SORT_KEY`).
 */
export const LIST_SHOP_ORDER_PARAMETERS = [
  'status',
  'from',
  'to',
  'late',
  'parcel',
  'cod_missing',
  'sold',
  'channel',
  'q',
  'sort',
] as const

// The bound of `q` on the seller's lists of orders and parcels (docs/06 §6.3).
export const ORDER_SEARCH_MAX = 100

const SORT_KEY: Record<ShopOrderSort, SortKeyKind> = {
  created_desc: 'timestamp',
  created_asc: 'timestamp',
  total_desc: 'integer',
  total_asc: 'integer',
  due_asc: 'timestamp',
  due_desc: 'timestamp',
}

const BOOLEANS = ['true', 'false'] as const

export type ShopOrderListQuery = {
  status: ShopOrderStatus | undefined
  from: string | undefined
  to: string | undefined
  late: boolean | undefined
  parcel: ParcelStep | undefined
  codMissing: boolean
  sold: boolean
  channel: SalesChannel | undefined
  q: string | undefined
  sort: ShopOrderSort
  list: TableRequest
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
  const parcel = oneOf(ctx, 'parcel', PARCEL_STEPS)
  const codMissing = oneOf(ctx, 'cod_missing', ['true'] as const) === 'true'
  const sold = oneOf(ctx, 'sold', ['true'] as const) === 'true'
  const channel = oneOf(ctx, 'channel', SALES_CHANNELS)
  const q = textFilter(ctx, 'q', ORDER_SEARCH_MAX)
  const sort =
    oneOf(ctx, 'sort', SHOP_ORDER_SORTS) ??
    (status === 'awaiting_acceptance' ? 'due_asc' : 'created_desc')
  if ((sort === 'due_asc' || sort === 'due_desc') && status !== 'awaiting_acceptance') {
    throw invalidParameter('sort', `Sort by ${sort} only with status=awaiting_acceptance.`)
  }
  const list = tableRequest(ctx, {
    sort,
    keyKind: SORT_KEY[sort],
    parameters: LIST_SHOP_ORDER_PARAMETERS,
    // Left out of the cursor when they are off, as a filter that was not sent.
    filters: {
      status,
      from,
      to,
      late,
      parcel,
      cod_missing: codMissing || undefined,
      sold: sold || undefined,
      channel,
      q,
    },
  })
  return { status, from, to, late, parcel, codMissing, sold, channel, q, sort, list }
}

// What `q` looks for, on either list.
export const shopOrderSearch = (q: string): ShopOrderSearch => ({
  numberStart: orderNumberStart(q),
  trackingStart: q.trim().toLowerCase(),
  phoneLast4: /^\d{4}$/.test(q.trim()) ? q.trim() : null,
})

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
    parcel: query.parcel,
    codMissing: query.codMissing,
    sold: query.sold,
    channel: query.channel,
    search: query.q === undefined ? undefined : shopOrderSearch(query.q),
    sort: query.sort,
    limit: query.list.limit,
    seek: query.list.seek,
    now,
  }
}

/*
 * One page of the list as the operation answers it and as the page's `orders` prop holds it:
 * the rows, the way on and back, how many rows match, and the number on each tab. `total` is
 * the open tab's own number, so the two can never differ on one page.
 */
export async function shopOrderTable(
  shopId: string,
  query: ShopOrderListQuery,
  options: { now: Date; logger: Logger }
) {
  const filters = shopOrderListFilters(shopId, query, options.now)
  const [page, counts] = await Promise.all([shopOrderList(filters), shopOrderCounts(filters)])
  const total =
    query.status === undefined
      ? counts.all
      : query.status === 'awaiting_payment'
        ? { count: 0, isCapped: false }
        : counts[query.status]
  return {
    items: page.items.map((item) => shopOrderListItemJson(item, { logger: options.logger })),
    meta: { ...query.list.meta(page, total), status_counts: tabCountsJson(counts) },
  }
}
