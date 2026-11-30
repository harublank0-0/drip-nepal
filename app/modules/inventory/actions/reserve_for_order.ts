import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { InvariantViolation } from '#exceptions/programming_errors'

/*
 * The stock steps of `placeOrder` (docs/05 §4.3 steps 8 and 9, §4.5, §5.3; 04a
 * §8.1 to §8.3; ADR-0008; R1-S part 4f): two step actions that run inside the
 * caller's transaction, which is checkout's.
 *
 * - `reserveStock`: for each line, in `variant_id` ascending order, the
 *   conditional update that prevents overselling,
 *
 *     UPDATE inventory_items SET reserved = reserved + :qty, version = version + 1
 *      WHERE variant_id = :v AND shop_id = :shop AND on_hand - reserved >= :qty
 *
 *   One row is the units reserved and the row locked to COMMIT (level 7 of
 *   05 §4.4); none is a variant that is short or has no stock row, and the
 *   answer names it at once, with no later line tried. The caller throws, so the
 *   transaction rolls back every reservation made for the earlier lines. The
 *   order is one pass over the whole transaction's variants, which is what keeps
 *   two checkouts with the same variants in opposite order from deadlocking
 *   (T-CHK-009). It is PostgreSQL's `uuid` order: the IDs are lower-case
 *   canonical text, whose code-unit order equals the byte order the index sorts
 *   by, so a statement that locks several rows with `ORDER BY variant_id` agrees
 *   with it.
 * - `recordOrderReservations`: once the order items exist, one
 *   `inventory_reservations` row for each (`committed`, no expiry, COD) and the
 *   `reserve` movement that goes with it (`reserved_delta = +q`, reason
 *   `checkout`, referencing the reservation), each table in one multi-row
 *   `INSERT`. They are the journal that `inventory_items.reserved` sums to
 *   (05 §5.10).
 */
export type StockLine = { shopId: string; variantId: string; quantity: number }

export type ReserveResult = { ok: true } | { ok: false; variantId: string }

const byVariantId = (a: StockLine, b: StockLine) =>
  a.variantId < b.variantId ? -1 : a.variantId > b.variantId ? 1 : 0

export async function reserveStock(
  trx: TransactionClientContract,
  lines: readonly StockLine[]
): Promise<ReserveResult> {
  for (const line of [...lines].sort(byVariantId)) {
    const result = await trx.rawQuery(
      `UPDATE inventory_items
          SET reserved = reserved + ?, version = version + 1, updated_at = now()
        WHERE variant_id = ? AND shop_id = ? AND on_hand - reserved >= ?
        RETURNING variant_id`,
      [line.quantity, line.variantId, line.shopId, line.quantity]
    )
    if (result.rows.length === 0) return { ok: false, variantId: line.variantId }
  }
  return { ok: true }
}

export type OrderReservation = {
  orderItemId: string
  shopId: string
  variantId: string
  quantity: number
}

export async function recordOrderReservations(
  trx: TransactionClientContract,
  order: {
    orderId: string
    // Null for a guest's order: the movement has no actor (04a §8.3).
    customerUserId: string | null
    requestId: string | null
    items: readonly OrderReservation[]
  }
): Promise<void> {
  const reservations = await trx
    .table('inventory_reservations')
    .insert(
      order.items.map((item) => ({
        shop_id: item.shopId,
        variant_id: item.variantId,
        order_id: order.orderId,
        order_item_id: item.orderItemId,
        quantity: item.quantity,
        status: 'committed',
        expires_at: null,
      }))
    )
    .returning(['id', 'order_item_id'])
  const reservationOf = new Map<string, string>(
    reservations.map((row) => [row.order_item_id as string, row.id as string])
  )
  await trx.table('inventory_movements').insert(
    order.items.map((item) => {
      const reservationId = reservationOf.get(item.orderItemId)
      if (!reservationId) {
        throw new InvariantViolation(`order item ${item.orderItemId} got no reservation`)
      }
      return {
        shop_id: item.shopId,
        variant_id: item.variantId,
        kind: 'reserve',
        on_hand_delta: 0,
        reserved_delta: item.quantity,
        reason_code: 'checkout',
        reference_type: 'inventory_reservation',
        reference_id: reservationId,
        actor_user_id: order.customerUserId,
        request_id: order.requestId,
      }
    })
  )
}
