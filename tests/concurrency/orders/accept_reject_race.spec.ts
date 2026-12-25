import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { acceptShopOrder } from '#modules/orders/actions/accept_shop_order'
import { cancelShopOrderByCustomer } from '#modules/orders/actions/cancel_shop_order'
import { rejectShopOrder } from '#modules/orders/actions/reject_shop_order'
import type { Actor } from '#modules/platform/actor'
import { insertAccountOrder } from '#tests/support/checkout'
import { activeShop } from '#tests/support/courier'
import { useJobBoss } from '#tests/support/jobs'
import { insertUser } from '#tests/support/schema_rows'

/*
 * The races of accepting and rejecting one shop order, committed for real on separate
 * connections (docs/10 §3.3; docs/05 §4.4, §9.2; 02 J-12 Concurrency row, AC-J12-10;
 * R1-S part 6b-i). Each round builds its own shop and an order as `placeOrder` leaves it:
 * `awaiting_acceptance`, one line of two units with a `committed` reservation (2 of the 5 on
 * hand are reserved) and its COD payment `awaiting_collection`. The actions run without a key
 * (`idempotency: null`), so every call is a request of its own.
 *
 * - T-ORD-017, accept against reject: a rejection is allowed from `awaiting_acceptance` and
 *   from `accepted` while the shipment is `pending` (AC-J12-14), so the order always ends
 *   rejected, whichever ran first: either the rejection goes first and the acceptance is 409
 *   `INVALID_STATE_TRANSITION`, or the acceptance goes first and the rejection follows it as
 *   a late rejection. Either way the payment is `cancelled`, the reservation `released`, the
 *   stock given back once (one release movement, `reserved` never below zero), the parent
 *   `cancelled`, and the events tell what happened in order.
 * - T-ORD-017, two rejections at once: one releases the stock, once; `reserved` never goes
 *   below zero and the journal has one `release` movement.
 * - T-ORD-003, two rejections of one unit each at once: both hold, one after the other, so the
 *   order ends rejected whole with the stock released once per unit.
 * - T-ORD-017, two acceptances at once: one `pending` shipment, one `shop_order.accepted`
 *   event.
 * - T-ORD-002, the customer's cancellation against the acceptance, and against itself
 *   (01 AC-FR-ORD-002-3; 05 §8.12): the package ends `cancelled`, the stock released once.
 */

const ROUNDS = 6

const actorOf = (ownerId: string, shopId: string): Actor => ({
  type: 'shop_member',
  userId: ownerId,
  role: `shop:${shopId}:owner`,
  requestId: null,
})

async function awaitingOrder() {
  const shop = await activeShop()
  const order = await insertAccountOrder(await insertUser(), [shop.shopId], {
    placedAt: new Date(),
  })
  const shopOrder = order.shopOrders[0]
  const line = await db.from('order_items').where('shop_order_id', shopOrder.id).firstOrFail()
  await db
    .table('inventory_items')
    .insert({ variant_id: line.variant_id, shop_id: shop.shopId, on_hand: 5, reserved: 2 })
  const [reservation] = await db
    .table('inventory_reservations')
    .insert({
      order_id: order.id,
      order_item_id: line.id,
      shop_id: shop.shopId,
      variant_id: line.variant_id,
      quantity: 2,
      status: 'committed',
    })
    .returning('id')
  return {
    ...shop,
    orderId: order.id,
    shopOrderId: shopOrder.id,
    shopOrderNumber: shopOrder.number,
    lineId: line.id as string,
    variantId: line.variant_id as string,
    reservationId: reservation.id as string,
  }
}

type Awaiting = Awaited<ReturnType<typeof awaitingOrder>>

const accept = (order: Awaiting) =>
  acceptShopOrder(
    { shopId: order.shopId, shopOrderNumber: order.shopOrderNumber },
    {
      actor: actorOf(order.ownerId, order.shopId),
      idempotency: null,
      present: (outcome) => outcome,
    }
  )

