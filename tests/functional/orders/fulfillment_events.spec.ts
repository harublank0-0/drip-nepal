import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { bookCourierShipment } from '#modules/orders/actions/book_courier_shipment'
import type { Actor } from '#modules/platform/actor'
import { courierWorld, type CourierWorld } from '#tests/support/courier'
import { insertOrderLine } from '#tests/support/schema_rows'
import { key, send, signIn } from '#tests/support/courier_http'
import { useJobBoss } from '#tests/support/jobs'
import { addMember, createOwnerShop, setShopStatus } from '#tests/support/shops'

/*
 * `recordFulfillmentEvent` on the manual path over the JSON API (`POST /api/v1/seller/
 * shops/{shopSlug}/orders/{shopOrderNumber}/fulfillment-events`; 06 §13.5, §14.6; 05
 * §6.3, §5.6; 01 FR-FUL-001, FR-FUL-002; 02 J-12 steps 7 and 8, J-13; R1-S part 6d-i).
 * The world is `courierWorld({ mode: 'manual' })`: an accepted COD shop order of 2
 * units with a `pending` shipment, a `committed` reservation of 2 against stock 5 on
 * hand, 2 reserved.
 *
 * - T-FUL-001: each manual step (packed, shipped, delivered, delivery_failed, reattempt,
 *   returning) moves the shipment and writes one shipment event, one customer event and
 *   one audit row, and bumps the shop order's version; a repeated `packed` changes
 *   nothing; a step the state does not allow is 409 with `allowed_events`; a fourth
 *   delivery attempt is 409; `delivered` sets `delivered_at` and the stored end of the
 *   return window from `return_window_days`, posts nothing to the ledger and names
 *   `record_cod_collection` as the next step; `returned_to_origin` waits for part 6d-ii.
 * - T-FUL-002: `shipped` consumes the `committed` reservations with `ship` movements and
 *   lists the kept units in `shipment_items`; a reservation that is not `committed` is
 *   never consumed, and the request changes nothing.
 * - T-FUL-005: `shipped` again while `shipped` corrects the tracking only; the same
 *   values change nothing; after `delivered` it is 409.
 * - T-FUL-004 (the refusal half; `recordCodCollection` comes with part 6d-ii): while the
 *   COD payment is `collected`, `delivery_failed` and `returning` are 409 and change
 *   nothing, and `delivered` is allowed.
 * - T-ORD-011 (the `shipped` case): an order staff marked `review_required` or `failed`,
 *   and a guest order still `pending`, are not shipped; an account order still `pending`
 *   is.
 * - T-FUL-006: a parcel booked with a courier is the courier's to move.
 * - T-SEC-001, T-SEC-030, T-SEC-031, T-SEC-003: another shop's order is 404; a viewer
 *   gets 403, an `order_fulfiller` may record; a frozen shop is 403; the body is an
 *   allowlist and each event's members are checked.
 */

const path = (world: CourierWorld) =>
  `/api/v1/seller/shops/${world.slug}/orders/${world.shopOrder.number}/fulfillment-events`

const withKey = () => ({ 'Idempotency-Key': key() })

