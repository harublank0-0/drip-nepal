import { recordAudit } from '#modules/audit/actions/record_audit'
import type { Actor } from '#modules/platform/actor'
import { idempotentTx, type IdempotencyScope } from '#modules/platform/idempotency'
import { conflict, lockShipmentChain } from '#modules/orders/actions/book_courier_shipment'
import { shopOrderOutcome, type ShopOrderOutcome } from '#modules/orders/queries'

/*
 * `recordPhoneConfirmation` (proposed; docs/06 §13.5, docs/05 §6.3; 01 §4.7,
 * FR-ORD-009; R1-S part 6b-ii): the shop records that it called the customer of a
 * guest order and the customer confirmed it, `orders.verification_status`
 * `pending` → `verified` with `verification_method = 'phone_call'` and
 * `verified_at`, in one request transaction behind its idempotency key (⚷). The
 * product owner chose a seller operation for this on 2026-12-03 (risks §2.3), not
 * the staff action `adminRecordOrderVerification` under OD-44's exception.
 *
 * Until it is recorded, a guest order's courier booking is refused
 * (`assertDispatchAllowed`). Locks follow docs/05 §4.4 through `lockShipmentChain`:
 * the parent order (3) first, which the booking also locks first, so the two cannot
 * race. The lookup is scoped to the caller's shop and to shop orders that reached
 * `awaiting_acceptance`, so anything else is 404 (T-SEC-001).
 *
 * The confirmation belongs to the order, not the shop order: the customer confirmed
 * the order they placed. The seller records only the one outcome. A customer who
 * denies the order, or cannot be reached, is handled by rejecting it
 * (`rejectShopOrder`), so `review_required` and `failed` stay staff values, which the
 * shop cannot override. There is no note, because verification notes are shown only to
 * staff (01 AC-FR-ORD-009-4), and no undo.
 *
 * Refusals are 409 `INVALID_STATE_TRANSITION`: a shop order that is no longer
 * `awaiting_acceptance` or `accepted` (with the shop order's status), an account
 * order, and an order whose verification is not `pending` (with the verification
 * status); the same key replays the stored answer. The update is a compare-and-set on
 * `verification_status = 'pending'`. In the same transaction it writes one audit
 * row, `order.verify`, as staff records do; no event, email or job. The caller has
 * checked `shop.orders.process` and the `orders_process` gate (07 §4.4).
 */
const CONFIRMABLE_SHOP_ORDERS: ReadonlySet<string> = new Set(['awaiting_acceptance', 'accepted'])

export async function recordPhoneConfirmation<T>(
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
    if (!CONFIRMABLE_SHOP_ORDERS.has(shopOrder.status)) {
      throw conflict(shopOrder.status, 'This order is no longer open, so it needs no confirmation.')
    }
    if (order.customer_user_id !== null) {
      throw conflict(
        order.verification_status,
        'This order was placed from an account, so it needs no phone confirmation.'
      )
    }
    if (order.verification_status !== 'pending') {
      throw conflict(
        order.verification_status,
        order.verification_status === 'verified'
          ? 'This order is already confirmed.'
          : 'This order is waiting for the platform to verify it.'
      )
    }

    const moved = await trx
      .from('orders')
      .where({ id: order.id, verification_status: 'pending' })
      .update({
        verification_status: 'verified',
        verification_method: 'phone_call',
        verified_at: trx.raw('now()'),
        updated_at: trx.raw('now()'),
      })
      .returning('id')
    if (moved.length !== 1) {
      throw conflict(order.verification_status, 'This order changed. Reload it and try again.')
    }
    await recordAudit(trx, {
      actorType: actor.type,
      actorUserId: actor.userId,
      actorRole: actor.role,
      requestId: actor.requestId,
      ipHash: actor.ipHash ?? null,
      action: 'order.verify',
      subjectType: 'order',
      subjectId: order.id,
      shopId: command.shopId,
      changes: {
        verification_status: { from: 'pending', to: 'verified' },
        verification_method: 'phone_call',
        shop_order_number: shopOrder.number,
      },
    })
    return {
      status: 200,
      body: context.present(await shopOrderOutcome(shopOrder.id, { client: trx })),
    }
  })
}