const reject = (order: Awaiting, units: number | null = null) =>
  rejectShopOrder(
    {
      shopId: order.shopId,
      shopOrderNumber: order.shopOrderNumber,
      items: units === null ? null : [{ orderItemId: order.lineId, quantity: units }],
      reason: 'out_of_stock',
      note: null,
    },
    {
      actor: actorOf(order.ownerId, order.shopId),
      idempotency: null,
      present: (outcome) => outcome,
    }
  )

// The problem code of a refused call, or the error's own text when it is something else.
const codeOf = (result: PromiseRejectedResult) =>
  (result.reason as { problemCode?: string }).problemCode ?? String(result.reason)

async function endState(order: Awaiting) {
  const shopOrder = await db.from('shop_orders').where('id', order.shopOrderId).firstOrFail()
  const parent = await db.from('orders').where('id', order.orderId).firstOrFail()
  const payment = await db.from('payments').where('shop_order_id', order.shopOrderId).firstOrFail()
  const shipments = await db.from('shipments').where('shop_order_id', order.shopOrderId)
  const reservation = await db
    .from('inventory_reservations')
    .where('id', order.reservationId)
    .firstOrFail()
  const stock = await db.from('inventory_items').where('variant_id', order.variantId).firstOrFail()
  const releases = await db
    .from('inventory_movements')
    .where({ variant_id: order.variantId, kind: 'release' })
  const events = await db.from('order_events').where('order_id', order.orderId).orderBy('id')
  return { shopOrder, parent, payment, shipments, reservation, stock, releases, events }
}

test.group('T-ORD-017 accept against reject', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test('T-ORD-017 accept and reject at once: the order always ends rejected, with the stock released once, whichever ran first', async ({
    assert,
  }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const order = await awaitingOrder()
      const [accepted, rejected] = await Promise.allSettled([accept(order), reject(order)])
      // A rejection is allowed from `awaiting_acceptance` and from `accepted` while the shipment
      // is `pending` (AC-J12-14), so it cannot lose to an acceptance: it either goes first and the
      // acceptance is 409, or it follows the acceptance as a late rejection.
      assert.equal(rejected.status, 'fulfilled', `round ${round}`)
      if (accepted.status === 'rejected') {
        assert.equal(codeOf(accepted), 'INVALID_STATE_TRANSITION', `round ${round}`)
      }
      const acceptedFirst = accepted.status === 'fulfilled'

      const end = await endState(order)
      assert.equal(end.shopOrder.status, 'rejected', `round ${round}`)
      assert.equal(end.parent.status, 'cancelled', `round ${round}`)
      assert.equal(end.payment.status, 'cancelled', `round ${round}`)
      assert.equal(end.reservation.status, 'released', `round ${round}`)
      assert.equal(end.stock.reserved, 0, `round ${round}`)
      assert.equal(end.stock.on_hand, 5, `round ${round}`)
      assert.lengthOf(end.releases, 1, `round ${round}`)
      // The acceptance's shipment stays, `pending`, when it ran first (05 §6.3).
      assert.lengthOf(end.shipments, acceptedFirst ? 1 : 0, `round ${round}`)
      assert.equal(
        end.shopOrder.accepted_at === null,
        !acceptedFirst,
        `round ${round}: accepted_at follows the acceptance`
      )

      // The record tells the same story: the rejection's `from` is the status it found.
      const decisions = end.events.filter((event) =>
        ['shop_order.accepted', 'shop_order.rejected'].includes(event.type)
      )
      assert.deepEqual(
        decisions.map((event) => event.type),
        acceptedFirst ? ['shop_order.accepted', 'shop_order.rejected'] : ['shop_order.rejected'],
        `round ${round}`
      )
      const rejection = decisions[decisions.length - 1]
      assert.equal(
        (rejection.data as { from: string }).from,
        acceptedFirst ? 'accepted' : 'awaiting_acceptance',
        `round ${round}`
      )
    }
  })

  test('T-ORD-017 two rejections at once: one releases the stock, once, and reserved never goes below zero', async ({
    assert,
  }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const order = await awaitingOrder()
      const results = await Promise.allSettled([reject(order), reject(order)])
      const lost = results.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected'
      )
      assert.lengthOf(
        results.filter((result) => result.status === 'fulfilled'),
        1,
        `round ${round}: ${lost.map(codeOf).join(', ')}`
      )
      assert.deepEqual(lost.map(codeOf), ['INVALID_STATE_TRANSITION'], `round ${round}`)
      const end = await endState(order)
      assert.equal(end.shopOrder.status, 'rejected', `round ${round}`)
      assert.equal(end.stock.reserved, 0, `round ${round}`)
      assert.lengthOf(end.releases, 1, `round ${round}`)
      assert.equal(end.payment.status, 'cancelled', `round ${round}`)
    }
  })

  test('T-ORD-003 two rejections of one of the two units at once: one follows the other, and the last unit rejects the order', async ({
    assert,
  }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const order = await awaitingOrder()
      const results = await Promise.allSettled([reject(order, 1), reject(order, 1)])
      assert.deepEqual(
        results.map((result) => result.status),
        ['fulfilled', 'fulfilled'],
        `round ${round}`
      )
      const end = await endState(order)
      assert.equal(end.shopOrder.status, 'rejected', `round ${round}`)
      assert.equal(end.payment.status, 'cancelled', `round ${round}`)
      assert.equal(end.stock.reserved, 0, `round ${round}`)
      assert.deepEqual(
        end.releases.map((movement) => movement.reserved_delta),
        [-1, -1],
        `round ${round}`
      )
      assert.lengthOf(end.shipments, 1, `round ${round}`)
    }
  })

  test('T-ORD-017 two acceptances at once: one shipment and one event', async ({ assert }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const order = await awaitingOrder()
      const results = await Promise.allSettled([accept(order), accept(order)])
      const lost = results.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected'
      )
      assert.lengthOf(
        results.filter((result) => result.status === 'fulfilled'),
        1,
        `round ${round}: ${lost.map(codeOf).join(', ')}`
      )
      assert.deepEqual(lost.map(codeOf), ['INVALID_STATE_TRANSITION'], `round ${round}`)
      const end = await endState(order)
      assert.lengthOf(end.shipments, 1, `round ${round}`)
      assert.lengthOf(
        end.events.filter((event) => event.type === 'shop_order.accepted'),
        1,
        `round ${round}`
      )
    }
  })
})

