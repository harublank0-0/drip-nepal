import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { InvalidStateTransition } from '#exceptions/domain_error'
import { recordAudit } from '#modules/audit/actions/record_audit'
import type { Actor } from '#modules/platform/actor'
import { idempotentTx, type IdempotencyScope } from '#modules/platform/idempotency'
import { sendJob } from '#modules/platform/jobs'
import { allowedTargets, assertTransition } from '#modules/platform/state_machine'
import { lockShipmentChain } from '#modules/orders/actions/book_courier_shipment'
import { recomputeOrderStatus } from '#modules/orders/actions/recompute_order_status'
import type { ShopOrderStatus } from '#modules/orders/domain/shop_order_status'
import { SHOP_ORDER } from '#modules/orders/domain/shop_order_machine'
import { shopOrderOutcome, type ShopOrderOutcome } from '#modules/orders/queries'

/*
 * `acceptShopOrder` (docs/06 §13.5, docs/05 §6.1; 02 J-12 step 4, AC-J12-03,
 * AC-J12-10; 01 AC-FR-ORD-003-2; R1-S part 6b-i): the vendor accepts the whole shop
 * order, `awaiting_acceptance` → `accepted`, in one request transaction behind its
 * idempotency key (⚷). Locks follow docs/05 §4.4: the parent order (3), the shop
 * order (4), and the live shipment (5), which a shop order that awaits acceptance
 * does not have yet.
 *
 * In that transaction: the shop order's compare-and-set on `status =
 * 'awaiting_acceptance'`, setting `accepted_at` and bumping `version`; the `pending`
 * shipment the courier path or the manual path then works on (05 §6.3, "(new) →
 * `pending`", no event and no audit row of its own); the `shop_order.accepted` event
 * the customer sees; the parent's status, recomputed (`placed` → `in_progress` when
 * this is the order's first accepted shop order); the audit row `shop_order.accept`;
 * and the customer's email, sent as a job in the same transaction, so it exists only
 * if the acceptance commits (docs/03 §9, ADR-0010). The acceptance timeout has no job
 * in R1-S (OD-19), so none needs cancelling.
 *
 * A second request with a new key, or a request that lost a race to a cancellation
 * or to a rejection, finds another status and answers 409
 * `INVALID_STATE_TRANSITION` (AC-J12-10); the same key replays the stored answer. The
 * caller has checked `shop.orders.process` and the `orders_process` status gate
 * (07 §4.4).
 */
export async function acceptShopOrder<T>(
  command: { shopId: string; shopOrderNumber: string },
  context: {
    actor: Actor
    idempotency: IdempotencyScope | null
    present: (outcome: ShopOrderOutcome) => T
  }
) {
  const { actor } = context
  return idempotentTx(context.idempotency, async (trx) => {
    const { order, shopOrder } = await lockShipmentChain(
      trx,
      command.shopOrderNumber,
      command.shopId
    )
    assertTransition(SHOP_ORDER, shopOrder.status, 'accepted')

    await moveToAccepted(trx, { order, shopOrder }, actor)
    await recomputeOrderStatus(trx, order, actor)
    await sendJob(trx, 'notifications.dispatch', {
      event: 'shop_order.accepted',
      shop_order_id: shopOrder.id,
      request_id: actor.requestId,
      causation_id: null,
    })
    return {
      status: 200,
      body: context.present(await shopOrderOutcome(shopOrder.id, { client: trx })),
    }
  })
}

/*
 * `awaiting_acceptance → accepted` itself, for `acceptShopOrder` and for a `rejectShopOrder`
 * that keeps some units (docs/05 §3.6, §6.1): the compare-and-set, the `pending` shipment, the
 * customer's `shop_order.accepted` event and the audit row. The caller holds the locks, has
 * asserted the transition, then recomputes the parent and sends its own email job.
 */
export async function moveToAccepted(
  trx: TransactionClientContract,
  {
    order,
    shopOrder,
  }: {
    order: { id: string }
    shopOrder: { id: string; shop_id: string; status: ShopOrderStatus }
  },
  actor: Actor
): Promise<void> {
  const moved = await trx
    .from('shop_orders')
    .where({ id: shopOrder.id, shop_id: shopOrder.shop_id, status: 'awaiting_acceptance' })
    .update({
      status: 'accepted',
      accepted_at: trx.raw('now()'),
      version: trx.raw('version + 1'),
      updated_at: trx.raw('now()'),
    })
    .returning('id')
  if (moved.length !== 1) {
    throw new InvalidStateTransition(shopOrder.status, allowedTargets(SHOP_ORDER, shopOrder.status))
  }
  await trx.table('shipments').insert({ shop_order_id: shopOrder.id, shop_id: shopOrder.shop_id })
  await trx.table('order_events').insert({
    order_id: order.id,
    shop_order_id: shopOrder.id,
    type: 'shop_order.accepted',
    visibility: 'customer',
    data: JSON.stringify({ from: 'awaiting_acceptance', to: 'accepted' }),
    actor_type: actor.type,
    actor_user_id: actor.userId,
  })
  await recordAudit(trx, {
    actorType: actor.type,
    actorUserId: actor.userId,
    actorRole: actor.role,
    requestId: actor.requestId,
    ipHash: actor.ipHash ?? null,
    action: 'shop_order.accept',
    subjectType: 'shop_order',
    subjectId: shopOrder.id,
    shopId: shopOrder.shop_id,
    changes: { status: { from: 'awaiting_acceptance', to: 'accepted' } },
  })
}
