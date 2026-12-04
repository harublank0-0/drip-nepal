import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { autoComplete } from '#modules/orders/jobs/auto_complete'
import { DEAD_LETTER_RULES, JOB_QUEUES } from '#modules/platform/jobs'
import { JOB_HANDLERS, JOB_SCHEDULES } from '#start/jobs'
import { setSetting } from '#tests/support/checkout'
import {
  collect,
  deliver,
  deliveredOrder,
  insertRefund,
  insertReturn,
  secondShopOrder,
} from '#tests/support/completion'
import { courierWorld } from '#tests/support/courier'
import { queued } from '#tests/support/jobs'

/*
 * `orders.auto_complete` (docs/05 §6.1 `accepted` → `completed`, §9.4; 03 §9; 01
 * FR-ORD-006; 02 J-13 step 5, AC-J13-07, AC-J13-09; R1-S part 6e-i), run by calling the
 * handler's function. Each test's rows are set as the delivery and the collection
 * would leave them (tests/support/completion.ts). The test's transaction holds `now()`
 * still, so the window's end can sit exactly on it. The job sweeps every shop order the
 * test can see, so the tests assert on their own rows. The races are
 * tests/concurrency/orders/auto_complete_race.spec.ts.
 *
 * T-ORD-006: a shop order whose shipment is `delivered`, whose stored window has ended
 * (`now()` on its end included), with its COD payment `collected` and no open return or
 * refund, is `completed` with its time and version, one `shop_order.completed` event
 * the customer sees, an audit row by the system, the parent recomputed, and no email
 * or job; the stored end decides, not the setting; a COD payment `awaiting_collection`
 * or `not_collected`, a shipment that is not `delivered`, an open return and an open
 * refund keep it `accepted`, while ended ones do not; a second run changes nothing;
 * pages end; the queue is registered hourly at :15.
 */

const statusOf = async (table: string, id: string) => {
  const row = await db.from(table).where('id', id).select('status').first()
  return row.status as string
}

const eventsOf = (shopOrderId: string, type: string) =>
  db.from('order_events').where({ shop_order_id: shopOrderId, type })

const auditOf = (shopOrderId: string) =>
  db.from('audit_logs').where({ subject_id: shopOrderId, action: 'shop_order.complete' })

