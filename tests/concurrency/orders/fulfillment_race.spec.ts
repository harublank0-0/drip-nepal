import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { recordCodCollection } from '#modules/orders/actions/record_cod_collection'
import { recordFulfillmentEvent } from '#modules/orders/actions/record_fulfillment_event'
import { rejectShopOrder } from '#modules/orders/actions/reject_shop_order'
import type { Actor } from '#modules/platform/actor'
import { courierWorld, type CourierWorld } from '#tests/support/courier'
import { useJobBoss } from '#tests/support/jobs'

/*
 * The races of the shop's own shipment steps, committed for real on separate connections
 * (docs/10 §3.3; docs/05 §4.4, §6.3, §5.6; R1-S part 6d-i). Each round builds its own shop
 * and an accepted COD shop order of 2 units with a `pending` manual shipment and a
 * `committed` reservation (`courierWorld({ mode: 'manual' })`). The actions run without a
 * key, so every call is a request of its own; each locks the parent order first.
 *
 * - T-FUL-002, two `shipped` at once: one ships the parcel, the other is the tracking
 *   correction of the same values, which changes nothing; the stock leaves the shelf
 *   once, with one `ship` movement.
 * - T-FUL-001, `shipped` against a late rejection: either the parcel ships and the
 *   rejection is 409, or the order is rejected and `shipped` is 409; stock is consumed
 *   only when the parcel shipped, and released only when the order was rejected.
 * - T-PAY-011, two `collected` at once (R1-S part 6d-ii): the payment is collected once,
 *   with one event; the second is the same outcome again, which changes nothing.
 * - T-PAY-011, `not_collected` against `returned_to_origin` on a parcel on its way back:
 *   both succeed in either order (the return leaves a `not_collected` payment as it is, and
 *   `not_collected` after the return is the same outcome again), the payment moves once,
 *   and the stock comes back once.
 */

const ROUNDS = 6

const vendor = (world: CourierWorld): Actor => ({
  type: 'shop_member',
  userId: world.ownerId,
  role: `shop:${world.shopId}:owner`,
  requestId: null,
})

const ship = (world: CourierWorld) =>
  recordFulfillmentEvent(
    {
      shopId: world.shopId,
      shopOrderNumber: world.shopOrder.number,
      event: 'shipped',
      courierName: 'Sajilo Courier',
      trackingNumber: 'SJ-100200',
      trackingUrl: null,
      failureReason: null,
      note: null,
      items: null,
    },
    { actor: vendor(world), idempotency: null, present: (outcome) => outcome }
  )

const step = (world: CourierWorld, event: string, extra: Record<string, unknown> = {}) =>
  recordFulfillmentEvent(
    {
      shopId: world.shopId,
      shopOrderNumber: world.shopOrder.number,
      event: event as never,
      courierName: null,
      trackingNumber: null,
      trackingUrl: null,
      failureReason: null,
      note: null,
      items: null,
      ...extra,
    },
    { actor: vendor(world), idempotency: null, present: (outcome) => outcome }
  )

const notCollected = (world: CourierWorld) =>
  recordCodCollection(
    {
      shopId: world.shopId,
      shopOrderNumber: world.shopOrder.number,
      outcome: 'not_collected',
      amountMinor: null,
      note: null,
    },
    { actor: vendor(world), idempotency: null, present: (outcome) => outcome }
  )

const collect = (world: CourierWorld) =>
  recordCodCollection(
    {
      shopId: world.shopId,
      shopOrderNumber: world.shopOrder.number,
      outcome: 'collected',
      amountMinor: 110000,
      note: null,
    },
    { actor: vendor(world), idempotency: null, present: (outcome) => outcome }
  )

const reject = (world: CourierWorld) =>
  rejectShopOrder(
    {
      shopId: world.shopId,
      shopOrderNumber: world.shopOrder.number,
      items: null,
      reason: 'cannot_fulfil',
      note: null,
    },
    { actor: vendor(world), idempotency: null, present: (outcome) => outcome }
  )

// The problem code of a refused call, or the error's own text when it is something else.
const codeOf = (result: PromiseRejectedResult) =>
  (result.reason as { problemCode?: string }).problemCode ?? String(result.reason)

