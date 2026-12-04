import db from '@adonisjs/lucid/services/db'
import { activeShop, courierWorld, type CourierWorld } from '#tests/support/courier'
import {
  insertCodPayment,
  insertReturnRequest,
  insertStaff,
  shopOrderValues,
  type ShopOrderRef,
} from '#tests/support/schema_rows'

/*
 * Rows for the auto-complete tests (`orders.auto_complete`, docs/05 §6.1; T-ORD-006;
 * R1-S part 6e-i). The job reads only these rows, so they are set directly, as the
 * `delivered` and `collected` transitions would leave them (05 §6.3, §6.5): a
 * manual-path order (`courierWorld({ mode: 'manual' })`) whose shipment is `delivered`
 * with the stored end of its return window, and whose COD payment is `collected`.
 *
 * `windowEnds` is an SQL expression for `shipments.return_window_ends_at`, read in the
 * statement that writes it (`now() - interval '1 day'`); delivery is 7 days before it
 * and the hand-over 8, so the CHECKs of 04a §11.5 hold.
 */

export const PAST_WINDOW = `now() - interval '1 day'`

export async function deliver(shipmentId: string, windowEnds = PAST_WINDOW) {
  await db.rawQuery(
    `UPDATE shipments
        SET status = 'delivered', courier_name = 'Own rider', attempt_count = 1,
            shipped_at = (${windowEnds}) - interval '8 days',
            delivered_at = (${windowEnds}) - interval '7 days',
            return_window_ends_at = (${windowEnds}),
            version = version + 1
      WHERE id = ?`,
    [shipmentId]
  )
}

export async function collect(paymentId: string) {
  await db
    .from('payments')
    .where('id', paymentId)
    .update({
      status: 'collected',
      captured_minor: db.raw('amount_minor'),
      captured_at: db.raw('now()'),
    })
  await db
    .from('payment_allocations')
    .where('payment_id', paymentId)
    .update({ captured_minor: db.raw('amount_minor') })
}

// An `in_progress` order whose one shop order is delivered and paid; `collected: false` leaves the cash outstanding.
export async function deliveredOrder(
  options: { windowEnds?: string; collected?: boolean } = {}
): Promise<CourierWorld> {
  const world = await courierWorld({ mode: 'manual' })
  await db.from('orders').where('id', world.orderId).update({ status: 'in_progress' })
  await deliver(world.shipmentId, options.windowEnds)
  if (options.collected ?? true) await collect(world.paymentId)
  return world
}

// A second, `accepted` shop order of the order, from another shop, with its COD payment and `pending` shipment.
export async function secondShopOrder(world: CourierWorld) {
  const { shopId } = await activeShop()
  const number = `${world.orderNumber}-2`
  const [row] = await db
    .table('shop_orders')
    .insert(
      shopOrderValues(world.orderId, shopId, number, {
        status: 'accepted',
        accepted_at: db.raw('now()'),
      })
    )
    .returning('id')
  const shopOrder: ShopOrderRef = {
    id: row.id,
    orderId: world.orderId,
    shopId,
    number,
    customerUserId: world.shopOrder.customerUserId,
  }
  const paymentId = await insertCodPayment(shopOrder, false)
  const [shipment] = await db
    .table('shipments')
    .insert({ shop_order_id: shopOrder.id, shop_id: shopId })
    .returning('id')
  return { shopOrder, paymentId, shipmentId: shipment.id as string }
}

/*
 * A refund of the shop order in `status`, with the columns its CHECKs need (04a §12.4):
 * a goodwill refund by hand, made by one staff member and approved by another.
 */
export async function insertRefund(world: CourierWorld, status: string) {
  const approved = status !== 'requested' && status !== 'cancelled'
  const [row] = await db
    .table('refunds')
    .insert({
      order_id: world.orderId,
      shop_order_id: world.shopOrder.id,
      shop_id: world.shopId,
      payment_id: world.paymentId,
      amount_minor: 10000,
      method: 'gateway_manual',
      reason_code: 'goodwill',
      affects_vendor_ledger: true,
      due_at: db.raw(`now() + interval '7 days'`),
      provider_idempotency_key: crypto.randomUUID(),
      created_by: await insertStaff(),
      status,
      approved_by: approved ? await insertStaff() : null,
      approved_at: approved ? db.raw('now()') : null,
      succeeded_at: status === 'succeeded' ? db.raw('now()') : null,
      paid_reference: status === 'succeeded' ? 'TXN-1' : null,
    })
    .returning('id')
  return row.id as string
}

/*
 * A return request of the shop order in `status`, with the columns its CHECKs need
 * (04a §11.7): approval for every state after `requested` but `rejected`, receipt from
 * `received` on, a note for a rejection.
 */
export async function insertReturn(world: CourierWorld, status: string) {
  const approved = !['requested', 'rejected'].includes(status)
  const received = ['received', 'closed', 'rejected_after_inspection'].includes(status)
  const rejected = status === 'rejected' || status === 'rejected_after_inspection'
  return insertReturnRequest(world.shopOrder, {
    status,
    approved_at: approved ? db.raw('now()') : null,
    refund_due_at: approved ? db.raw(`now() + interval '7 days'`) : null,
    received_at: received ? db.raw('now()') : null,
    closed_at: status === 'closed' ? db.raw('now()') : null,
    resolution_note: rejected ? 'Worn, tags removed.' : null,
  })
}
