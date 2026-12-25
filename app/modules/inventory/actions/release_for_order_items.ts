import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { InvariantViolation } from '#exceptions/programming_errors'
import { sendJob } from '#modules/platform/jobs'

/*
 * `releaseForOrderItems` (docs/05 §5.5; 04a §8.1 to §8.3; R1-S part 6b-i): gives
 * back units an order's lines still hold, for a transition that ends them before
 * shipment: the shop's rejection (`rejectShopOrder`, whole or of some items, `reason`
 * `rejected_by_shop`) and the customer's cancellation. The other reasons of 05 §5.2 (an
 * admin cancellation, the acceptance timeout, the payment expiry) come with the actions
 * that use them.
 *
 * Each line gives back `quantity` units of its open reservation, or all of them when it
 * names no quantity. A reservation row never changes its `quantity` (05 §5.5 "Partial
 * release"): it becomes `released`, and only when units are kept a new reservation holds
 * them, with the same status and expiry. That row writes no `reserve` movement, since its
 * units never left `reserved`.
 *
 * It runs inside the caller's transaction, after the caller has locked the parent
 * `orders` row: every reservation change of an order happens under that lock, so the
 * open reservations are read without a row lock (05 §5.5). Then, as 05 §4.4 orders
 * them, the `inventory_items` rows are updated in ascending `variant_id` order (level
 * 7), once per variant with the sum of its units, and each reservation moves by a
 * compare-and-set in `id` order (level 8). Each released reservation writes one
 * `release` movement (`reserved_delta` the units given back, `on_hand` unchanged) that
 * references it, which the exactly-once index of 04a §8.3 backs.
 *
 * The released units are available again, so `in_stock` and the size and colour
 * filters of the product's listing may change: one `catalog.refresh_listing` job is
 * sent for each product that got stock back, in the same transaction and without a
 * `singletonKey`, as every other reservation change does (05 §4.7, which sends it
 * "on any reservation change on a product").
 *
 * A projection that has fewer reserved units than the reservations hold, a reservation
 * that another writer moved, or a named quantity that the line's reservation does not hold,
 * means the stock and its journal disagree (drift, 05 §5.10): it throws, so the caller's
 * transaction rolls back.
 */
export type ReleaseReason = 'rejected_by_shop' | 'customer_cancelled'

type OpenReservation = {
  id: string
  variant_id: string
  order_id: string
  order_item_id: string
  quantity: number
  status: 'held' | 'committed'
  expires_at: Date | null
}

export async function releaseForOrderItems(
  trx: TransactionClientContract,
  command: {
    shopId: string
    // Without `quantity`, every unit the line still holds.
    lines: readonly { orderItemId: string; quantity?: number }[]
    reason: ReleaseReason
    // The person who caused it; null for a job.
    actorUserId: string | null
    requestId: string | null
  }
): Promise<number> {
  if (command.lines.length === 0) return 0
  const rows: OpenReservation[] = await trx
    .from('inventory_reservations')
    .where('shop_id', command.shopId)
    .whereIn(
      'order_item_id',
      command.lines.map((line) => line.orderItemId)
    )
    .whereIn('status', ['held', 'committed'])
    .orderBy('id', 'asc')
    .select('id', 'variant_id', 'order_id', 'order_item_id', 'quantity', 'status', 'expires_at')
  // One open reservation per line (`inventory_reservations_open_item_key`).
  const heldBy = new Map(rows.map((row) => [row.order_item_id, Number(row.quantity)]))
  const asked = new Map<string, number>()
  for (const { orderItemId, quantity } of command.lines) {
    if (quantity === undefined) continue
    if (!(quantity > 0 && quantity <= (heldBy.get(orderItemId) ?? 0))) {
      throw new InvariantViolation(`order_items ${orderItemId} does not hold ${quantity} units`)
    }
    asked.set(orderItemId, quantity)
  }
  const open = rows.map((row) => ({
    ...row,
    held: Number(row.quantity),
    freed: asked.get(row.order_item_id) ?? Number(row.quantity),
  }))

  const perVariant = new Map<string, number>()
  for (const row of open) {
    perVariant.set(row.variant_id, (perVariant.get(row.variant_id) ?? 0) + row.freed)
  }
  for (const variantId of [...perVariant.keys()].sort()) {
    const quantity = perVariant.get(variantId)!
    const updated = await trx.rawQuery(
      `UPDATE inventory_items
          SET reserved = reserved - ?, version = version + 1, updated_at = now()
        WHERE variant_id = ? AND shop_id = ? AND reserved >= ?
        RETURNING variant_id`,
      [quantity, variantId, command.shopId, quantity]
    )
    if (updated.rows.length !== 1) {
      throw new InvariantViolation(`inventory_items ${variantId} holds fewer reserved units`)
    }
  }
  for (const row of open) {
    const moved = await trx
      .from('inventory_reservations')
      .where('id', row.id)
      .whereIn('status', ['held', 'committed'])
      .update({ status: 'released', resolved_at: trx.raw('now()'), updated_at: trx.raw('now()') })
      .returning('id')
    if (moved.length !== 1) {
      throw new InvariantViolation(`inventory_reservations ${row.id} changed under the order lock`)
    }
  }
  // After the release: a line has one open reservation at a time.
  const remainders = open.filter((row) => row.freed < row.held)
  if (remainders.length > 0) {
    await trx.table('inventory_reservations').insert(
      remainders.map((row) => ({
        shop_id: command.shopId,
        variant_id: row.variant_id,
        order_id: row.order_id,
        order_item_id: row.order_item_id,
        quantity: row.held - row.freed,
        status: row.status,
        expires_at: row.expires_at,
      }))
    )
  }
  if (open.length > 0) {
    await trx.table('inventory_movements').insert(
      open.map((row) => ({
        shop_id: command.shopId,
        variant_id: row.variant_id,
        kind: 'release',
        on_hand_delta: 0,
        reserved_delta: -row.freed,
        reason_code: command.reason,
        reference_type: 'inventory_reservation',
        reference_id: row.id,
        actor_user_id: command.actorUserId,
        request_id: command.requestId,
      }))
    )
    const variants: { product_id: string }[] = await trx
      .from('product_variants')
      .where('shop_id', command.shopId)
      .whereIn('id', [...perVariant.keys()])
      .distinct('product_id')
    for (const variant of variants) {
      await sendJob(trx, 'catalog.refresh_listing', {
        product_id: variant.product_id,
        request_id: command.requestId,
        causation_id: null,
      })
    }
  }
  return open.length
}