const setSetting = (name: string, value: unknown) =>
  db.rawQuery(
    `INSERT INTO platform_settings (key, value) VALUES (?, ?::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [name, JSON.stringify(value)]
  )

const SHIPPED = {
  event: 'shipped',
  courier_name: 'Sajilo Courier',
  tracking_number: 'SJ-100200',
  tracking_url: 'https://track.example.com.np/SJ-100200',
}

async function manualWorld(options: Parameters<typeof courierWorld>[0] = {}) {
  const world = await courierWorld({ mode: 'manual', ...options })
  const owner = await signIn(world.ownerId)
  const record = (body: Record<string, unknown>, headers: Record<string, string> = withKey()) =>
    send(owner, 'POST', path(world), body, headers)
  return { world, owner, record }
}

const shipmentOf = (world: CourierWorld) =>
  db.from('shipments').where('id', world.shipmentId).firstOrFail()
const shopOrderOf = (world: CourierWorld) =>
  db.from('shop_orders').where('id', world.shopOrder.id).firstOrFail()
const shipmentEvents = (world: CourierWorld) =>
  db.from('shipment_events').where('shipment_id', world.shipmentId).orderBy('id')
const customerEvents = (world: CourierWorld) =>
  db
    .from('order_events')
    .where('shop_order_id', world.shopOrder.id)
    .where('type', 'like', 'shipment.%')
    .orderBy('id')
const audits = (world: CourierWorld) =>
  db
    .from('audit_logs')
    .where('subject_id', world.shipmentId)
    .where('action', 'like', 'shipment.%')
    .orderBy('id')
const stockOf = (world: CourierWorld) =>
  db.from('inventory_items').where('variant_id', world.variantId).firstOrFail()
const reservationOf = (world: CourierWorld) =>
  db.from('inventory_reservations').where('order_item_id', world.itemId).firstOrFail()

// A column of a row read asynchronously (lint: no member access on an await expression).
async function pick<T extends Record<string, unknown>>(row: Promise<T>, column: string) {
  const value = await row
  return value[column] as unknown
}

async function statusOf(response: Promise<{ status: number }>) {
  const done = await response
  return done.status
}

async function countOf(rows: Promise<unknown[]>) {
  const list = await rows
  return list.length
}

async function collectCash(world: CourierWorld) {
  await db
    .from('payments')
    .where('id', world.paymentId)
    .update({
      status: 'collected',
      captured_minor: 110000,
      captured_at: db.raw('now()'),
    })
}

function useJobs(group: { setup: (fn: () => Promise<void>) => void }) {
  group.setup(async () => {
    await useJobBoss()
  })
}

test.group('T-FUL-001 the manual shipment steps', (group) => {
  useJobs(group)
  group.each.teardown(async () => {
    await setSetting('return_window_days', 7)
  })

  test('T-FUL-001 packed moves the parcel, writes its event, customer event and audit row, and bumps the version', async ({
    assert,
  }) => {
    const { world, record } = await manualWorld()
    const version = Number(await pick(shopOrderOf(world), 'version'))
    const response = await record({ event: 'packed' })
    assert.equal(response.status, 200, response.text)
    assert.deepEqual(response.body.data, {
      shop_order: { number: world.shopOrder.number, status: 'accepted', version: version + 1 },
      shipment: {
        status: 'packed',
        courier_name: null,
        tracking_number: null,
        tracking_url: null,
        attempt_count: 0,
        shipped_at: null,
        delivered_at: null,
        return_window_ends_at: null,
      },
      next_steps: [],
    })
    const events = await shipmentEvents(world)
    assert.lengthOf(events, 1)
    assert.include(events[0], {
      event: 'packed',
      status: 'packed',
      actor_type: 'shop_member',
      actor_user_id: world.ownerId,
      reason_code: null,
      note: null,
    })
    const timeline = await customerEvents(world)
    assert.lengthOf(timeline, 1)
    assert.include(timeline[0], { type: 'shipment.packed', visibility: 'customer' })
    assert.deepEqual(timeline[0].data, { from: 'pending', to: 'packed' })
    const rows = await audits(world)
    assert.deepEqual(
      rows.map((row) => row.action),
      ['shipment.pack']
    )
    assert.equal(rows[0].changes.shop_order_number, world.shopOrder.number)
  })

  test('T-FUL-001 packed again changes nothing', async ({ assert }) => {
    const { world, record } = await manualWorld()
    await record({ event: 'packed' })
    const version = Number(await pick(shopOrderOf(world), 'version'))
    const again = await record({ event: 'packed' })
    assert.equal(again.status, 200, again.text)
    assert.equal(again.body.data.shipment.status, 'packed')
    assert.equal(Number(await pick(shopOrderOf(world), 'version')), version)
    assert.lengthOf(await shipmentEvents(world), 1)
    assert.lengthOf(await customerEvents(world), 1)
  })

  test('T-FUL-001 delivered stores the end of the return window from the setting, posts nothing and names the COD outcome as the next step', async ({
    assert,
  }) => {
    await setSetting('return_window_days', 10)
    const { world, record } = await manualWorld()
    assert.equal(await statusOf(record(SHIPPED)), 200)
    const response = await record({ event: 'delivered' })
    assert.equal(response.status, 200, response.text)
    const shipment = await shipmentOf(world)
    assert.equal(shipment.status, 'delivered')
    assert.isNotNull(shipment.delivered_at)
    assert.equal(
      new Date(shipment.return_window_ends_at).getTime() -
        new Date(shipment.delivered_at).getTime(),
      10 * 86_400_000
    )
    assert.equal(response.body.data.shipment.delivered_at, shipment.delivered_at.toISOString())
    assert.equal(
      response.body.data.shipment.return_window_ends_at,
      shipment.return_window_ends_at.toISOString()
    )
    assert.deepEqual(response.body.data.next_steps, ['record_cod_collection'])
    const ledger = await db
      .from('ledger_entries')
      .where('shop_order_id', world.shopOrder.id)
      .count('* as n')
    assert.equal(Number(ledger[0].n), 0)
    const actions = await audits(world)
    assert.deepEqual(
      actions.map((row) => row.action),
      ['shipment.ship', 'shipment.deliver']
    )
  })

  test('T-FUL-001 a failed attempt, reattempts up to three attempts, then the parcel is sent back', async ({
    assert,
  }) => {
    const { world, record } = await manualWorld()
    await record(SHIPPED)
    for (const attempt of [2, 3]) {
      const failed = await record({ event: 'delivery_failed', failure_reason: 'refused' })
      assert.equal(failed.status, 200, failed.text)
      const again = await record({ event: 'reattempt' })
      assert.equal(again.status, 200, again.text)
      assert.equal(again.body.data.shipment.status, 'shipped')
      assert.equal(again.body.data.shipment.attempt_count, attempt)
    }
    assert.equal(
      await statusOf(record({ event: 'delivery_failed', failure_reason: 'customer_unreachable' })),
      200
    )
    const fourth = await record({ event: 'reattempt' })
    assert.equal(fourth.status, 409)
    assert.equal(fourth.body.code, 'INVALID_STATE_TRANSITION')
    assert.equal(fourth.body.current_status, 'delivery_failed')
    assert.deepEqual(fourth.body.allowed_events, ['returning'])
    assert.match(fourth.body.detail, /3 delivery attempts/)
    assert.equal(Number(await pick(shipmentOf(world), 'attempt_count')), 3)

    const back = await record({ event: 'returning' })
    assert.equal(back.status, 200, back.text)
    assert.equal(await pick(shipmentOf(world), 'status'), 'returning')

    const recorded = await shipmentEvents(world)
    const failures = recorded.filter((row) => row.event === 'delivery_failed')
    assert.deepEqual(
      failures.map((row) => row.reason_code),
      ['refused', 'refused', 'customer_unreachable']
    )
    const timeline = await customerEvents(world)
    assert.deepEqual(
      timeline.map((row) => row.type),
      [
        'shipment.shipped',
        'shipment.delivery_failed',
        'shipment.reattempt',
        'shipment.delivery_failed',
        'shipment.reattempt',
        'shipment.delivery_failed',
        'shipment.returning',
      ]
    )
    assert.deepEqual(timeline[1].data, {
      from: 'shipped',
      to: 'delivery_failed',
      reason: 'refused',
      attempt: 1,
    })
    assert.deepEqual(timeline[2].data, { from: 'delivery_failed', to: 'shipped', attempt: 2 })
  })

  test(
    'T-FUL-001 a step the parcel does not allow is 409 with the steps it does, and changes nothing'
  )
    .with([
      { before: [], event: 'delivered', current: 'pending', allowed: ['packed', 'shipped'] },
      {
        before: [SHIPPED],
        event: 'returning',
        current: 'shipped',
        allowed: ['delivered', 'delivery_failed', 'shipped'],
      },
      {
        before: [SHIPPED, { event: 'delivered' }],
        event: 'delivery_failed',
        current: 'delivered',
        allowed: [],
      },
    ])
    .run(async ({ assert }, row) => {
      const { world, record } = await manualWorld()
      for (const body of row.before) assert.equal(await statusOf(record(body)), 200)
      const eventsBefore = await countOf(shipmentEvents(world))
      const response = await record(
        row.event === 'delivery_failed'
          ? { event: row.event, failure_reason: 'other' }
          : { event: row.event }
      )
      assert.equal(response.status, 409, response.text)
      assert.equal(response.body.code, 'INVALID_STATE_TRANSITION')
      assert.equal(response.body.current_status, row.current)
      assert.deepEqual(response.body.allowed_events, row.allowed)
      assert.equal(await pick(shipmentOf(world), 'status'), row.current)
      assert.lengthOf(await shipmentEvents(world), eventsBefore)
    })

  test('T-FUL-001 returned_to_origin is not recorded yet (R1-S part 6d-ii)', async ({ assert }) => {
    const { world, record } = await manualWorld()
    await record(SHIPPED)
    await record({ event: 'delivery_failed', failure_reason: 'refused' })
    await record({ event: 'returning' })
    const response = await record({
      event: 'returned_to_origin',
      items: [{ order_item_id: world.itemId, restock_quantity: 2 }],
    })
    assert.equal(response.status, 409, response.text)
    assert.equal(response.body.current_status, 'returning')
    assert.deepEqual(response.body.allowed_events, [])
    assert.equal(await pick(shipmentOf(world), 'status'), 'returning')
  })

  test('T-FUL-001 a shop order that is not accepted is 409 with its own status', async ({
    assert,
  }) => {
    const { world, record } = await manualWorld()
    await db
      .from('shop_orders')
      .where('id', world.shopOrder.id)
      .update({ status: 'awaiting_acceptance', accepted_at: null })
    const response = await record({ event: 'packed' })
    assert.equal(response.status, 409)
    assert.equal(response.body.current_status, 'awaiting_acceptance')
    assert.equal(await pick(shipmentOf(world), 'status'), 'pending')
  })

  test('T-FUL-001 the same key replays the answer and records once', async ({ assert }) => {
    const { world, record } = await manualWorld()
    const headers = withKey()
    const first = await record({ event: 'packed' }, headers)
    const again = await record({ event: 'packed' }, headers)
    assert.equal(again.status, 200)
    assert.deepEqual(again.body, first.body)
    assert.equal(again.headers.get('idempotency-replayed'), 'true')
    assert.lengthOf(await shipmentEvents(world), 1)
  })
})

test.group('T-FUL-002 shipping consumes only committed reservations', (group) => {
  useJobs(group)

  test('T-FUL-002 shipped consumes the committed units with a ship movement and lists them', async ({
    assert,
  }) => {
    const { world, record } = await manualWorld()
    const response = await record(SHIPPED)
    assert.equal(response.status, 200, response.text)
    const shipment = await shipmentOf(world)
    assert.include(shipment, {
      status: 'shipped',
      courier_name: SHIPPED.courier_name,
      tracking_number: SHIPPED.tracking_number,
      tracking_url: SHIPPED.tracking_url,
      attempt_count: 1,
    })
    assert.isNotNull(shipment.shipped_at)
    assert.equal(await pick(reservationOf(world), 'status'), 'consumed')
    const stock = await stockOf(world)
    assert.equal(Number(stock.on_hand), 3)
    assert.equal(Number(stock.reserved), 0)
    const moves = await db
      .from('inventory_movements')
      .where({ reference_type: 'shipment', reference_id: world.shipmentId })
    assert.lengthOf(moves, 1)
    assert.include(moves[0], { kind: 'ship', on_hand_delta: -2, reserved_delta: -2 })
    const items = await db.from('shipment_items').where('shipment_id', world.shipmentId)
    assert.lengthOf(items, 1)
    assert.include(items[0], { order_item_id: world.itemId, quantity: 2 })
    const timeline = await customerEvents(world)
    assert.deepEqual(timeline[0].data, {
      from: 'pending',
      to: 'shipped',
      courier_name: SHIPPED.courier_name,
      tracking_number: SHIPPED.tracking_number,
      tracking_url: SHIPPED.tracking_url,
    })
  })

  test('T-FUL-002 a reservation that is not committed is never consumed, and nothing is shipped', async ({
    assert,
  }) => {
    const { world, record } = await manualWorld()
    await db
      .from('inventory_reservations')
      .where('order_item_id', world.itemId)
      .update({ status: 'held', expires_at: db.raw(`now() + interval '1 hour'`) })
    const response = await record(SHIPPED)
    assert.equal(response.status, 409, response.text)
    assert.equal(response.body.code, 'INVALID_STATE_TRANSITION')
    assert.equal(await pick(reservationOf(world), 'status'), 'held')
    const stock = await stockOf(world)
    assert.equal(Number(stock.on_hand), 5)
    assert.equal(Number(stock.reserved), 2)
    assert.equal(await pick(shipmentOf(world), 'status'), 'pending')
    assert.lengthOf(await db.from('shipment_items').where('shipment_id', world.shipmentId), 0)
    assert.lengthOf(await shipmentEvents(world), 0)
  })
})

test.group('T-FUL-002 shipping takes the kept units only', (group) => {
  useJobs(group)

  test('T-FUL-002 a line rejected in full is skipped, and a line with units rejected ships the rest', async ({
    assert,
  }) => {
    const { world, record } = await manualWorld()
    // The world's line keeps 1 of its 2 units: one rejected, its reservation down to 1.
    await db.from('order_items').where('id', world.itemId).update({ rejected_quantity: 1 })
    await db
      .from('inventory_reservations')
      .where('order_item_id', world.itemId)
      .update({ quantity: 1 })
    await db.from('inventory_items').where('variant_id', world.variantId).update({ reserved: 1 })
    // A second line rejected in full: its reservation was released and holds nothing.
    const gone = await insertOrderLine(world.shopOrder)
    await db.from('order_items').where('id', gone.id).update({ rejected_quantity: 2 })
    await db
      .table('inventory_items')
      .insert({ variant_id: gone.variantId, shop_id: world.shopId, on_hand: 4, reserved: 0 })
    await db.table('inventory_reservations').insert({
      order_id: world.orderId,
      order_item_id: gone.id,
      shop_id: world.shopId,
      variant_id: gone.variantId,
      quantity: 2,
      status: 'released',
      resolved_at: db.raw('now()'),
    })

    const response = await record(SHIPPED)
    assert.equal(response.status, 200, response.text)
    const items = await db.from('shipment_items').where('shipment_id', world.shipmentId)
    assert.lengthOf(items, 1)
    assert.include(items[0], { order_item_id: world.itemId, quantity: 1 })
    const moves = await db
      .from('inventory_movements')
      .where({ reference_type: 'shipment', reference_id: world.shipmentId, kind: 'ship' })
    assert.lengthOf(moves, 1)
    assert.include(moves[0], { variant_id: world.variantId, on_hand_delta: -1, reserved_delta: -1 })
    const kept = await stockOf(world)
    assert.equal(Number(kept.on_hand), 4)
    assert.equal(Number(kept.reserved), 0)
    const untouched = await db
      .from('inventory_items')
      .where('variant_id', gone.variantId)
      .firstOrFail()
    assert.equal(Number(untouched.on_hand), 4)
  })
})

test.group('T-FUL-005 the tracking correction', (group) => {
  useJobs(group)

  test('T-FUL-005 shipped again while shipped replaces the tracking only, with its event and audit row', async ({
    assert,
  }) => {
    const { world, record } = await manualWorld()
    await record(SHIPPED)
    const before = await shipmentOf(world)
    const corrected = { ...SHIPPED, tracking_number: 'SJ-100299', tracking_url: null }
    const response = await record(corrected)
    assert.equal(response.status, 200, response.text)
    const after = await shipmentOf(world)
    assert.include(after, {
      status: 'shipped',
      tracking_number: 'SJ-100299',
      tracking_url: null,
      attempt_count: 1,
    })
    assert.equal(after.shipped_at.getTime(), before.shipped_at.getTime())
    assert.equal(Number(await pick(stockOf(world), 'on_hand')), 3)
    const recorded = await shipmentEvents(world)
    const last = recorded.at(-1)!
    assert.include(last, { event: 'shipped', status: 'shipped', note: 'tracking corrected' })
    assert.deepEqual(last.metadata, { tracking_corrected: true })
    const timeline = await customerEvents(world)
    assert.equal(timeline.at(-1)!.type, 'shipment.tracking_updated')
    assert.deepEqual(timeline.at(-1)!.data, {
      courier_name: SHIPPED.courier_name,
      tracking_number: 'SJ-100299',
      tracking_url: null,
    })
    const rows = await audits(world)
    assert.equal(rows.at(-1)!.action, 'shipment.update_tracking')
  })

  test('T-FUL-005 the same values change nothing', async ({ assert }) => {
    const { world, record } = await manualWorld()
    await record(SHIPPED)
    const version = Number(await pick(shopOrderOf(world), 'version'))
    const response = await record(SHIPPED)
    assert.equal(response.status, 200, response.text)
    assert.lengthOf(await shipmentEvents(world), 1)
    assert.equal(Number(await pick(shopOrderOf(world), 'version')), version)
  })

  test('T-FUL-005 after delivered the tracking is frozen', async ({ assert }) => {
    const { world, record } = await manualWorld()
    await record(SHIPPED)
    await record({ event: 'delivered' })
    const response = await record({ ...SHIPPED, tracking_number: 'SJ-999999' })
    assert.equal(response.status, 409)
    assert.equal(response.body.current_status, 'delivered')
    assert.equal(await pick(shipmentOf(world), 'tracking_number'), SHIPPED.tracking_number)
  })
})

test.group('T-FUL-004 cash recorded as collected (the refusal half)', (group) => {
  useJobs(group)

  test('T-FUL-004 while the COD payment is collected, delivery_failed is 409 and delivered is allowed', async ({
    assert,
  }) => {
    const { world, record } = await manualWorld()
    await record(SHIPPED)
    await collectCash(world)
    const failed = await record({ event: 'delivery_failed', failure_reason: 'refused' })
    assert.equal(failed.status, 409)
    assert.equal(failed.body.current_status, 'shipped')
    assert.deepEqual(failed.body.allowed_events, ['delivered', 'shipped'])
    assert.match(failed.body.detail, /Cash is recorded as collected/)
    assert.equal(await pick(shipmentOf(world), 'status'), 'shipped')
    const delivered = await record({ event: 'delivered' })
    assert.equal(delivered.status, 200, delivered.text)
    assert.deepEqual(delivered.body.data.next_steps, [])
  })

  test('T-FUL-004 while the COD payment is collected, returning is 409', async ({ assert }) => {
    const { world, record } = await manualWorld()
    await record(SHIPPED)
    await record({ event: 'delivery_failed', failure_reason: 'refused' })
    await collectCash(world)
    const response = await record({ event: 'returning' })
    assert.equal(response.status, 409)
    assert.deepEqual(response.body.allowed_events, ['reattempt'])
    assert.equal(await pick(shipmentOf(world), 'status'), 'delivery_failed')
  })
})

test.group('T-ORD-011 the dispatch rule on shipped', (group) => {
  useJobs(group)

  test(
    'T-ORD-011 an order whose verification is {verification} is not shipped, and nothing changes'
  )
    .with([{ verification: 'review_required' as const }, { verification: 'failed' as const }])
    .run(async ({ assert }, { verification }) => {
      const { world, record } = await manualWorld({ verification })
      assert.equal(await statusOf(record({ event: 'packed' })), 200)
      const response = await record(SHIPPED)
      assert.equal(response.status, 409)
      assert.match(response.body.detail, /verify/)
      assert.equal(await pick(shipmentOf(world), 'status'), 'packed')
      assert.equal(await pick(reservationOf(world), 'status'), 'committed')
    })

  test('T-ORD-011 a guest order not yet confirmed by phone is not shipped', async ({ assert }) => {
    const { world, record } = await manualWorld({ verification: 'pending', guest: true })
    const response = await record(SHIPPED)
    assert.equal(response.status, 409)
    assert.equal(
      response.body.detail,
      'Call the customer to confirm this order, and record it, before shipping it.'
    )
    // The parcel may still be packed under the hold (05 §6.3 dispatch rule).
    assert.deepEqual(response.body.allowed_events, ['packed'])
    assert.equal(await pick(shipmentOf(world), 'status'), 'pending')
  })

  test('T-ORD-011 an account order still pending verification is shipped', async ({ assert }) => {
    const { record } = await manualWorld({ verification: 'pending' })
    const response = await record(SHIPPED)
    assert.equal(response.status, 200, response.text)
  })
})

test.group('T-FUL-006 a booked parcel is the courier’s', (group) => {
  useJobs(group)

  test('T-FUL-006 the shop’s transit steps on a parcel booked with a courier are 409', async ({
    assert,
  }) => {
    const world = await courierWorld()
    const actor: Actor = {
      type: 'shop_member',
      userId: world.ownerId,
      role: `shop:${world.shopId}:owner`,
      requestId: null,
    }
    await bookCourierShipment(
      {
        shopId: world.shopId,
        shopOrderNumber: world.shopOrder.number,
        accountId: world.accountId,
        pickupAddressId: world.addressId,
        serviceCode: 'Door2Door',
        originBranchId: world.originBranchId,
        destinationBranchId: world.destinationBranchId,
      },
      { actor, idempotency: null, present: (shipment) => shipment }
    )
    const owner = await signIn(world.ownerId)
    for (const body of [SHIPPED, { event: 'delivered' }, { event: 'packed' }]) {
      const response = await send(owner, 'POST', path(world), body, withKey())
      assert.equal(response.status, 409, response.text)
      assert.equal(response.body.current_status, 'booking_requested')
      assert.deepEqual(response.body.allowed_events, [])
      assert.match(response.body.detail, /Nepal Can Move reports this parcel/)
    }
    assert.equal(await pick(shipmentOf(world), 'status'), 'booking_requested')

    // Once the courier picked it up, its transit states are the courier's too.
    await db
      .from('shipments')
      .where('id', world.shipmentId)
      .update({
        status: 'shipped',
        external_shipment_id: '900100',
        booked_at: db.raw(`now() - interval '1 hour'`),
        shipped_at: db.raw('now()'),
        attempt_count: 1,
      })
    for (const body of [
      { event: 'delivered' },
      { event: 'delivery_failed', failure_reason: 'refused' },
      SHIPPED,
    ]) {
      const response = await send(owner, 'POST', path(world), body, withKey())
      assert.equal(response.status, 409, response.text)
      assert.equal(response.body.current_status, 'shipped')
      assert.deepEqual(response.body.allowed_events, [])
      assert.match(response.body.detail, /Nepal Can Move reports this parcel/)
    }
    assert.equal(await pick(shipmentOf(world), 'status'), 'shipped')
  })
})

test.group('T-FUL-001 the shop’s note stays on the parcel’s record', (group) => {
  useJobs(group)

  const NOTE = 'Gate was locked; will try after five'

  async function noteLeaks(world: CourierWorld, body: unknown) {
    const timeline = await db.from('order_events').where('order_id', world.orderId)
    const rows = await db.from('audit_logs').where('subject_id', world.shipmentId)
    return [
      ...timeline.map((row) => JSON.stringify(row.data)),
      ...rows.map((row) => JSON.stringify(row.changes)),
      JSON.stringify(body),
    ].some((text) => text.includes(NOTE))
  }

  test('T-FUL-001 a failed delivery’s note is kept on its shipment event, and nowhere the customer reads', async ({
    assert,
  }) => {
    const { world, record } = await manualWorld()
    await record(SHIPPED)
    const response = await record({
      event: 'delivery_failed',
      failure_reason: 'customer_unreachable',
      note: NOTE,
    })
    assert.equal(response.status, 200, response.text)
    const recorded = await shipmentEvents(world)
    const failed = recorded.at(-1)!
    assert.include(failed, { event: 'delivery_failed', note: NOTE })
    assert.isFalse(await noteLeaks(world, response.body))
  })

  test('T-FUL-005 a correction’s note replaces the default one, and stays off the timeline', async ({
    assert,
  }) => {
    const { world, record } = await manualWorld()
    await record(SHIPPED)
    const response = await record({ ...SHIPPED, tracking_number: 'SJ-100299', note: NOTE })
    assert.equal(response.status, 200, response.text)
    const recorded = await shipmentEvents(world)
    assert.include(recorded.at(-1)!, { event: 'shipped', note: NOTE })
    assert.isFalse(await noteLeaks(world, response.body))
  })
})

test.group('T-SEC recordFulfillmentEvent access and input', (group) => {
  useJobs(group)

  test("T-SEC-001 another shop's order answers 404 like an unknown one", async ({ assert }) => {
    const { world } = await manualWorld()
    const other = await createOwnerShop()
    const stranger = await signIn(other.ownerId)
    const theirs = await send(
      stranger,
      'POST',
      `/api/v1/seller/shops/${other.slug}/orders/${world.shopOrder.number}/fulfillment-events`,
      { event: 'packed' },
      withKey()
    )
    assert.equal(theirs.status, 404)
    assert.equal(theirs.body.code, 'NOT_FOUND')
    assert.equal(await pick(shipmentOf(world), 'status'), 'pending')
  })

  test('T-SEC-030 a viewer gets 403 and an order_fulfiller may record', async ({ assert }) => {
    const { world } = await manualWorld()
    const viewer = await signIn(await addMember(world.shopId, 'viewer'))
    const refused = await send(viewer, 'POST', path(world), { event: 'packed' }, withKey())
    assert.equal(refused.status, 403)
    assert.equal(refused.body.code, 'FORBIDDEN')
    const fulfiller = await signIn(await addMember(world.shopId, 'order_fulfiller'))
    const done = await send(fulfiller, 'POST', path(world), { event: 'packed' }, withKey())
    assert.equal(done.status, 200, done.text)
  })

  test('T-SEC-031 a frozen shop refuses with 403 SHOP_NOT_ACTIVE', async ({ assert }) => {
    const { world, record } = await manualWorld()
    await setShopStatus(world.shopId, 'suspended', 'frozen')
    const response = await record({ event: 'packed' })
    assert.equal(response.status, 403)
    assert.equal(response.body.code, 'SHOP_NOT_ACTIVE')
  })

  test('T-SEC-003 {name} is 422 {code} on {field}, before anything is written')
    .with([
      {
        name: 'delivered_at',
        body: { event: 'delivered', delivered_at: '2026-01-01T00:00:00Z' },
        field: 'delivered_at',
        code: 'unknown_field',
      },
      {
        name: 'shipped without a courier',
        body: { event: 'shipped' },
        field: 'courier_name',
        code: 'required',
      },
      {
        name: 'an http tracking link',
        body: { ...SHIPPED, tracking_url: 'http://track.example.com.np/1' },
        field: 'tracking_url',
        code: 'https_url',
      },
      {
        name: 'delivery_failed without a reason',
        body: { event: 'delivery_failed' },
        field: 'failure_reason',
        code: 'required',
      },
      {
        name: 'a reason with packed',
        body: { event: 'packed', failure_reason: 'refused' },
        field: 'failure_reason',
        code: 'not_allowed',
      },
      {
        name: 'a courier with packed',
        body: { event: 'packed', courier_name: 'Sajilo' },
        field: 'courier_name',
        code: 'not_allowed',
      },
    ])
    .run(async ({ assert }, row) => {
      const { world, record } = await manualWorld()
      const response = await record(row.body)
      assert.equal(response.status, 422, response.text)
      const error = response.body.errors.find((item: { field: string }) => item.field === row.field)
      assert.equal(error?.code, row.code)
      assert.equal(await pick(shipmentOf(world), 'status'), 'pending')
    })

  test('T-SEC-003 the key is required', async ({ assert }) => {
    const { world, record } = await manualWorld()
    const response = await record({ event: 'packed' }, {})
    assert.equal(response.body.code, 'IDEMPOTENCY_KEY_REQUIRED')
    assert.equal(await pick(shipmentOf(world), 'status'), 'pending')
  })
})
