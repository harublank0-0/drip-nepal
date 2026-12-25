import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { InvalidStateTransition } from '#exceptions/domain_error'
import { recordAudit } from '#modules/audit/actions/record_audit'
import { releaseForOrderItems } from '#modules/inventory/actions/release_for_order_items'
import { cancelCodPayment } from '#modules/payments/actions/cancel_cod_payment'
import type { Actor } from '#modules/platform/actor'
import { sendJob } from '#modules/platform/jobs'
import { allowedTargets, assertTransition } from '#modules/platform/state_machine'
import { recomputeOrderStatus } from '#modules/orders/actions/recompute_order_status'
import { SHOP_ORDER } from '#modules/orders/domain/shop_order_machine'
import type { ShopOrderStatus } from '#modules/orders/domain/shop_order_status'
import type { OrderStatus } from '#modules/orders/domain/order_status'
import type { CustomerCancelReason } from '#shared/constants/orders'

/*
 * What ending a package for its customer does, for the two callers that hold
 * the locks of docs/05 §4.4 (the parent order, the shop order, its live
 * shipment): the customer's own cancellation (`cancel_shop_order.ts`), and the
 * staff's record that the courier cancelled a parcel the customer asked about
 * (`resolveCourierBooking`; 05 §6.3). Neither touches the shipment here.
 */

type LockedOrder = { id: string; status: OrderStatus }
type LockedShopOrder = { id: string; shop_id: string; status: ShopOrderStatus }

/*
 * In the caller's transaction: the shop order `cancelled`
 * (`customer_cancelled`), with `WHERE status = :from`; every remaining unit
 * `cancelled_quantity`; the COD payment cancelled; the reservations released;
 * the `shop_order.cancelled` event with the customer's reason; the parent's
 * status; the audit row; and the emails to the customer and the shop, as jobs.
 */
export async function endShopOrderForCustomer(
  trx: TransactionClientContract,
  command: {
    order: LockedOrder
    shopOrder: LockedShopOrder
    actor: Actor
    reason: CustomerCancelReason
  }
) {
  const { order, shopOrder, actor, reason } = command
  const from = shopOrder.status
  assertTransition(SHOP_ORDER, from, 'cancelled')
  const moved = await trx
    .from('shop_orders')
    .where({ id: shopOrder.id, status: from })
    .update({
      status: 'cancelled',
      cancel_reason: 'customer_cancelled',
      cancelled_at: trx.raw('now()'),
      version: trx.raw('version + 1'),
      updated_at: trx.raw('now()'),
    })
    .returning('id')
  if (moved.length !== 1) {
    throw new InvalidStateTransition(from, allowedTargets(SHOP_ORDER, from))
  }
  const lines: { id: string }[] = await trx
    .from('order_items')
    .where('shop_order_id', shopOrder.id)
    .orderBy('id', 'asc')
    .select('id')
  await trx
    .from('order_items')
    .where('shop_order_id', shopOrder.id)
    .update({
      cancelled_quantity: trx.raw('quantity - rejected_quantity - returned_quantity'),
      updated_at: trx.raw('now()'),
    })
  await cancelCodPayment(trx, shopOrder.id)
  await releaseForOrderItems(trx, {
    shopId: shopOrder.shop_id,
    lines: lines.map((line) => ({ orderItemId: line.id })),
    reason: 'customer_cancelled',
    actorUserId: actor.userId,
    requestId: actor.requestId,
  })
  await trx.table('order_events').insert({
    order_id: order.id,
    shop_order_id: shopOrder.id,
    type: 'shop_order.cancelled',
    visibility: 'customer',
    data: JSON.stringify({
      from,
      to: 'cancelled',
      cancel_reason: 'customer_cancelled',
      customer_reason: reason,
    }),
    actor_type: actor.type,
    actor_user_id: actor.userId,
  })
  await recomputeOrderStatus(trx, order, actor)
  await recordAudit(trx, {
    actorType: actor.type,
    actorUserId: actor.userId,
    actorRole: actor.role,
    requestId: actor.requestId,
    ipHash: actor.ipHash ?? null,
    action: 'shop_order.cancel',
    subjectType: 'shop_order',
    subjectId: shopOrder.id,
    shopId: shopOrder.shop_id,
    changes: {
      status: { from, to: 'cancelled' },
      cancel_reason: 'customer_cancelled',
      customer_reason: reason,
    },
  })
  // The customer's confirmation, and the shop's notice not to send it.
  for (const event of ['shop_order.cancelled', 'shop_order.customer_cancelled'] as const) {
    await sendJob(trx, 'notifications.dispatch', {
      event,
      shop_order_id: shopOrder.id,
      request_id: actor.requestId,
      causation_id: null,
    })
  }
}

// The courier could not cancel a parcel the customer asked about, or had it already.
export async function tellCancellationDeclined(
  trx: TransactionClientContract,
  command: { orderId: string; shopOrderId: string; actor: Actor }
) {
  const { actor } = command
  const [event] = await trx
    .table('order_events')
    .insert({
      order_id: command.orderId,
      shop_order_id: command.shopOrderId,
      type: 'shop_order.cancellation_declined',
      visibility: 'customer',
      data: JSON.stringify({}),
      actor_type: actor.type,
      actor_user_id: actor.userId,
    })
    .returning('id')
  await sendJob(trx, 'notifications.dispatch', {
    event: 'shop_order.cancellation_declined',
    order_event_id: String(event.id),
    shop_order_id: command.shopOrderId,
    request_id: actor.requestId,
    causation_id: null,
  })
}
