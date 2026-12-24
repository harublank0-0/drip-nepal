import type { HttpContext } from '@adonisjs/core/http'
import { stockTableCounts } from '#modules/inventory/queries'
import {
  SALES_CHANNELS,
  shopCash,
  shopOrderList,
  shopSales,
  shopWork,
  type SalesChannel,
  type SalesTotals,
} from '#modules/orders/queries'
import { shopGateAllows, shopMay } from '#modules/shops/permissions'
import { daysBetween, kathmanduDayOf } from '#shared/format/kathmandu'
import {
  SALES_PERIOD_MAX_DAYS,
  SALES_PERIODS,
  salesPeriod,
  type SalesPeriod,
} from '#shared/ui/sales_period'
import { money } from '#transformers/catalog/storefront_transformer'
import { shopOrderListItemJson } from '#transformers/seller/shop_order_seller_transformer'
import { dateFilter, invalidParameter, oneOf } from '#controllers/support/cursor'

/*
 * What the seller's first page says of the shop's day (01 FR-SHOP-017; docs/08 §2.5 root row;
 * docs/12 §9, workspace part V2b). The address holds the period (`period`, and `from` and `to` with
 * `custom`) and the channel; a value outside those is 400 `INVALID_QUERY_PARAMETER`, which the page
 * turns into a redirect without it (`pathWithoutRefused`).
 */
export type ShopTodayQuery = { period: SalesPeriod; channel: SalesChannel | undefined }

export function shopTodayQuery(ctx: HttpContext, now: Date): ShopTodayQuery {
  const key = oneOf(ctx, 'period', SALES_PERIODS) ?? 'today'
  const from = dateFilter(ctx, 'from')
  const to = dateFilter(ctx, 'to')
  const channel = oneOf(ctx, 'channel', SALES_CHANNELS)
  if (key !== 'custom') {
    if (from !== undefined) throw invalidParameter('from', 'Send from only with period=custom.')
    if (to !== undefined) throw invalidParameter('to', 'Send to only with period=custom.')
    return { period: salesPeriod(key, now), channel }
  }
  if (from === undefined || to === undefined) {
    throw invalidParameter('period', 'Send from and to with period=custom.')
  }
  // All are `YYYY-MM-DD`, so the text order is the date order.
  if (to < from) throw invalidParameter('to', 'Send a to date on or after the from date.')
  if (to > kathmanduDayOf(now)) throw invalidParameter('to', 'Send a to date that is not to come.')
  if (daysBetween(from, to) > SALES_PERIOD_MAX_DAYS) {
    throw invalidParameter('from', `Send at most ${SALES_PERIOD_MAX_DAYS} days.`)
  }
  return { period: salesPeriod('custom', now, { from, to }), channel }
}

const RECENT_ORDERS = 6

/*
 * The page's props, each only for a member who may read it while the shop's status opens its
 * orders (07 §4.5 "Page routes"): a prop that is absent is not known to the page, so it never shows
 * a zero for a figure it may not tell (01 AC-FR-SHOP-017-9).
 *
 * - `day`, for everyone: the period and channel in force, what it is held against, and when this
 *   was read;
 * - `sales` and `cash` with `shop.finance.view`: the figures of the period and of the one before,
 *   the hours or days that sold something, and the cash on delivery (`shopSales`, `shopCash`);
 * - `work`: what waits, each kind under the permission of the list its count opens, the orders'
 *   with `shop.orders.view` and the low stock with `shop.products.view`;
 * - `recent_orders` with `shop.orders.view`: the newest rows of `listShopOrders`, by the same query
 *   and transformer.
 *
 * All but `day` are functions, which Inertia calls only for a prop that the visit asks for: another
 * period does not count the work again, and a poll not the set-up.
 */
export function shopToday(ctx: HttpContext, query: ShopTodayQuery, now: Date) {
  const { shop } = ctx
  const { period, channel } = query
  const open = shopGateAllows(shop, 'orders_view')
  const mayOrders = open && shopMay(shop.actor, 'shop.orders.view')
  const mayFinance = open && shopMay(shop.actor, 'shop.finance.view')
  const mayStock =
    shopGateAllows(shop, 'products_view') && shopMay(shop.actor, 'shop.products.view')
  return {
    day: {
      key: period.key,
      ...period.span,
      by: period.by,
      running: period.running,
      previous: {
        ...period.previous.span,
        through_same_time: period.previous.throughSameTime,
      },
      channel: channel ?? null,
      today: kathmanduDayOf(now),
      read_at: now.toISOString(),
    },
    ...(mayFinance
      ? { sales: () => salesOf(shop.id, query), cash: () => cashOf(shop.id, query) }
      : {}),
    ...(mayOrders || mayStock ? { work: () => workOf(shop.id, { mayOrders, mayStock }) } : {}),
    ...(mayOrders ? { recent_orders: () => recentOf(ctx, now) } : {}),
  }
}

async function salesOf(shopId: string, { period, channel }: ShopTodayQuery) {
  const [now, before] = await Promise.all([
    shopSales({ shopId, ...period.window, channel }, period.by),
    shopSales({ shopId, ...period.previous.window, channel }, 'day'),
  ])
  return {
    totals: totalsJson(now.totals),
    previous: totalsJson(before.totals),
    buckets: now.buckets.map(({ at, orders, units, netSalesMinor }) => ({
      at,
      orders,
      units,
      net_sales: money(netSalesMinor, 'NPR'),
    })),
  }
}

async function cashOf(shopId: string, { period, channel }: ShopTodayQuery) {
  const { toCollect, collected } = await shopCash({ shopId, ...period.window, channel })
  return {
    to_collect: { orders: toCollect.orders, amount: money(toCollect.amountMinor, 'NPR') },
    collected_by_courier: money(collected.byCourierMinor, 'NPR'),
    collected_by_shop: money(collected.byShopMinor, 'NPR'),
  }
}

async function workOf(shopId: string, may: { mayOrders: boolean; mayStock: boolean }) {
  const orders = may.mayOrders ? await shopWork(shopId) : null
  const stock = may.mayStock ? await stockTableCounts({ shopId, lowStock: true }) : null
  return {
    items: [
      ...(orders?.items ?? []).map(({ kind, count, since }) => ({
        kind,
        count: count.count,
        is_capped: count.isCapped,
        since: since?.toISOString() ?? null,
      })),
      ...(stock === null
        ? []
        : [
            {
              kind: 'low_stock' as const,
              count: stock.published.count,
              is_capped: stock.published.isCapped,
              since: null,
            },
          ]),
    ],
    confirm_by: orders?.confirmBy?.toISOString() ?? null,
  }
}

async function recentOf(ctx: HttpContext, now: Date) {
  const { items } = await shopOrderList({
    shopId: ctx.shop.id,
    sort: 'created_desc',
    limit: RECENT_ORDERS,
    seek: null,
    now,
  })
  return items.map((item) => shopOrderListItemJson(item, { logger: ctx.logger }))
}

const totalsJson = ({ orders, units, netSalesMinor, averageOrderMinor }: SalesTotals) => ({
  orders,
  units,
  net_sales: money(netSalesMinor, 'NPR'),
  // Null without orders: there is no average, which is not an average of zero.
  average_order: averageOrderMinor === null ? null : money(averageOrderMinor, 'NPR'),
})
