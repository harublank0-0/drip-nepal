import db from '@adonisjs/lucid/services/db'
import type { QueryClientContract, TransactionClientContract } from '@adonisjs/lucid/types/database'
import { toMinor, type Minor } from '#modules/platform/money'
import type { SalesChannel } from './shop_sales.js'

/*
 * The cash on delivery of a shop (01 AC-FR-SHOP-017-8; docs/12 §9, workspace part V2b): what its
 * parcels still have to bring in, and what was collected in a period, by how the parcel went. Cash is not
 * sales: it follows the payment's own time, holds the delivery fee, and says nothing of what a
 * courier has passed on or owes, which nothing records before the ledger.
 *
 * - **To collect**, now: the COD payments awaiting collection of accepted orders. An order still
 *   to confirm may never be sent, so its cash is not expected yet; a parcel that failed or comes
 *   back still counts until its order ends. No channel applies: it is all the cash to come.
 * - **Collected** in the period, by `captured_at`, the time the collection was recorded: by the
 *   courier for a parcel on a courier account, otherwise on the shop's own deliveries. With `channel`, only
 *   of the orders bought through it, as `shopSales` counts them.
 */
export type ShopCash = {
  toCollect: { orders: number; amountMinor: Minor }
  collected: { byCourierMinor: Minor; byShopMinor: Minor }
}

const TO_COLLECT_SQL = `SELECT count(*)::int AS orders, COALESCE(sum(p.amount_minor), 0)::bigint AS amount
  FROM shop_orders AS so
  JOIN payments AS p ON p.shop_order_id = so.id AND p.method = 'cod' AND p.status = 'awaiting_collection'
  WHERE so.shop_id = ? AND so.acceptance_due_at IS NOT NULL AND so.status = 'accepted'`

// `payments_captured_cod_idx` (04a §12.1) starts it from the payments of the period.
const COLLECTED_SQL = `SELECT
    COALESCE(sum(p.captured_minor) FILTER (WHERE by_courier), 0)::bigint AS by_courier,
    COALESCE(sum(p.captured_minor) FILTER (WHERE NOT by_courier), 0)::bigint AS by_shop
  FROM shop_orders AS so
  JOIN payments AS p ON p.shop_order_id = so.id AND p.method = 'cod' AND p.status = 'collected'
  CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM shipments AS s WHERE s.shop_order_id = so.id
    AND s.status <> 'cancelled' AND s.logistics_account_id IS NOT NULL) AS by_courier) AS held
  WHERE so.shop_id = ? AND p.captured_at >= ? AND p.captured_at < ?
    AND (?::text = '' OR EXISTS (SELECT 1 FROM orders AS o
      WHERE o.id = so.order_id AND COALESCE(o.purchase_channel, 'unknown') = ?))`

export async function shopCash(
  filters: { shopId: string; from: Date; before: Date; channel?: SalesChannel },
  options: { client?: QueryClientContract | TransactionClientContract } = {}
): Promise<ShopCash> {
  const client = options.client ?? db.connection()
  const waiting: { rows: { orders: number; amount: unknown }[] } = await client.rawQuery(
    TO_COLLECT_SQL,
    [filters.shopId]
  )
  // Empty for every channel; `unknown` is an order from before the channel was recorded.
  const channel = filters.channel ?? ''
  const collected: { rows: { by_courier: unknown; by_shop: unknown }[] } = await client.rawQuery(
    COLLECTED_SQL,
    [filters.shopId, filters.from, filters.before, channel, channel]
  )
  const [toCollect] = waiting.rows
  const [held] = collected.rows
  return {
    toCollect: { orders: toCollect.orders, amountMinor: toMinor(toCollect.amount) },
    collected: { byCourierMinor: toMinor(held.by_courier), byShopMinor: toMinor(held.by_shop) },
  }
}
