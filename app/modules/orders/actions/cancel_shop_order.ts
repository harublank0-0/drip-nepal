import { DomainError, InvalidStateTransition } from '#exceptions/domain_error'
import { recordAudit } from '#modules/audit/actions/record_audit'
import { releaseForOrderItems } from '#modules/inventory/actions/release_for_order_items'
import { cancelCodPayment } from '#modules/payments/actions/cancel_cod_payment'
import type { Actor } from '#modules/platform/actor'
import { idempotentTx, type IdempotencyScope } from '#modules/platform/idempotency'
import { sendJob } from '#modules/platform/jobs'
import { allowedTargets, assertTransition } from '#modules/platform/state_machine'
import { conflict, lockShipmentChain } from '#modules/orders/actions/book_courier_shipment'
import { cancelFailedBooking } from '#modules/orders/actions/courier_bookings'
import { recomputeOrderStatus } from '#modules/orders/actions/recompute_order_status'
import { customerCancelAnswer, type CancelAnswer } from '#modules/orders/domain/customer_cancel'
import { SHOP_ORDER } from '#modules/orders/domain/shop_order_machine'
import type { CustomerCancelReason } from '#shared/constants/orders'

/*
 * `cancelMyShopOrder` and `cancelTrackedShopOrder` (docs/06 §13.4; 05 §6.1; 01
 * FR-ORD-002; T-ORD-113, T-ORD-114): the customer cancels one package before it
 * is dispatched, in one request transaction behind its idempotency key (⚷), with
 * the locks of 05 §4.4 as a rejection takes them: the parent order, the shop
 * order, its live shipment, the COD payment, then stock and reservations.
 *
 * The order must be the caller's: a signed-in customer's own, or a guest's
 * (`customerUserId: null`, the controller having checked the browser and the
 * mobile number); anything else is 404 (T-SEC-002), decided before any row is
 * locked. The answer is the package's number and status alone, so no address is
 * kept with the idempotency key (06 note 92(b)). Which packages can be
 * cancelled is `customerCancelAnswer`; the shop order's compare-and-set carries
 * `WHERE status = :from`, so of a cancellation and an acceptance exactly one
 * succeeds (AC-FR-ORD-002-3).
 *
 * In that transaction: the shop order `cancelled` (`customer_cancelled`); every
 * remaining unit `cancelled_quantity`; the COD payment cancelled; the
 * reservations released; a booking the courier refused ended; the
 * `shop_order.cancelled` event with the customer's reason; the parent's status;
 * the audit row; and the emails to the customer and the shop, as jobs.
 */

const REFUSAL: Record<Exclude<CancelAnswer, 'now'>, string> = {
  booking_in_progress: 'The courier booking is being sent. Try again in a few minutes.',
  booked: 'The courier has been booked for this parcel. Contact us to cancel it.',
  dispatched: 'This parcel has been sent, so it can no longer be cancelled.',
  closed: 'This order can no longer be cancelled.',
}

export type CancelShopOrder = {
  orderNumber: string
  shopOrderNumber: string
  // The signed-in customer whose order it is; null for a guest's order.
  customerUserId: string | null
  reason: CustomerCancelReason
}

export async function cancelShopOrderByCustomer(
  command: CancelShopOrder,
  context: {
    requestId: string | null
    ipHash?: Buffer | null
    idempotency: IdempotencyScope | null
  }
) {
  const actor: Actor = {
    type: 'customer',
    userId: command.customerUserId,
    role: null,
    requestId: context.requestId,
    ipHash: context.ipHash ?? null,
  }
  return idempotentTx(context.idempotency, async (trx) => {
    // Read without a lock first, so nothing of another's order is ever locked. Neither the
    // order's customer nor the number of its packages changes.
    const own = await trx
      .from('orders')
      .where('number', command.orderNumber)
      .select('customer_user_id')
      .first()
    if (
      !own ||
      own.customer_user_id !== command.customerUserId ||
      !command.shopOrderNumber.startsWith(`${command.orderNumber}-`)
    ) {
      throw new DomainError('NOT_FOUND')
    }
    const { order, shopOrder, shipment } = await lockShipmentChain(trx, command.shopOrderNumber)
    const from: string = shopOrder.status
    const answer = customerCancelAnswer(shopOrder.status, shipment?.status ?? null)
    if (answer !== 'now') throw conflict(from, REFUSAL[answer])
    assertTransition(SHOP_ORDER, shopOrder.status, 'cancelled')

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
      throw new InvalidStateTransition(from, allowedTargets(SHOP_ORDER, shopOrder.status))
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
      orderItemIds: lines.map((line) => line.id),
      reason: 'customer_cancelled',
      actorUserId: command.customerUserId,
      requestId: context.requestId,
    })
    // A booking the courier refused ends with the order (05 §6.3); no courier was asked.
    if (shipment?.status === 'booking_failed') {
      await cancelFailedBooking(trx, shipment, { ...actor, type: 'system', userId: null })
    }
    await trx.table('order_events').insert({
      order_id: order.id,
      shop_order_id: shopOrder.id,
      type: 'shop_order.cancelled',
      visibility: 'customer',
      data: JSON.stringify({
        from,
        to: 'cancelled',
        cancel_reason: 'customer_cancelled',
        customer_reason: command.reason,
      }),
      actor_type: 'customer',
      actor_user_id: command.customerUserId,
    })
    await recomputeOrderStatus(trx, order, actor)
    await recordAudit(trx, {
      actorType: 'customer',
      actorUserId: command.customerUserId,
      actorRole: null,
      requestId: context.requestId,
      ipHash: context.ipHash ?? null,
      action: 'shop_order.cancel',
      subjectType: 'shop_order',
      subjectId: shopOrder.id,
      shopId: shopOrder.shop_id,
      changes: {
        status: { from, to: 'cancelled' },
        cancel_reason: 'customer_cancelled',
        customer_reason: command.reason,
      },
    })
    // The customer's confirmation, and the shop's notice not to send it.
    for (const event of ['shop_order.cancelled', 'shop_order.customer_cancelled'] as const) {
      await sendJob(trx, 'notifications.dispatch', {
        event,
        shop_order_id: shopOrder.id,
        request_id: context.requestId,
        causation_id: null,
      })
    }
    return {
      status: 200,
      body: { data: { number: command.shopOrderNumber, status: 'cancelled' as const } },
    }
  })
}