test.group('T-ORD-002 a customer cancels while the shop accepts', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  async function cancel(order: Awaiting) {
    const parent = await db.from('orders').where('id', order.orderId).firstOrFail()
    return cancelShopOrderByCustomer(
      {
        orderNumber: parent.number,
        shopOrderNumber: order.shopOrderNumber,
        customerUserId: parent.customer_user_id,
        reason: 'changed_mind',
      },
      { requestId: null, idempotency: null }
    )
  }

  test('T-ORD-002 cancel and accept at once: the package ends cancelled, its stock released once', async ({
    assert,
  }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const order = await awaitingOrder()
      const [accepted, cancelled] = await Promise.allSettled([accept(order), cancel(order)])
      // Both orderings end cancelled: an accepted package that is not sent can still be cancelled.
      assert.equal(cancelled.status, 'fulfilled', `round ${round}`)
      if (accepted.status === 'rejected') {
        assert.equal(codeOf(accepted), 'INVALID_STATE_TRANSITION', `round ${round}`)
      }
      const end = await endState(order)
      assert.equal(end.shopOrder.status, 'cancelled', `round ${round}`)
      assert.equal(end.payment.status, 'cancelled', `round ${round}`)
      assert.equal(end.reservation.status, 'released', `round ${round}`)
      assert.equal(Number(end.stock.reserved), 0, `round ${round}`)
      assert.lengthOf(end.releases, 1, `round ${round}`)
    }
  })

  test('T-ORD-002 two cancellations at once: one cancels, the stock is released once', async ({
    assert,
  }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const order = await awaitingOrder()
      const results = await Promise.allSettled([cancel(order), cancel(order)])
      const refused = results.filter((result) => result.status === 'rejected')
      assert.lengthOf(refused, 1, `round ${round}`)
      assert.equal(codeOf(refused[0] as PromiseRejectedResult), 'INVALID_STATE_TRANSITION')
      const end = await endState(order)
      assert.lengthOf(end.releases, 1, `round ${round}`)
      assert.equal(Number(end.stock.reserved), 0, `round ${round}`)
    }
  })
})
