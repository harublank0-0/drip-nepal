import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DomainError } from '#exceptions/domain_error'
import { recordAudit } from '#modules/audit/actions/record_audit'
import { courierCapabilitiesOf } from '#modules/logistics/actions/courier_calls'
import type { Actor } from '#modules/platform/actor'
import { raiseAlert } from '#modules/platform/alerts'
import { idempotentTx, type IdempotencyScope } from '#modules/platform/idempotency'
import { sendJob } from '#modules/platform/jobs'
import { conflict, lockShipmentChain } from '#modules/orders/actions/book_courier_shipment'
import { cancelFailedBooking } from '#modules/orders/actions/courier_bookings'
import { endShopOrderForCustomer } from '#modules/orders/actions/end_for_customer'
import { customerCancelAnswer, type CancelAnswer } from '#modules/orders/domain/customer_cancel'
import type { CustomerCancelReason } from '#shared/constants/orders'

/*
 * `cancelMyShopOrder` and `cancelTrackedShopOrder` (docs/06 §13.4; 05 §6.1; 01
 * FR-ORD-002; T-ORD-113, T-ORD-114): the customer cancels one package before it
 * is dispatched, in one request transaction behind its idempotency key (⚷), with
 * the locks of 05 §4.4 as a rejection takes them: the parent order, the shop
 * order, its live shipment, the COD payment, then stock and reservations.
 *
 * A parcel already booked is not cancelled here: the request is recorded as the
 * shop order's on the shipment, the courier's staff are asked by the job that
 * writes on the parcel (05 §6.3 "Without `cancellation`"), and the customer and
 * the shop are told what happens (T-FUL-111).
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
 * What a cancellation at once does is `endShopOrderForCustomer`, plus ending a
 * booking the courier refused.
 */

const REFUSAL: Record<Exclude<CancelAnswer, 'now' | 'ask_courier'>, string> = {
  requested: 'You have already asked to cancel this parcel.',
  booking_in_progress: 'The courier booking is being sent. Try again in a few minutes.',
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
    const answer = customerCancelAnswer(
      shopOrder.status,
      shipment?.status ?? null,
      shipment?.cancel_requested_by ?? null
    )
    if (answer === 'ask_courier') {
      await askCourier(trx, {
        order,
        shopOrder,
        shipment: shipment!,
        actor,
        reason: command.reason,
      })
      return answered(command.shopOrderNumber, 'cancellation_requested')
    }
    if (answer !== 'now') throw conflict(from, REFUSAL[answer])

    await endShopOrderForCustomer(trx, { order, shopOrder, actor, reason: command.reason })
    // A booking the courier refused ends with the order (05 §6.3); no courier was asked.
    if (shipment?.status === 'booking_failed') {
      await cancelFailedBooking(trx, shipment, { ...actor, type: 'system', userId: null })
    }
    return answered(command.shopOrderNumber, 'cancelled')
  })
}

const answered = (number: string, status: 'cancelled' | 'cancellation_requested') => ({
  status: 200,
  body: { data: { number, status } },
})

// Records the customer's request on a booked parcel and asks the courier's staff (05 §6.3).
async function askCourier(
  trx: TransactionClientContract,
  command: {
    order: { id: string }
    shopOrder: { id: string; shop_id: string; status: string }
    shipment: { id: string; logistics_account_id: string | null }
    actor: Actor
    reason: CustomerCancelReason
  }
) {
  const { order, shopOrder, shipment, actor, reason } = command
  const account = await trx
    .from('logistics_accounts')
    .where('id', shipment.logistics_account_id!)
    .select('provider_code')
    .first()
  if (courierCapabilitiesOf(account.provider_code)?.cancellation) {
    // No R1 courier cancels by API; the job for one that does comes with that courier.
    throw conflict(shopOrder.status, 'Contact us to cancel this parcel.')
  }
  await trx
    .from('shipments')
    .where({ id: shipment.id, status: 'booked' })
    .update({
      // A request the shop already made stays in time, so its comment is not written twice.
      cancel_requested_at: trx.raw('coalesce(cancel_requested_at, now())'),
      cancel_requested_by: 'shop_order',
      version: trx.raw('version + 1'),
      updated_at: trx.raw('now()'),
    })
  await sendJob(trx, 'orders.request_courier_cancellation', {
    shipment_id: shipment.id,
    shop_id: shopOrder.shop_id,
    request_id: actor.requestId,
    causation_id: null,
  })
  raiseAlert(
    'courier.cancellation_requested',
    { shipment_id: shipment.id, requested_by: 'shop_order' },
    trx
  )
  const [event] = await trx
    .table('order_events')
    .insert({
      order_id: order.id,
      shop_order_id: shopOrder.id,
      type: 'shop_order.cancellation_requested',
      visibility: 'customer',
      // The reason is kept here until the courier answers; the cancellation's event takes it.
      data: JSON.stringify({ customer_reason: reason }),
      actor_type: 'customer',
      actor_user_id: actor.userId,
    })
    .returning('id')
  await recordAudit(trx, {
    actorType: 'customer',
    actorUserId: actor.userId,
    actorRole: null,
    requestId: actor.requestId,
    ipHash: actor.ipHash ?? null,
    action: 'shipment.cancel_request',
    subjectType: 'shipment',
    subjectId: shipment.id,
    shopId: shopOrder.shop_id,
    changes: { cancel_requested_by: 'shop_order', customer_reason: reason },
  })
  // The shop's notice not to hand the parcel over.
  await sendJob(trx, 'notifications.dispatch', {
    event: 'shop_order.cancellation_requested',
    order_event_id: String(event.id),
    shop_order_id: shopOrder.id,
    request_id: actor.requestId,
    causation_id: null,
  })
}
