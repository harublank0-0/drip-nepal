import { DomainError } from '#exceptions/domain_error'
import { InvariantViolation } from '#exceptions/programming_errors'
import { recordAudit } from '#modules/audit/actions/record_audit'
import type { Actor } from '#modules/platform/actor'
import { withTx } from '#modules/platform/tx'
import { shopGateAllows } from '#modules/shops/permissions'
import type { SellerContext } from '#modules/shops/queries'

/*
 * `setLowStockThreshold` (proposed, docs/06 §13.8; 01 AC-FR-INV-004-1): how few units left of a size
 * the shop calls running low. It marks and lists sizes for the shop alone: no stock changes, and the
 * customer's "Only N left" keeps its own number. The controller has checked `shop.inventory.adjust`,
 * the status gate and the member.
 *
 * In one transaction the shop row is locked `FOR NO KEY UPDATE` (level 0 of docs/05 §4.4), the gate
 * is asked again of the locked row, and the number is written with one `shop.low_stock_update` audit
 * row (proposed, docs/04a §15.3). It takes no `If-Match`: the request holds the whole of what it sets,
 * so the last one stands, and `shops.version` stays, since the profile's form does not show the number
 * and must not be refused for it. The number already in force writes nothing.
 */
export async function setLowStockThreshold(
  command: { shop: SellerContext; units: number },
  context: { actor: Actor }
): Promise<{ units: number }> {
  const { shop, units } = command
  const { actor } = context
  if (!actor.userId) throw new InvariantViolation('setLowStockThreshold needs the acting user')

  return withTx(async (trx) => {
    const locked = await trx.rawQuery<{
      rows: { status: string; suspension_mode: string | null; low_stock_threshold: number }[]
    }>(
      `SELECT status, suspension_mode, low_stock_threshold
         FROM shops WHERE id = ? FOR NO KEY UPDATE`,
      [shop.id]
    )
    const row = locked.rows[0]
    // `seller_context` has just found the shop, and shops are never deleted while members remain.
    if (!row) throw new DomainError('NOT_FOUND')
    if (
      !shopGateAllows(
        { ...shop, status: row.status, suspensionMode: row.suspension_mode },
        'products_edit'
      )
    ) {
      throw new DomainError('SHOP_NOT_ACTIVE', {
        extensions: { shop_status: row.status, suspension_mode: row.suspension_mode },
      })
    }
    const before = row.low_stock_threshold
    if (before === units) return { units }

    await trx
      .from('shops')
      .where('id', shop.id)
      .update({ low_stock_threshold: units, updated_at: trx.knexRawQuery('now()') })
    await recordAudit(trx, {
      actorType: actor.type,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'shop.low_stock_update',
      subjectType: 'shop',
      subjectId: shop.id,
      shopId: shop.id,
      requestId: actor.requestId,
      ipHash: actor.ipHash ?? null,
      changes: { low_stock_threshold: { from: before, to: units } },
    })
    return { units }
  })
}