test.group('T-FUL-002 T-FUL-001 the shipment step races', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test('T-FUL-002 two shipped at once ship once, and the stock leaves the shelf once', async ({
    assert,
  }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const world = await courierWorld({ mode: 'manual' })
      const results = await Promise.allSettled([ship(world), ship(world)])
      const lost = results.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected'
      )
      assert.lengthOf(lost, 0, `round ${round}: ${lost.map(codeOf).join(', ')}`)
      const shipment = await db.from('shipments').where('id', world.shipmentId).firstOrFail()
      assert.equal(shipment.status, 'shipped', `round ${round}`)
      const stock = await db
        .from('inventory_items')
        .where('variant_id', world.variantId)
        .firstOrFail()
      assert.equal(Number(stock.on_hand), 3, `round ${round}`)
      assert.equal(Number(stock.reserved), 0, `round ${round}`)
      const moves = await db
        .from('inventory_movements')
        .where({ reference_type: 'shipment', reference_id: world.shipmentId, kind: 'ship' })
      assert.lengthOf(moves, 1, `round ${round}`)
      const events = await db.from('shipment_events').where('shipment_id', world.shipmentId)
      assert.lengthOf(events, 1, `round ${round}`)
    }
  })

  test('T-FUL-001 shipped against a late rejection: exactly one wins, and the stock follows it', async ({
    assert,
  }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const world = await courierWorld({ mode: 'manual' })
      const [shipping, rejection] = await Promise.allSettled([ship(world), reject(world)])
      const shopOrder = await db.from('shop_orders').where('id', world.shopOrder.id).firstOrFail()
      const shipment = await db.from('shipments').where('id', world.shipmentId).firstOrFail()
      const reservation = await db
        .from('inventory_reservations')
        .where('order_item_id', world.itemId)
        .firstOrFail()
      const stock = await db
        .from('inventory_items')
        .where('variant_id', world.variantId)
        .firstOrFail()
      if (shipping.status === 'fulfilled') {
        assert.equal(rejection.status, 'rejected', `round ${round}`)
        assert.equal(codeOf(rejection as PromiseRejectedResult), 'INVALID_STATE_TRANSITION')
        assert.equal(shopOrder.status, 'accepted', `round ${round}`)
        assert.equal(shipment.status, 'shipped', `round ${round}`)
        assert.equal(reservation.status, 'consumed', `round ${round}`)
        assert.equal(Number(stock.on_hand), 3, `round ${round}`)
      } else {
        assert.equal(rejection.status, 'fulfilled', `round ${round}`)
        assert.equal(codeOf(shipping), 'INVALID_STATE_TRANSITION', `round ${round}`)
        assert.equal(shopOrder.status, 'rejected', `round ${round}`)
        assert.equal(shipment.status, 'pending', `round ${round}`)
        assert.equal(reservation.status, 'released', `round ${round}`)
        assert.equal(Number(stock.on_hand), 5, `round ${round}`)
      }
      assert.equal(Number(stock.reserved), 0, `round ${round}`)
    }
  })

  test('T-PAY-011 two collected at once record the cash once', async ({ assert }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const world = await courierWorld({ mode: 'manual' })
      await ship(world)
      const results = await Promise.allSettled([collect(world), collect(world)])
      const lost = results.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected'
      )
      assert.lengthOf(lost, 0, `round ${round}: ${lost.map(codeOf).join(', ')}`)
      const payment = await db.from('payments').where('id', world.paymentId).firstOrFail()
      assert.equal(payment.status, 'collected', `round ${round}`)
      const events = await db
        .from('order_events')
        .where({ shop_order_id: world.shopOrder.id, type: 'payment.cod_collected' })
      assert.lengthOf(events, 1, `round ${round}`)
    }
  })

  test('T-PAY-011 not collected against the return to origin: both succeed, the payment moves once', async ({
    assert,
  }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const world = await courierWorld({ mode: 'manual' })
      await ship(world)
      await step(world, 'delivery_failed', { failureReason: 'refused' })
      await step(world, 'returning')
      const before = await db.from('payments').where('id', world.paymentId).firstOrFail()
      const versionBefore = Number(before.version)
      const results = await Promise.allSettled([
        step(world, 'returned_to_origin', {
          items: [{ orderItemId: world.itemId, restockQuantity: 2 }],
        }),
        notCollected(world),
      ])
      const lost = results.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected'
      )
      assert.lengthOf(lost, 0, `round ${round}: ${lost.map(codeOf).join(', ')}`)
      const payment = await db.from('payments').where('id', world.paymentId).firstOrFail()
      assert.equal(payment.status, 'not_collected', `round ${round}`)
      assert.equal(Number(payment.version), versionBefore + 1, `round ${round}`)
      const events = await db
        .from('order_events')
        .where({ shop_order_id: world.shopOrder.id, type: 'payment.cod_not_collected' })
      assert.isAtMost(events.length, 1, `round ${round}`)
      const moves = await db
        .from('inventory_movements')
        .where({ reference_type: 'shipment', reference_id: world.shipmentId, kind: 'rto_restock' })
      assert.lengthOf(moves, 1, `round ${round}`)
    }
  })
})
