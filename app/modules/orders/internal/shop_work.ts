import db from '@adonisjs/lucid/services/db'
import type { QueryClientContract, TransactionClientContract } from '@adonisjs/lucid/types/database'
import {
  PARCEL_STEPS,
  shipmentStatusesAt,
  type ParcelStep,
} from '#modules/orders/domain/parcel_step'
import { cappedCount, type CappedCount } from '#modules/platform/list_page'

/*
 * The work that waits for a shop (01 FR-SHOP-017; docs/12 §9, workspace part V2): how many orders
 * need each thing done, and since when the oldest of them does. Each count opens the orders list
 * filtered to it, so both use the conditions below and can never disagree (T-ORD-118). All of them
 * are fixed text on the shop order `so`; none takes a binding.
 */

/*
 * The orders whose parcel is at a step (06 §6.3 `parcel`). Only an accepted order has a parcel to
 * see to, which also keeps the read to the shop's open orders.
 */
export const PARCEL_SQL = Object.fromEntries(
  PARCEL_STEPS.map((step) => {
    const statuses = shipmentStatusesAt(step).map((status) => `'${status}'`)
    return [
      step,
      `(so.status = 'accepted' AND EXISTS (SELECT 1 FROM shipments AS ps
        WHERE ps.shop_order_id = so.id AND ps.status IN (${statuses.join(', ')})))`,
    ]
  })
) as Record<ParcelStep, string>

/*
 * The orders whose cash is not settled in the records (06 §6.3 `cod_missing`): `missingCodStep` of
 * domain/cod_outcome.ts as a condition, for the list cannot call it row by row. T-ORD-118 holds the
 * two to the same answer.
 */
export const COD_MISSING_SQL = `(so.status = 'accepted' AND EXISTS (SELECT 1 FROM shipments AS cs
  JOIN payments AS cp ON cp.shop_order_id = cs.shop_order_id AND cp.method = 'cod'
  WHERE cs.shop_order_id = so.id
    AND ((cs.status = 'delivered' AND cp.status = 'awaiting_collection')
      OR (cs.status IN ('shipped', 'out_for_delivery') AND cs.logistics_account_id IS NULL
        AND cp.status = 'collected'))))`

/*
 * The kinds of work, the most pressing first: an order nobody accepts in time is lost, a parcel in
 * trouble costs a delivery, and one at the shop only waits. A parcel on its way is not work.
 */
export const SHOP_WORK_KINDS = [
  'to_confirm',
  'delivery_failed',
  'booking_problem',
  'ready_for_pickup',
  'to_pack',
  'cod_missing',
  'returning',
] as const
export type ShopWorkKind = (typeof SHOP_WORK_KINDS)[number]

const WORK_SQL: Record<ShopWorkKind, string> = {
  to_confirm: `(so.status = 'awaiting_acceptance')`,
  delivery_failed: PARCEL_SQL.delivery_failed,
  booking_problem: PARCEL_SQL.booking_problem,
  ready_for_pickup: PARCEL_SQL.ready_for_pickup,
  to_pack: PARCEL_SQL.to_pack,
  cod_missing: COD_MISSING_SQL,
  returning: PARCEL_SQL.returning,
}

/*
 * Since when an order waits as it is: a new one since it was placed, another since its parcel last
 * came to the status it has, or since its cash was collected when that came later (the parcel then
 * waits to be marked delivered). A parcel without an event waits since the order was accepted, the
 * new one after a cancelled booking too: the customer has waited since then.
 */
const SINCE_SQL = `CASE WHEN so.status = 'awaiting_acceptance' THEN so.created_at
  ELSE coalesce(greatest(
    (SELECT max(we.occurred_at) FROM shipments AS wp
      JOIN shipment_events AS we ON we.shipment_id = wp.id AND we.status = wp.status
      WHERE wp.shop_order_id = so.id AND wp.status <> 'cancelled'),
    (SELECT wc.captured_at FROM payments AS wc
      WHERE wc.shop_order_id = so.id AND wc.method = 'cod')), so.accepted_at) END`

const SHOP_WORK_SQL = `SELECT ${SHOP_WORK_KINDS.map(
  (kind) => `count(*) FILTER (WHERE w.${kind})::int AS ${kind},
    min(w.since) FILTER (WHERE w.${kind}) AS ${kind}_since`
).join(', ')},
    min(w.acceptance_due_at) FILTER (WHERE w.to_confirm) AS confirm_by
  FROM (SELECT so.acceptance_due_at, ${SINCE_SQL} AS since,
      ${SHOP_WORK_KINDS.map((kind) => `${WORK_SQL[kind]} AS ${kind}`).join(', ')}
    FROM shop_orders AS so
    WHERE so.shop_id = ? AND so.acceptance_due_at IS NOT NULL
      AND so.status IN ('awaiting_acceptance', 'accepted')) AS w`

export type ShopWork = {
  items: { kind: ShopWorkKind; count: CappedCount; since: Date | null }[]
  // The soonest deadline among the orders to confirm; it may have passed.
  confirmBy: Date | null
}

type Reader = QueryClientContract | TransactionClientContract

// Every kind, in the order above, also those with nothing waiting.
export async function shopWork(
  shopId: string,
  options: { client?: Reader } = {}
): Promise<ShopWork> {
  const client = options.client ?? db.connection()
  const result: { rows: Record<string, unknown>[] } = await client.rawQuery(SHOP_WORK_SQL, [shopId])
  const [row] = result.rows
  return {
    items: SHOP_WORK_KINDS.map((kind) => ({
      kind,
      count: cappedCount(row[kind] as number),
      since: row[`${kind}_since`] as Date | null,
    })),
    confirmBy: row.confirm_by as Date | null,
  }
}
