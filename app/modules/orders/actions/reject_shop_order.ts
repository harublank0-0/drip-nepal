import { InvalidStateTransition } from '#exceptions/domain_error'
import { recordAudit } from '#modules/audit/actions/record_audit'
import { releaseForOrderItems } from '#modules/inventory/actions/release_for_order_items'
import { cancelCodPayment } from '#modules/payments/actions/cancel_cod_payment'
import type { Actor } from '#modules/platform/actor'
import { idempotentTx, type IdempotencyScope } from '#modules/platform/idempotency'
import { sendJob } from '#modules/platform/jobs'
import { allowedTargets, assertTransition } from '#modules/platform/state_machine'
import { conflict, lockShipmentChain } from '#modules/orders/actions/book_courier_shipment'
import { recomputeOrderStatus } from '#modules/orders/actions/recompute_order_status'
import type { ShopOrderRejectionReason } from '#modules/orders/domain/shop_order_rejection_reason'
import { SHOP_ORDER } from '#modules/orders/domain/shop_order_machine'
import { shopOrderOutcome, type ShopOrderOutcome } from '#modules/orders/queries'

/*
 * `rejectShopOrder` with `scope: "all"` (docs/06 §13.5, docs/05 §3.6, §6.1; 02 J-12
 * step 5, AC-J12-05, AC-J12-14; 01 AC-FR-ORD-003-3; R1-S part 6b-i): the vendor
 * rejects every remaining unit of the shop order, `awaiting_acceptance` or
 * `accepted` → `rejected`, with a reason, in one request transaction behind its
 * idempotency key (⚷). Rejecting some items waits until after the launch (01 §5.5,
 * FR-ORD-003 "partly"); the controller refuses `scope: "items"`. Locks follow docs/05
 * §4.4: the parent order (3), the shop order (4), the live shipment (5), the COD
 * payment (6), then the stock rows by `variant_id` (7) and the reservations (8).
 *
 * From `accepted`, the live shipment must still be `pending` or `packed`: once a
 * courier booking is requested, or the parcel has left, the rejection answers 409
 * `INVALID_STATE_TRANSITION` until the booking is cancelled (05 §6.3 "Rejection after
 * booking"), so `cod_amount_minor` and the `shipment_items` rows stay true. The 409
 * says `current_status` of the shop order, as 06 §5.1 defines it, and why in its
 * `detail`: cancel the booking while the parcel is not yet picked up,
 * else that the parcel has shipped. A manual shipment of a rejected shop order keeps
 * its last state, and the seller's pages show it as no parcel (05 §6.3).
 *
 * In that transaction: the shop order's compare-and-set from its current status,
 * setting `rejection_reason` and `rejected_at`; every line's `rejected_quantity` set
 * to its remaining units; the COD payment `awaiting_collection → cancelled`
 * (`cancelCodPayment`; refunds are R1.1's); the reservations released with `release`
 * movements (`releaseForOrderItems`, reason `rejected_by_shop`, `on_hand` unchanged);
 * the `shop_order.rejected` event the customer sees, with the reason and the vendor's
 * optional note (kept for the record, never in an email, 04a §11.4); the parent's
 * status, recomputed (`cancelled` when no shop order is live); the audit row
 * `shop_order.reject`, which holds the reason code and never the note; and the
 * customer's email, sent as a job in the same transaction. A rejection from
 * `accepted` is a late rejection for the shop's metrics: its event's `from` says so.
 */
// The live shipment states in which an accepted shop order can still be rejected (05 §6.1).
const REJECTABLE_SHIPMENTS: ReadonlySet<string> = new Set(['pending', 'packed'])

// The booking states before the pickup (05 §6.3): the vendor cancels the booking first, which may wait
// for the courier's answer while its outcome is unknown.
const OPEN_BOOKINGS: ReadonlySet<string> = new Set([
  'booking_requested',
  'booked',
  'booking_failed',
  'needs_reconciliation',
])

// What the vendor can do about a refused late rejection, by the shipment's state.
function refusalDetail(shipmentStatus: string | null) {
  if (shipmentStatus === null) return 'This order has no parcel, so it cannot be rejected now.'
  if (OPEN_BOOKINGS.has(shipmentStatus)) {
    return 'Cancel the courier booking before rejecting this order.'
  }
  return 'This order has already shipped, so it can no longer be rejected.'
}

export async function rejectShopOrder<T>(
  command: {
    shopId: string
    shopOrderNumber: string
    reason: ShopOrderRejectionReason
    note: string | null
  },
  context: {
    actor: Actor
    idempotency: IdempotencyScope | null
    present: (outcome: ShopOrderOutcome) => T
  }
) {
  const { actor } = context
  return idempotentTx(context.idempotency, async (trx) => {
    const { order, shopOrder, shipment } = await lockShipmentChain(
      trx,
      command.shopOrderNumber,
      command.shopId
    )
    const from: string = shopOrder.status
    assertTransition(SHOP_ORDER, shopOrder.status, 'rejected')
    if (from === 'accepted' && (!shipment || !REJECTABLE_SHIPMENTS.has(shipment.status))) {
      // `current_status` is the shop order's (06 §5.1); the shipment is why, in the detail.
      throw conflict(from, refusalDetail(shipment?.status ?? null))
    }

    const moved = await trx
      .from('shop_orders')
      .where({ id: shopOrder.id, shop_id: command.shopId, status: from })
      .update({
        status: 'rejected',
        rejection_reason: command.reason,
        rejected_at: trx.raw('now()'),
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
        rejected_quantity: trx.raw('quantity - cancelled_quantity - returned_quantity'),
        updated_at: trx.raw('now()'),
      })
    await cancelCodPayment(trx, shopOrder.id)
    await releaseForOrderItems(trx, {
      shopId: command.shopId,
      orderItemIds: lines.map((line) => line.id),
      reason: 'rejected_by_shop',
      actorUserId: actor.userId,
      requestId: actor.requestId,
    })
    await trx.table('order_events').insert({
      order_id: order.id,
      shop_order_id: shopOrder.id,
      type: 'shop_order.rejected',
      visibility: 'customer',
      data: JSON.stringify({
        from,
        to: 'rejected',
        reason: command.reason,
        ...(command.note === null ? {} : { note: command.note }),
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
      action: 'shop_order.reject',
      subjectType: 'shop_order',
      subjectId: shopOrder.id,
      shopId: command.shopId,
      changes: { status: { from, to: 'rejected' }, rejection_reason: command.reason },
    })
    await sendJob(trx, 'notifications.dispatch', {
      event: 'shop_order.rejected',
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
