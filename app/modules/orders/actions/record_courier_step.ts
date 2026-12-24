import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { Actor } from '#modules/platform/actor'

/*
 * A step of a courier's parcel on the order's timeline (docs/05 §6.3 courier rows; 04a §11.4), as
 * `recordFulfillmentEvent` writes the shop's own: a `customer` row, which the customer's and the
 * shop's pages list. `shipment_events` keeps the courier's own record beside it.
 *
 * The insert's foreign keys lock the order and the shop order, so the caller already holds both,
 * taken before the shipment (05 §4.4); taken here first, they could deadlock with an action of the
 * shop, which holds the order and waits for the shipment.
 */
export type CourierStep =
  | 'booked'
  | 'shipped'
  | 'out_for_delivery'
  | 'delivered'
  | 'delivery_failed'
  | 'returning'

export async function recordCourierStep(
  trx: TransactionClientContract,
  step: {
    shopOrderId: string
    event: CourierStep
    data: Record<string, unknown>
    actor: 'provider' | Pick<Actor, 'type' | 'userId'>
  }
) {
  const { order_id: orderId } = await trx
    .from('shop_orders')
    .where('id', step.shopOrderId)
    .select('order_id')
    .firstOrFail()
  const actor = step.actor === 'provider' ? { type: 'provider', userId: null } : step.actor
  await trx.table('order_events').insert({
    order_id: orderId,
    shop_order_id: step.shopOrderId,
    type: `shipment.${step.event}`,
    visibility: 'customer',
    data: JSON.stringify(step.data),
    actor_type: actor.type,
    actor_user_id: actor.userId,
  })
}
