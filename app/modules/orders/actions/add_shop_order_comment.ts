import { DomainError } from '#exceptions/domain_error'
import type { Actor } from '#modules/platform/actor'
import { idempotentTx, type IdempotencyScope } from '#modules/platform/idempotency'
import { isCourierCommand } from '#modules/logistics/actions/courier_calls'
import { conflict, lockShipmentChain } from '#modules/orders/actions/book_courier_shipment'
import { commentableParcel, sendCommentSync } from '#modules/orders/internal/order_comments'
import type { OrderCommentAudience, OrderCommentPostingState } from '#shared/orders/order_comment'

/*
 * `addShopOrderComment` (proposed; docs/06 §13.5, docs/05 §6.3 "Comments"; 01 FR-SHOP-017; vendor
 * workspace part V4b), one request transaction behind its idempotency key (⚷). The lookup is
 * scoped to the caller's shop and to shop orders that reached `awaiting_acceptance`, so anything
 * else is 404 (T-SEC-001). The caller has checked `shop.orders.process` and the `orders_process`
 * gate (07 §4.4).
 *
 * - `team`: a note for the shop's people, on an order in any state. It is stored and nothing else
 *   happens: no job, no parcel, no courier.
 * - `courier`: a comment that the courier's staff read too, on the parcel they have. It is stored
 *   as `pending` and `orders.sync_courier_comments` posts it, sent in the same transaction. Without
 *   such a parcel it is 409 `INVALID_STATE_TRANSITION`. Words the courier's staff act on (NCM:
 *   "cancel" alone) are 422 `use_cancel_booking`: cancelling is `cancelCourierBooking`, which keeps
 *   the parcel's state in step.
 *
 * The locks are those of docs/05 §4.4 (`lockShipmentChain`). The job takes the shipment's too before
 * it looks for what waits: a send that a queued job of the parcel makes needless (`stately`, one
 * per parcel) is then safe, since that job waits for this transaction and finds the comment.
 *
 * The answer leaves the words out, because it is stored with the key (06 §7.5) and a comment can
 * hold a phone number.
 */
export type AddedComment = {
  id: string
  audience: OrderCommentAudience
  posting: OrderCommentPostingState | null
  writtenAt: Date
}

export async function addShopOrderComment<T>(
  command: {
    shopId: string
    shopOrderNumber: string
    audience: OrderCommentAudience
    body: string
  },
  context: {
    actor: Actor
    idempotency: IdempotencyScope | null
    present: (comment: AddedComment) => T
  }
) {
  return idempotentTx(context.idempotency, async (trx) => {
    const { shopOrder, shipment } = await lockShipmentChain(
      trx,
      command.shopOrderNumber,
      command.shopId
    )
    let shipmentId: string | null = null
    if (command.audience === 'courier') {
      const parcel = await commentableParcel(shopOrder.id, trx)
      if (!parcel) {
        throw conflict(
          shipment?.status ?? 'none',
          'No courier has this order’s parcel, so only your team can read a comment.'
        )
      }
      if (isCourierCommand(parcel.providerCode, command.body)) {
        throw new DomainError('VALIDATION_FAILED', {
          detail: 'Some fields need attention.',
          errors: [
            {
              field: 'body',
              code: 'use_cancel_booking',
              message: 'The courier cancels a parcel on this word. Use “Cancel booking” instead.',
            },
          ],
        })
      }
      shipmentId = parcel.shipmentId
    }
    const [row] = await trx
      .table('shop_order_comments')
      .insert({
        shop_id: command.shopId,
        shop_order_id: shopOrder.id,
        shipment_id: shipmentId,
        audience: command.audience,
        author_type: 'shop',
        author_user_id: context.actor.userId,
        body: command.body,
        posting_state: command.audience === 'courier' ? 'pending' : null,
      })
      .returning(['id', 'audience', 'posting_state', 'written_at'])
    if (shipmentId !== null) {
      await sendCommentSync(trx, shipmentId, command.shopId, context.actor.requestId)
    }
    return {
      status: 201,
      body: context.present({
        id: row.id,
        audience: row.audience,
        posting: row.posting_state,
        writtenAt: row.written_at,
      }),
    }
  })
}
