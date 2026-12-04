import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { InvariantViolation } from '#exceptions/programming_errors'
import { sendJob } from '#modules/platform/jobs'

/*
 * The return-to-origin restock (docs/05 §5.8; 01 AC-FR-FUL-003-2; R1-S part 6d-ii): the
 * units the shop marked resaleable when the parcel came back go back on the shelf, in
 * the transaction that records `returned_to_origin` and cancels the shop order. Per
 * variant, in `variant_id` order (05 §4.4 level 7): `on_hand + q` and one `rto_restock`
 * movement for that quantity, referencing the shipment (`inventory_movements_reference_once_key`
 * allows one per shipment and variant). Those units are sellable at once, so each
 * product with stock back gets `catalog.refresh_listing` (05 §4.7), as a release does.
 *
 * Damaged units get no stock change and no movement: they are written off outside the
 * inventory system, with the reason on the `returned_to_origin` event (05 §5.8). A line
 * with nothing to restock is skipped. Restocking works on an archived variant too: its
 * stock row still exists (05 §5.7). The caller holds the parent order's lock and has
 * checked the quantities against the units consumed at shipment.
 */
export type RestockLine = { variantId: string; quantity: number }

export async function restockReturnedUnits(
  trx: TransactionClientContract,
  command: {
    shopId: string
    shipmentId: string
    lines: RestockLine[]
    actorUserId: string | null
    requestId: string | null
  }
): Promise<number> {
  const perVariant = new Map<string, number>()
  for (const line of command.lines) {
    if (line.quantity <= 0) continue
    perVariant.set(line.variantId, (perVariant.get(line.variantId) ?? 0) + line.quantity)
  }
  if (perVariant.size === 0) return 0
  let restocked = 0
  for (const variantId of [...perVariant.keys()].sort()) {
    const quantity = perVariant.get(variantId)!
    const updated = await trx.rawQuery(
      `UPDATE inventory_items SET on_hand = on_hand + ?, version = version + 1, updated_at = now()
        WHERE variant_id = ? AND shop_id = ?
        RETURNING variant_id`,
      [quantity, variantId, command.shopId]
    )
    if (updated.rows.length !== 1) {
      throw new InvariantViolation(`inventory_items ${variantId} has no stock row in its shop`)
    }
    await trx.table('inventory_movements').insert({
      shop_id: command.shopId,
      variant_id: variantId,
      kind: 'rto_restock',
      on_hand_delta: quantity,
      reserved_delta: 0,
      reason_code: 'returned_to_origin',
      reference_type: 'shipment',
      reference_id: command.shipmentId,
      actor_user_id: command.actorUserId,
      request_id: command.requestId,
    })
    restocked += quantity
  }
  const products: { product_id: string }[] = await trx
    .from('product_variants')
    .where('shop_id', command.shopId)
    .whereIn('id', [...perVariant.keys()])
    .distinct('product_id')
  for (const product of products) {
    await sendJob(trx, 'catalog.refresh_listing', {
      product_id: product.product_id,
      request_id: command.requestId,
      causation_id: null,
    })
  }
  return restocked
}