test.group('T-ORD-006 orders.auto_complete', () => {
  test('T-ORD-006 a delivered, collected shop order completes once its window has ended (AC-J13-09)', async ({
    assert,
  }) => {
    const world = await deliveredOrder()
    const before = await db.from('shop_orders').where('id', world.shopOrder.id).first()

    const result = await autoComplete(null)

    assert.isAtLeast(result.completed, 1)
    assert.equal(result.failed, 0)
    const after = await db.from('shop_orders').where('id', world.shopOrder.id).first()
    assert.equal(after.status, 'completed')
    assert.isNotNull(after.completed_at)
    assert.equal(after.version, before.version + 1)

    const events = await eventsOf(world.shopOrder.id, 'shop_order.completed')
    assert.lengthOf(events, 1)
    assert.equal(events[0].visibility, 'customer')
    assert.equal(events[0].actor_type, 'system')
    assert.isNull(events[0].actor_user_id)
    assert.deepEqual(events[0].data, { from: 'accepted', to: 'completed' })

    assert.equal(await statusOf('orders', world.orderId), 'completed')
    const parent = await db
      .from('order_events')
      .where({ order_id: world.orderId, type: 'order.status_changed' })
    assert.lengthOf(parent, 1)
    assert.deepEqual(parent[0].data, { from: 'in_progress', to: 'completed' })
    assert.equal(parent[0].actor_type, 'system')

    const audits = await auditOf(world.shopOrder.id)
    assert.lengthOf(audits, 1)
    assert.equal(audits[0].actor_type, 'system')
    assert.isNull(audits[0].actor_user_id)
    assert.equal(audits[0].shop_id, world.shopId)
    assert.deepEqual(audits[0].changes, { status: { from: 'accepted', to: 'completed' } })

    // No email and no job: nothing in 05 §6.1 sends one.
    const dispatches = await queued<{ shop_order_id?: string }>('notifications.dispatch')
    assert.notInclude(
      dispatches.map((job) => job.data.shop_order_id),
      world.shopOrder.id
    )
    // The shipment and the payment are left as they were.
    assert.equal(await statusOf('shipments', world.shipmentId), 'delivered')
    assert.equal(await statusOf('payments', world.paymentId), 'collected')
  })

  test('T-ORD-006 a window that ends at now() has ended; one a second later has not', async ({
    assert,
  }) => {
    const onTime = await deliveredOrder({ windowEnds: 'now()' })
    const early = await deliveredOrder({ windowEnds: `now() + interval '1 second'` })

    await autoComplete(null)

    assert.equal(await statusOf('shop_orders', onTime.shopOrder.id), 'completed')
    assert.equal(await statusOf('shop_orders', early.shopOrder.id), 'accepted')
    assert.lengthOf(await eventsOf(early.shopOrder.id, 'shop_order.completed'), 0)
    assert.lengthOf(await auditOf(early.shopOrder.id), 0)
    assert.equal(await statusOf('orders', early.orderId), 'in_progress')
  })

  test('T-ORD-006 the stored end decides: a longer return window set after delivery moves nothing (AC-J13-09)', async ({
    assert,
  }) => {
    const world = await deliveredOrder()
    await setSetting('return_window_days', 10)

    await autoComplete(null)

    assert.equal(await statusOf('shop_orders', world.shopOrder.id), 'completed')
  })

  test('T-ORD-006 a COD payment still awaiting collection keeps the shop order accepted (AC-J13-09)', async ({
    assert,
  }) => {
    const world = await deliveredOrder({ collected: false })

    await autoComplete(null)

    assert.equal(await statusOf('shop_orders', world.shopOrder.id), 'accepted')
    assert.lengthOf(await eventsOf(world.shopOrder.id, 'shop_order.completed'), 0)
  })

  test('T-ORD-006 cash not collected keeps the shop order accepted (AC-J13-07)', async ({
    assert,
  }) => {
    const world = await deliveredOrder({ collected: false })
    await db.from('payments').where('id', world.paymentId).update({ status: 'not_collected' })

    await autoComplete(null)

    assert.equal(await statusOf('shop_orders', world.shopOrder.id), 'accepted')
  })

  test('T-ORD-006 a shipment not yet delivered keeps the shop order accepted, cash collected or not', async ({
    assert,
  }) => {
    const world = await courierWorld({ mode: 'manual' })
    await db
      .from('shipments')
      .where('id', world.shipmentId)
      .update({
        status: 'shipped',
        shipped_at: db.raw(`now() - interval '9 days'`),
        courier_name: 'Own rider',
        attempt_count: 1,
      })
    await collect(world.paymentId)

    await autoComplete(null)

    assert.equal(await statusOf('shop_orders', world.shopOrder.id), 'accepted')
  })

  test('T-ORD-006 a return request that is {status} keeps the shop order accepted')
    .with([
      { status: 'requested' },
      { status: 'approved' },
      { status: 'in_transit' },
      { status: 'received' },
    ])
    .run(async ({ assert }, { status }) => {
      const world = await deliveredOrder()
      await insertReturn(world, status)

      await autoComplete(null)

      assert.equal(await statusOf('shop_orders', world.shopOrder.id), 'accepted')
      assert.lengthOf(await auditOf(world.shopOrder.id), 0)
    })

  test('T-ORD-006 a return request that is {status} has ended and does not hold the completion')
    .with([{ status: 'rejected' }, { status: 'closed' }, { status: 'rejected_after_inspection' }])
    .run(async ({ assert }, { status }) => {
      const world = await deliveredOrder()
      await insertReturn(world, status)

      await autoComplete(null)

      assert.equal(await statusOf('shop_orders', world.shopOrder.id), 'completed')
    })

  test('T-ORD-006 a refund that is {status} keeps the shop order accepted')
    .with([
      { status: 'requested' },
      { status: 'approved' },
      { status: 'processing' },
      { status: 'failed' },
      { status: 'needs_review' },
    ])
    .run(async ({ assert }, { status }) => {
      const world = await deliveredOrder()
      await insertRefund(world, status)

      await autoComplete(null)

      assert.equal(await statusOf('shop_orders', world.shopOrder.id), 'accepted')
      assert.lengthOf(await auditOf(world.shopOrder.id), 0)
    })

  test('T-ORD-006 a refund that is {status} has ended and does not hold the completion')
    .with([{ status: 'succeeded' }, { status: 'cancelled' }])
    .run(async ({ assert }, { status }) => {
      const world = await deliveredOrder()
      await insertRefund(world, status)

      await autoComplete(null)

      assert.equal(await statusOf('shop_orders', world.shopOrder.id), 'completed')
    })

  test('T-ORD-006 the parent completes only when its last shop order does (05 §6.2)', async ({
    assert,
  }) => {
    const world = await deliveredOrder()
    const second = await secondShopOrder(world)

    await autoComplete(null)

    assert.equal(await statusOf('shop_orders', world.shopOrder.id), 'completed')
    assert.equal(await statusOf('shop_orders', second.shopOrder.id), 'accepted')
    assert.equal(await statusOf('orders', world.orderId), 'in_progress')
    assert.lengthOf(
      await db
        .from('order_events')
        .where({ order_id: world.orderId, type: 'order.status_changed' }),
      0
    )

    await deliver(second.shipmentId)
    await collect(second.paymentId)
    await autoComplete(null)

    assert.equal(await statusOf('shop_orders', second.shopOrder.id), 'completed')
    assert.equal(await statusOf('orders', world.orderId), 'completed')
    assert.lengthOf(
      await db
        .from('order_events')
        .where({ order_id: world.orderId, type: 'order.status_changed' }),
      1
    )
  })

  test('T-ORD-006 a second run changes nothing', async ({ assert }) => {
    const world = await deliveredOrder()
    await autoComplete(null)
    const first = await db.from('shop_orders').where('id', world.shopOrder.id).first()

    await autoComplete(null)

    const second = await db.from('shop_orders').where('id', world.shopOrder.id).first()
    assert.equal(second.version, first.version)
    assert.lengthOf(await eventsOf(world.shopOrder.id, 'shop_order.completed'), 1)
    assert.lengthOf(await auditOf(world.shopOrder.id), 1)
  })

  test('T-ORD-006 pages of one shop order still reach every candidate and end', async ({
    assert,
  }) => {
    const worlds = [await deliveredOrder(), await deliveredOrder(), await deliveredOrder()]

    const result = await autoComplete(null, 1)

    assert.isAtLeast(result.completed, 3)
    for (const world of worlds) {
      assert.equal(await statusOf('shop_orders', world.shopOrder.id), 'completed')
    }
  })

  test('T-ORD-006 the job is registered hourly at :15, retried 5 times, expires after 900 s, its dead letters discarded', ({
    assert,
  }) => {
    assert.deepInclude(JOB_SCHEDULES, {
      queue: 'orders.auto_complete',
      cron: '15 * * * *',
      data: {},
    })
    assert.isFunction(JOB_HANDLERS['orders.auto_complete'])
    assert.equal(JOB_QUEUES['orders.auto_complete'].retryLimit, 5)
    assert.isTrue(JOB_QUEUES['orders.auto_complete'].retryBackoff)
    assert.equal(JOB_QUEUES['orders.auto_complete'].expireInSeconds, 900)
    assert.equal(DEAD_LETTER_RULES['orders.auto_complete'], 'discard')
  })
})
