import type db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { recordAudit } from '#modules/audit/actions/record_audit'
import type { Actor } from '#modules/platform/actor'
import { assertTransition } from '#modules/platform/state_machine'
import { jobTx } from '#modules/platform/tx'
import { lockShipmentChain } from '#modules/orders/actions/book_courier_shipment'
import { recomputeOrderStatus } from '#modules/orders/actions/recompute_order_status'
import { SHOP_ORDER } from '#modules/orders/domain/shop_order_machine'

/*
 * The shop order's completion, `accepted` → `completed` (docs/05 §6.1; 01 FR-ORD-006;
 * 02 J-13 step 5, AC-J13-07, AC-J13-09; R1-S part 6e-i), which only the hourly
 * `orders.auto_complete` job performs. A shop order completes when all of these hold:
 *
 * - its shipment is `delivered` and `now() ≥ shipments.return_window_ends_at`, the end
 *   the `delivered` transaction stored, so a later change of `return_window_days` never
 *   moves it (04a §11.5);
 * - no return request is `requested`, `approved`, `in_transit` or `received`;
 * - no refund is `requested`, `approved`, `processing`, `failed` or `needs_review`;
 * - its COD payment is `collected`. A COD payment still `awaiting_collection`, or
 *   `not_collected` (which a support case follows up, AC-J13-07), keeps it `accepted`.
 *   A gateway payment `captured` also settles a shop order in 05 §6.1; that case comes
 *   with the gateway (R1.1), so until then a shop order without a collected COD payment
 *   never completes here.
 *
 * `completableShopOrders` is that predicate. The job lists its candidates with it, and
 * `completeShopOrder` checks it again for one shop order under the locks of 05 §4.4 (the
 * parent order, the shop order, its live shipment), which every writer of these rows
 * takes first, so the check and the change see the same rows.
 */
const OPEN_RETURN = ['requested', 'approved', 'in_transit', 'received']
const OPEN_REFUND = ['requested', 'approved', 'processing', 'failed', 'needs_review']

export type CompletableShopOrder = { id: string; shop_id: string; number: string }

export function completableShopOrders(
  client: TransactionClientContract | typeof db,
  options: { after?: string | null; limit?: number; id?: string } = {}
) {
  const query = client
    .from('shop_orders as so')
    .where('so.status', 'accepted')
    .whereExists((q) =>
      q
        .from('shipments as s')
        .whereRaw('s.shop_order_id = so.id')
        .where('s.status', 'delivered')
        .whereRaw('s.return_window_ends_at <= now()')
    )
    .whereExists((q) =>
      q
        .from('payments as p')
        .whereRaw('p.shop_order_id = so.id')
        .where('p.method', 'cod')
        .where('p.status', 'collected')
    )
    .whereNotExists((q) =>
      q
        .from('return_requests as r')
        .whereRaw('r.shop_order_id = so.id')
        .whereIn('r.status', OPEN_RETURN)
    )
    .whereNotExists((q) =>
      q.from('refunds as f').whereRaw('f.shop_order_id = so.id').whereIn('f.status', OPEN_REFUND)
    )
    .orderBy('so.id')
    .select('so.id', 'so.shop_id', 'so.number')
  if (options.id) query.where('so.id', options.id)
  if (options.after) query.where('so.id', '>', options.after)
  if (options.limit) query.limit(options.limit)
  return query as unknown as Promise<CompletableShopOrder[]>
}

const SYSTEM = (requestId: string | null): Actor => ({
  type: 'system',
  userId: null,
  role: null,
  requestId,
})

/*
 * Completes one shop order in its own job transaction (Job-TX per shop order, 05 §6.1).
 * After the locks, the predicate is read again: a shop order that a collection
 * correction, a return request or a refund changed since the job listed it is left
 * `accepted` (`ignored`), as is one another run completed first (the compare-and-set
 * then changes no row: a CAS no-op). Otherwise, in that transaction: the compare-and-set
 * on `status = 'accepted'` with `completed_at` and the version; the `shop_order.completed`
 * event the customer sees (`{from, to}`, actor `system`); the parent's status,
 * recomputed (`completed` once every shop order has ended); and the audit row
 * `shop_order.complete`. No ledger change (the delivery posted it, 05 §7.3; nothing
 * is posted in R1-S), and no email or job.
 */
export async function completeShopOrder(
  shopOrder: CompletableShopOrder,
  requestId: string | null
): Promise<'completed' | 'ignored'> {
  const actor = SYSTEM(requestId)
  return jobTx(async (trx) => {
    const { order } = await lockShipmentChain(trx, shopOrder.number, shopOrder.shop_id)
    const still = await completableShopOrders(trx, { id: shopOrder.id })
    if (still.length !== 1) return 'ignored'
    assertTransition(SHOP_ORDER, 'accepted', 'completed')

    const moved = await trx
      .from('shop_orders')
      .where({ id: shopOrder.id, status: 'accepted' })
      .update({
        status: 'completed',
        completed_at: trx.raw('now()'),
        version: trx.raw('version + 1'),
        updated_at: trx.raw('now()'),
      })
      .returning('id')
    if (moved.length !== 1) return 'ignored'

    await trx.table('order_events').insert({
      order_id: order.id,
      shop_order_id: shopOrder.id,
      type: 'shop_order.completed',
      visibility: 'customer',
      data: JSON.stringify({ from: 'accepted', to: 'completed' }),
      actor_type: actor.type,
      actor_user_id: null,
    })
    await recomputeOrderStatus(trx, order, actor)
    await recordAudit(trx, {
      actorType: 'system',
      requestId,
      action: 'shop_order.complete',
      subjectType: 'shop_order',
      subjectId: shopOrder.id,
      shopId: shopOrder.shop_id,
      changes: { status: { from: 'accepted', to: 'completed' } },
    })
    return 'completed'
  })
}
