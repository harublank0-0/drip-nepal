import { readFile } from 'node:fs/promises'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import { encryptField } from '#modules/platform/crypto/field_encrypter'
import { bookCourierShipment } from '#modules/orders/actions/book_courier_shipment'
import { rejectShopOrder } from '#modules/orders/actions/reject_shop_order'
import { sellerShopOrderView, trackedOrder } from '#modules/orders/queries'
import {
  cancelCourierBooking,
  recordOrderVerification,
  resolveCourierBooking,
  resolveCourierEvent,
} from '#modules/orders/actions/courier_bookings'
import { storeCourierCallback } from '#modules/orders/actions/receive_courier_callback'
import { recordPhoneConfirmation } from '#modules/orders/actions/record_phone_confirmation'
import {
  bookCourierShipmentJob,
  RetryableBookingRefusal,
} from '#modules/orders/jobs/book_courier_shipment'
import { processCourierEventJob } from '#modules/orders/jobs/process_courier_event'
import { dispatchNotification } from '#modules/notifications/jobs/dispatch'
import { sendSms } from '#modules/notifications/jobs/send_sms'
import { sendCodOutcomeReminder } from '#modules/orders/jobs/cod_outcome_reminder'
import { recordCodCollection } from '#modules/orders/actions/record_cod_collection'
import { sweepCourierBookings, sweepCourierEvents } from '#modules/orders/jobs/courier_schedules'
import { requestCourierCancellationJob } from '#modules/orders/jobs/request_courier_cancellation'
import type { CourierCancellationOutcome } from '#modules/logistics/providers/courier_provider'
import type { Actor } from '#modules/platform/actor'
import { JOB_SCHEMA, type JobEnvelope, type JobPayloads } from '#modules/platform/jobs'
import { setSetting } from '#tests/support/checkout'
import {
  courierWorld,
  fakeCourier,
  insertNcmAccount,
  NCM_TOKEN,
  NO_RETURN,
  notOwnShop,
  reading,
  RECIPIENT,
  type CourierWorld,
  type FakeCourier,
} from '#tests/support/courier'
import { FIRST_TRY, LAST_TRY, queued, useJobBoss } from '#tests/support/jobs'
import { captureLogs } from '#tests/support/logs'
import { inProductionMode, onStaging } from '#tests/support/production'
import { refused } from '#tests/support/schema_rows'
import { captureTexts } from '#tests/support/sms'

/*
 * The courier path end to end on the job level (docs/05 §6.3, docs/04a
 * §9.13–§9.14; M6), from a verified COD order through booking, pickup and
 * delivery, with the courier scripted (nothing leaves the process):
 * T-FUL-006 (the courier path state table), T-ORD-011 (the dispatch rule),
 * T-FUL-111 (an unknown outcome is never resent; a late success), T-FUL-108
 * (replay, the return check, the two-step return) and T-FUL-110 (a repeated
 * callback adds nothing), and the customer's texts of the courier's steps
 * (T-NOT-010, T-NOT-012). The concurrency halves of T-FUL-110 and T-FUL-111
 * are in tests/concurrency/orders/courier_races.spec.ts.
 */

const vendor = (world: CourierWorld): Actor => ({
  type: 'shop_member',
  userId: world.ownerId,
  role: `shop:${world.shopId}:owner`,
  requestId: null,
})
const staff = (userId: string): Actor => ({
  type: 'platform_staff',
  userId,
  role: 'platform:support_agent',
  requestId: null,
})

async function book(
  world: CourierWorld,
  overrides: Partial<Parameters<typeof bookCourierShipment>[0]> = {}
) {
  return bookCourierShipment(
    {
      shopId: world.shopId,
      shopOrderNumber: world.shopOrder.number,
      accountId: world.accountId,
      pickupAddressId: world.addressId,
      serviceCode: 'Door2Door',
      originBranchId: world.originBranchId,
      destinationBranchId: world.destinationBranchId,
      ...overrides,
    },
    { actor: vendor(world), idempotency: null, present: (shipment) => shipment }
  )
}

// A column of a row read asynchronously (lint: no member access on an await expression).
async function pick<T extends Record<string, unknown>>(row: Promise<T>, column: string) {
  const value = await row
  return value[column] as unknown
}

const shipment = (id: string) => db.from('shipments').where('id', id).first()

// The `shipment_events` rows the customer's `shipment.updated` emails were queued for.
async function customerSteps(world: CourierWorld) {
  const jobs = await queued<{ event: string; shop_order_id?: string; shipment_event_id?: string }>(
    'notifications.dispatch'
  )
  return jobs
    .map((job) => job.data)
    .filter(
      (data) => data.event === 'shipment.updated' && data.shop_order_id === world.shopOrder.id
    )
    .map((data) => data.shipment_event_id)
}

// The parcel's steps on the order's timeline, which the customer's and the shop's pages read.
async function timeline(world: CourierWorld) {
  const rows = await db
    .from('order_events')
    .where('shop_order_id', world.shopOrder.id)
    .whereLike('type', 'shipment.%')
    .orderBy('created_at')
    .orderBy('id')
  return rows.map(({ type, visibility, data, actor_type: actor }) => ({
    type,
    visibility,
    data,
    actor,
  }))
}

const liveShipment = (world: CourierWorld) =>
  db
    .from('shipments')
    .where('shop_order_id', world.shopOrder.id)
    .whereNot('status', 'cancelled')
    .first()

async function runBookingJob(world: CourierWorld, attempt = FIRST_TRY) {
  const live = await liveShipment(world)
  return bookCourierShipmentJob({ shipment_id: live.id, shop_id: world.shopId }, attempt)
}

async function bookedWorld(courier: FakeCourier, options: Parameters<typeof courierWorld>[0] = {}) {
  const world = await courierWorld(options)
  await book(world)
  await runBookingJob(world)
  const booked = await shipment(world.shipmentId)
  return { world, externalId: booked.external_shipment_id as string, courier }
}

async function deliverCallback(world: CourierWorld, externalId: string, event: string) {
  return storeCourierCallback({
    providerCode: 'ncm',
    accountId: world.accountId,
    accountStatus: 'active',
    rawBody: JSON.stringify({
      event,
      order_id: Number(externalId),
      status: event,
      timestamp: new Date().toISOString(),
    }),
    requestId: null,
  })
}

async function processLatest(world: CourierWorld, attempt = FIRST_TRY) {
  const jobs = await queued<{ courier_event_id: string | null }>('orders.process_courier_event')
  const job = jobs[jobs.length - 1]
  return processCourierEventJob(
    {
      shipment_id: world.shipmentId,
      shop_id: world.shopId,
      courier_event_id: job?.data.courier_event_id ?? null,
    },
    attempt
  )
}

test.group('T-FUL-006 courier path: a verified COD order from booking to delivery', (group) => {
  let courier: FakeCourier
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    courier = fakeCourier()
    return () => courier.restore()
  })

  test('T-FUL-006 booking fixes the terms, lists the kept units and sends the job (AC-J12-18)', async ({
    assert,
  }) => {
    const world = await courierWorld()
    const result = await book(world)
    const row = await shipment(world.shipmentId)
    assert.equal(result.body.status, 'booking_requested')
    assert.equal(row.merchant_reference, `${world.shopOrder.number}-S1`)
    assert.equal(Number(row.cod_amount_minor), 110000, 'the COD payment amount')
    assert.equal(row.logistics_account_id, world.accountId)
    assert.equal(row.pickup_address_id, world.addressId)
    assert.equal(row.origin_branch_id, world.originBranchId)
    assert.equal(row.courier_name, 'Nepal Can Move')
    const items = await db.from('shipment_items').where('shipment_id', world.shipmentId)
    assert.deepEqual(
      items.map((item) => [item.order_item_id, item.quantity]),
      [[world.itemId, 2]]
    )
    const reservation = await db
      .from('inventory_reservations')
      .where('order_item_id', world.itemId)
      .first()
    assert.equal(reservation.status, 'committed', 'booking does not touch stock')
    assert.lengthOf(await queued('orders.book_courier_shipment'), 1)
  })

  test('T-ORD-003 a booking after some units were rejected carries the rest and its cash, and no unit can be rejected while it is open', async ({
    assert,
  }) => {
    const world = await courierWorld()
    const rejectOne = () =>
      rejectShopOrder(
        {
          shopId: world.shopId,
          shopOrderNumber: world.shopOrder.number,
          items: [{ orderItemId: world.itemId, quantity: 1 }],
          reason: 'out_of_stock',
          note: null,
        },
        { actor: vendor(world), idempotency: null, present: (outcome) => outcome }
      )
    await rejectOne()
    await book(world)
    const row = await shipment(world.shipmentId)
    // One of two units of 50000 came off; the delivery fee of 10000 stays.
    assert.equal(Number(row.cod_amount_minor), 60000)
    const items = await db.from('shipment_items').where('shipment_id', world.shipmentId)
    assert.deepEqual(
      items.map((item) => [item.order_item_id, item.quantity]),
      [[world.itemId, 1]]
    )
    const refusal = await rejectOne().then(
      () => null,
      (error: { problemCode?: string }) => error.problemCode
    )
    assert.equal(refusal, 'INVALID_STATE_TRANSITION')
    const line = await db.from('order_items').where('id', world.itemId).first()
    assert.equal(line.rejected_quantity, 1)
  })

  test('T-FUL-006 the courier confirms, picks up and delivers; stock is consumed once (AC-J13-16)', async ({
    assert,
  }) => {
    const { world, externalId } = await bookedWorld(courier)
    const booked = await shipment(world.shipmentId)
    assert.equal(booked.status, 'booked')
    assert.match(externalId, /^\d+$/)
    const call = courier.calls.find((c) => c.method === 'book')!
    assert.equal(call.token, NCM_TOKEN, 'the worker decrypted the account credentials')
    const request = call.args as {
      merchantReference: string
      recipient: Record<string, string>
      codAmountMinor: number
    }
    assert.equal(request.merchantReference, `${world.shopOrder.number}-S1`)
    assert.equal(request.recipient.name, RECIPIENT.name)
    assert.equal(request.recipient.phone, RECIPIENT.phone)
    assert.include(request.recipient.address, RECIPIENT.area)
    assert.equal(request.codAmountMinor, 110000)
    assert.isNull((call.args as { instructions: string | null }).instructions)

    courier.script.history.set(externalId, [
      reading(externalId, 'Pickup Order Created', 40),
      reading(externalId, 'Pickup Complete', 30),
      reading(externalId, 'Dispatched to POKHARA', 20),
      reading(externalId, 'Sent for Delivery', 10),
      reading(externalId, 'Delivered', 5),
    ])
    courier.script.detail.set(externalId, { externalShipmentId: externalId, ...NO_RETURN })
    const stored = await deliverCallback(world, externalId, 'delivery_completed')
    assert.equal(stored.stored, 1)
    assert.equal(await processLatest(world), 'replayed')

    const delivered = await shipment(world.shipmentId)
    assert.equal(delivered.status, 'delivered')
    assert.isNotNull(delivered.shipped_at)
    assert.isNotNull(delivered.return_window_ends_at)
    const events = await db
      .from('shipment_events')
      .where('shipment_id', world.shipmentId)
      .orderBy('id')
    assert.deepEqual(
      events.map((e) => `${e.event}:${e.actor_type}`),
      [
        'booking_requested:shop_member',
        'booked:system',
        'picked_up:provider',
        'out_for_delivery:provider',
        'delivered:provider',
      ]
    )
    assert.isTrue(
      events
        .filter((e) => e.actor_type === 'provider')
        .every((e) => e.raw_status && e.provider_event_key)
    )
    const stock = await db.from('inventory_items').where('variant_id', world.variantId).first()
    assert.deepEqual([stock.on_hand, stock.reserved], [3, 0])
    const reservation = await db
      .from('inventory_reservations')
      .where('order_item_id', world.itemId)
      .first()
    assert.equal(reservation.status, 'consumed')
    const movements = await db
      .from('inventory_movements')
      .where({ reference_id: world.shipmentId, kind: 'ship' })
    assert.lengthOf(movements, 1)
    const trigger = await db
      .from('courier_events')
      .where({ shipment_id: world.shipmentId, source: 'callback' })
      .first()
    assert.equal(trigger.processing_status, 'looked_up')
    // The run applied pickup, out for delivery and delivery at once: the customer is emailed of
    // the last step only, not of each (T-NOT-004; R1-S part 6d-iii; AC-FR-NOT-002-3).
    assert.deepEqual(
      await customerSteps(world),
      events.filter((e) => e.event === 'delivered').map((e) => e.id)
    )
  })

  test('T-FUL-006 every step the courier reports is on the timeline of the customer and of the shop', async ({
    assert,
  }) => {
    const { world, externalId } = await bookedWorld(courier)
    const pickup = reading(externalId, 'Pickup Complete', 30)
    const outAt = reading(externalId, 'Sent for Delivery', 10)
    courier.script.history.set(externalId, [pickup, outAt])
    await deliverCallback(world, externalId, 'pickup_completed')
    await processLatest(world)
    courier.script.history.set(externalId, [
      pickup,
      outAt,
      reading(externalId, 'Delivered', 5),
      // The courier repeats itself: nothing is said twice.
      reading(externalId, 'Delivered', 4),
    ])
    courier.script.detail.set(externalId, { externalShipmentId: externalId, ...NO_RETURN })
    await processLatest(world)

    const visibility = 'customer'
    assert.deepEqual(await timeline(world), [
      {
        type: 'shipment.booked',
        visibility,
        data: { from: 'booking_requested', to: 'booked' },
        actor: 'system',
      },
      {
        type: 'shipment.shipped',
        visibility,
        data: {
          from: 'booked',
          to: 'shipped',
          courier_name: 'Nepal Can Move',
          tracking_number: externalId,
          tracking_url: null,
        },
        actor: 'provider',
      },
      {
        type: 'shipment.out_for_delivery',
        visibility,
        data: { from: 'shipped', to: 'out_for_delivery', attempt: 1 },
        actor: 'provider',
      },
      {
        type: 'shipment.delivered',
        visibility,
        data: { from: 'out_for_delivery', to: 'delivered' },
        actor: 'provider',
      },
    ])

    // Both pages list them.
    const steps = [
      'shipment.booked',
      'shipment.shipped',
      'shipment.out_for_delivery',
      'shipment.delivered',
    ]
    const order = await db.from('orders').where('id', world.shopOrder.orderId).firstOrFail()
    const tracked = await trackedOrder(order.number, { customerUserId: order.customer_user_id })
    const seen = tracked!.events.map((event) => event.type)
    assert.includeOrderedMembers(seen, steps)
    const seller = await sellerShopOrderView(world.shopId, world.shopOrder.number)
    assert.includeOrderedMembers(
      seller!.events.map((event) => event.type),
      steps
    )
  })

  test('T-FUL-110 the same callback twice stores one row, sends one job and moves nothing again', async ({
    assert,
  }) => {
    const { world, externalId } = await bookedWorld(courier)
    courier.script.history.set(externalId, [reading(externalId, 'Pickup Complete', 10)])
    await deliverCallback(world, externalId, 'pickup_completed')
    await processLatest(world)
    const again = await deliverCallback(world, externalId, 'pickup_completed')
    assert.deepEqual([again.stored, again.duplicates], [0, 1])
    assert.lengthOf(
      await db.from('courier_events').where({ shipment_id: world.shipmentId, source: 'callback' }),
      1
    )
    assert.lengthOf(await queued('orders.process_courier_event'), 1)
    // A replay of the same history applies nothing new.
    await processLatest(world)
    const pickups = await db
      .from('shipment_events')
      .where({ shipment_id: world.shipmentId, event: 'picked_up' })
    assert.lengthOf(pickups, 1)
    assert.deepEqual(await customerSteps(world), [pickups[0].id])
    const movements = await db
      .from('inventory_movements')
      .where({ reference_id: world.shipmentId, kind: 'ship' })
    assert.lengthOf(movements, 1)
  })

  test("T-ORD-111 a booking's delivery note carries the map link of the order's pin", async ({
    assert,
  }) => {
    const world = await courierWorld()
    const sealed = encryptField(
      JSON.stringify({ latitude: 27.715412, longitude: 85.312178, accuracy_m: 14 }),
      'orders.shipping_address.location_pin_enc'
    )
    await db.rawQuery(
      `UPDATE orders SET shipping_address = jsonb_set(shipping_address, '{location_pin_enc}', to_jsonb(?::text)) WHERE id = ?`,
      [sealed, world.shopOrder.orderId]
    )
    await book(world)
    await runBookingJob(world)
    const request = courier.calls.find((c) => c.method === 'book')!.args as {
      instructions: string | null
    }
    assert.equal(
      request.instructions,
      'Map: https://www.google.com/maps/search/?api=1&query=27.715412,85.312178'
    )
  })

  test('T-ORD-111 a rough pin says how rough it is, within the 100 characters of the note', async ({
    assert,
  }) => {
    const world = await courierWorld()
    const sealed = encryptField(
      JSON.stringify({ latitude: 27.715412, longitude: 85.312178, accuracy_m: 100000 }),
      'orders.shipping_address.location_pin_enc'
    )
    await db.rawQuery(
      `UPDATE orders SET shipping_address = jsonb_set(shipping_address, '{location_pin_enc}', to_jsonb(?::text)) WHERE id = ?`,
      [sealed, world.shopOrder.orderId]
    )
    await book(world)
    await runBookingJob(world)
    const request = courier.calls.find((c) => c.method === 'book')!.args as {
      instructions: string
    }
    assert.equal(
      request.instructions,
      'Map (within about 100000 m): https://www.google.com/maps/search/?api=1&query=27.715412,85.312178'
    )
    assert.isAtMost(request.instructions.length, 100)
  })

  test("T-ORD-111 a searched pin names the place in the note, cut to fit the courier's 100 characters", async ({
    assert,
  }) => {
    const world = await courierWorld()
    const sealed = encryptField(
      JSON.stringify({
        latitude: 27.715412,
        longitude: 85.312178,
        accuracy_m: 0,
        near: 'Bhatbhateni Super Store, Maharajgunj, Kathmandu',
      }),
      'orders.shipping_address.location_pin_enc'
    )
    await db.rawQuery(
      `UPDATE orders SET shipping_address = jsonb_set(shipping_address, '{location_pin_enc}', to_jsonb(?::text)) WHERE id = ?`,
      [sealed, world.shopOrder.orderId]
    )
    await book(world)
    await runBookingJob(world)
    const { instructions } = courier.calls.find((c) => c.method === 'book')!.args as {
      instructions: string
    }
    assert.equal(
      instructions,
      'Near Bhatbhateni Super Store: https://www.google.com/maps/search/?api=1&query=27.715412,85.312178'
    )
    assert.isAtMost(instructions.length, 100)
  })

  test('T-FUL-006 a refusal is booking_failed; the vendor cancels and books again under -S2 (AC-J12-20)', async ({
    assert,
  }) => {
    const world = await courierWorld()
    courier.script.book.push({
      outcome: 'refused',
      error: { code: 'invalid_phone', httpStatus: 400, fields: ['phone'], retryable: false },
    })
    await book(world)
    assert.equal(await runBookingJob(world), 'booking_failed')
    const attempt = await db
      .from('shipment_booking_attempts')
      .where('shipment_id', world.shipmentId)
      .first()
    assert.deepEqual(
      [attempt.outcome, attempt.error_code, attempt.error_fields],
      ['refused', 'invalid_phone', 'phone']
    )
    // The seller's order page says why (AC-J12-20; R1-S part 6c-ii): the code and the fields.
    const failed = await sellerShopOrderView(world.shopId, world.shopOrder.number)
    assert.deepEqual(failed?.shipment?.bookingFailure, { code: 'invalid_phone', fields: ['phone'] })
    await cancelCourierBooking(
      { shopId: world.shopId, shopOrderNumber: world.shopOrder.number, reason: null },
      { actor: vendor(world), idempotency: null, present: (s) => s }
    )
    assert.equal(await pick(shipment(world.shipmentId), 'status'), 'cancelled')
    const fresh = await liveShipment(world)
    assert.equal(fresh.status, 'pending')
    // The new parcel carries no failure of the old one.
    const reopened = await sellerShopOrderView(world.shopId, world.shopOrder.number)
    assert.isNull(reopened?.shipment?.bookingFailure)
    await book(world)
    assert.equal(
      await pick(liveShipment(world), 'merchant_reference'),
      `${world.shopOrder.number}-S2`
    )
  })

  test('T-FUL-006 a retryable refusal retries under the same reference, and the last try fails the booking', async ({
    assert,
  }) => {
    const world = await courierWorld()
    const busy = {
      outcome: 'refused' as const,
      error: { code: 'rate_limited' as const, httpStatus: 429, fields: [], retryable: true },
    }
    courier.script.book.push(busy, busy)
    await book(world)
    await assert.rejects(
      () => runBookingJob(world),
      RetryableBookingRefusal as unknown as ErrorConstructor
    )
    assert.equal(await pick(shipment(world.shipmentId), 'status'), 'booking_requested')
    assert.equal(await runBookingJob(world, LAST_TRY), 'booking_failed')
    const attempts = await db
      .from('shipment_booking_attempts')
      .where('shipment_id', world.shipmentId)
      .orderBy('attempt_no')
    assert.deepEqual(
      attempts.map((a) => [a.attempt_no, a.outcome]),
      [
        [1, 'refused'],
        [2, 'refused'],
      ]
    )
    const references = courier.calls
      .filter((c) => c.method === 'book')
      .map((c) => (c.args as { merchantReference: string }).merchantReference)
    assert.deepEqual(references, [`${world.shopOrder.number}-S1`, `${world.shopOrder.number}-S1`])
  })
})

test.group('T-FUL-006 an account or a shop that cannot book', (group) => {
  let courier: FakeCourier
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    courier = fakeCourier()
    return () => courier.restore()
  })

  async function refusedBooking(world: CourierWorld, run = () => book(world)) {
    const error = await run().then(
      () => null,
      (e) => e
    )
    const row = await shipment(world.shipmentId)
    const jobs = await queued('orders.book_courier_shipment')
    return {
      code: error?.problemCode,
      reason: error?.options?.errors?.[0]?.code,
      status: row.status,
      jobs: jobs.length,
    }
  }

  test('T-FUL-006 in production a sandbox account books no parcel, and a production one does', async ({
    assert,
  }) => {
    const world = await courierWorld()
    const got = await refusedBooking(world, () => inProductionMode(() => book(world)))
    assert.deepEqual(got, {
      code: 'VALIDATION_FAILED',
      reason: 'sandbox_account',
      status: 'pending',
      jobs: 0,
    })
    const live = await insertNcmAccount(world.shopId, { environment: 'production' })
    const booked = await inProductionMode(() => book(world, { accountId: live }))
    assert.equal(booked.body.status, 'booking_requested')
  })

  test('T-FUL-006 staging books on a sandbox account, which is the courier’s demo host', async ({
    assert,
  }) => {
    const world = await courierWorld()
    const booked = await onStaging(() => book(world))
    assert.equal(booked.body.status, 'booking_requested')
  })

  test('T-FUL-006 a shop whose courier booking staff switched off gets 409, until it is on again', async ({
    assert,
  }) => {
    const world = await courierWorld()
    const settings = db.from('shop_logistics_settings').where('shop_id', world.shopId)
    await settings.clone().update({ is_enabled: false })
    assert.deepEqual(await refusedBooking(world), {
      code: 'INVALID_STATE_TRANSITION',
      reason: undefined,
      status: 'pending',
      jobs: 0,
    })
    await settings.clone().update({ is_enabled: true })
    const booked = await book(world)
    assert.equal(booked.body.status, 'booking_requested')
  })
})

test.group('T-ORD-011 the dispatch rule (OD-57)', (group) => {
  let courier: FakeCourier
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    courier = fakeCourier()
    return () => courier.restore()
  })

  test(
    'T-ORD-011 booking an order whose verification is {verification} answers 409 and changes nothing (AC-J12-21)'
  )
    .with([{ verification: 'review_required' as const }, { verification: 'failed' as const }])
    .run(async ({ assert }, { verification }) => {
      const world = await courierWorld({ verification })
      const error = await book(world).then(
        () => null,
        (e) => e
      )
      assert.equal(error?.problemCode, 'INVALID_STATE_TRANSITION')
      assert.equal(await pick(shipment(world.shipmentId), 'status'), 'pending')
      assert.lengthOf(await db.from('shipment_items').where('shipment_id', world.shipmentId), 0)
      assert.lengthOf(await queued('orders.book_courier_shipment'), 0)
    })

  test('T-ORD-011 an account order still pending verification is dispatched normally', async ({
    assert,
  }) => {
    const world = await courierWorld({ verification: 'pending' })
    const result = await book(world)
    assert.equal(result.body.status, 'booking_requested')
  })

  test('T-ORD-011 a guest order the shop has not confirmed by phone answers 409 and changes nothing (R1-S part 6b-ii)', async ({
    assert,
  }) => {
    const world = await courierWorld({ verification: 'pending', guest: true })
    const error = await book(world).then(
      () => null,
      (e) => e
    )
    assert.equal(error?.problemCode, 'INVALID_STATE_TRANSITION')
    assert.equal(error?.options.extensions.current_status, 'pending')
    assert.match(error?.options.detail, /confirm this order/)
    assert.equal(await pick(shipment(world.shipmentId), 'status'), 'pending')
    assert.lengthOf(await db.from('shipment_items').where('shipment_id', world.shipmentId), 0)
    assert.lengthOf(await queued('orders.book_courier_shipment'), 0)
  })

  test('T-ORD-011 a guest order is booked once the shop records its phone confirmation (R1-S part 6b-ii)', async ({
    assert,
  }) => {
    const world = await courierWorld({ verification: 'pending', guest: true })
    await recordPhoneConfirmation(
      { shopId: world.shopId, shopOrderNumber: world.shopOrder.number },
      { actor: vendor(world), idempotency: null, present: (outcome) => outcome }
    )
    const result = await book(world)
    assert.equal(result.body.status, 'booking_requested')
  })

  test('T-ORD-011 a guest order staff verified another way is booked (R1-S part 6b-ii)', async ({
    assert,
  }) => {
    const world = await courierWorld({ verification: 'verified', guest: true })
    const result = await book(world)
    assert.equal(result.body.status, 'booking_requested')
  })
})

test.group('T-FUL-111 an unknown booking outcome is never sent again by itself', (group) => {
  let courier: FakeCourier
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    courier = fakeCourier()
    return () => courier.restore()
  })

  test('T-FUL-111 a lost answer moves the shipment to needs_reconciliation; a rerun calls nothing; staff resolve it', async ({
    assert,
  }) => {
    const world = await courierWorld()
    courier.script.book.push({
      outcome: 'unknown',
      error: { code: 'timeout', httpStatus: null, fields: [], retryable: false },
    })
    await book(world)
    assert.equal(await runBookingJob(world), 'needs_reconciliation')
    assert.equal(await runBookingJob(world), 'not_waiting')
    assert.lengthOf(
      courier.calls.filter((c) => c.method === 'book'),
      1,
      'one courier call only'
    )
    const attempt = await db
      .from('shipment_booking_attempts')
      .where('shipment_id', world.shipmentId)
      .first()
    assert.equal(attempt.outcome, 'unknown')

    const staffUser = await db
      .table('users')
      .insert({ email: `staff-${Date.now()}@example.com`, full_name: 'Staff', password_hash: 'x' })
      .returning('id')
    await resolveCourierBooking(
      {
        shopOrderNumber: world.shopOrder.number,
        outcome: 'booked',
        externalShipmentId: '9001',
        note: 'Found on the NCM portal',
      },
      { actor: staff(staffUser[0].id), ownShop: notOwnShop, idempotency: null, present: (s) => s }
    )
    const resolved = await shipment(world.shipmentId)
    assert.deepEqual([resolved.status, resolved.external_shipment_id], ['booked', '9001'])
    assert.deepEqual(await timeline(world), [
      {
        type: 'shipment.booked',
        visibility: 'customer',
        data: { from: 'needs_reconciliation', to: 'booked' },
        actor: 'platform_staff',
      },
    ])
  })

  test('T-FUL-006 a booking staff fail after an unknown outcome is not shown as a courier refusal (R1-S part 6c-ii)', async ({
    assert,
  }) => {
    const world = await courierWorld()
    courier.script.book.push({
      outcome: 'unknown',
      error: { code: 'timeout', httpStatus: null, fields: [], retryable: false },
    })
    await book(world)
    assert.equal(await runBookingJob(world), 'needs_reconciliation')
    const staffUser = await db
      .table('users')
      .insert({ email: `staff-${Date.now()}@example.com`, full_name: 'Staff', password_hash: 'x' })
      .returning('id')
    await resolveCourierBooking(
      {
        shopOrderNumber: world.shopOrder.number,
        outcome: 'booking_failed',
        externalShipmentId: null,
        note: 'Not on the NCM portal',
      },
      { actor: staff(staffUser[0].id), ownShop: notOwnShop, idempotency: null, present: (s) => s }
    )
    assert.equal(await pick(shipment(world.shipmentId), 'status'), 'booking_failed')
    // The newest attempt was not a refusal: no courier reason (AC-J12-20 says what happened).
    const view = await sellerShopOrderView(world.shopId, world.shopOrder.number)
    assert.deepEqual(view?.shipment?.bookingFailure, { code: null, fields: [] })
  })

  test('T-FUL-111 a late success after the sweeper gave up books the shipment and upgrades the attempt', async ({
    assert,
  }) => {
    const world = await courierWorld()
    courier.script.book.push(async () => {
      // The worker hangs past the timeout: the sweeper marks its claim unknown meanwhile.
      // Inside the test's transaction now() does not move, so the sweeper is told any claim is stale.
      await sweepCourierBookings(null, -1)
      return { outcome: 'succeeded', externalShipmentId: '9002' }
    })
    await book(world)
    await runBookingJob(world)
    const row = await shipment(world.shipmentId)
    assert.deepEqual([row.status, row.external_shipment_id], ['booked', '9002'])
    const attempt = await db
      .from('shipment_booking_attempts')
      .where('shipment_id', world.shipmentId)
      .first()
    assert.deepEqual([attempt.outcome, attempt.external_shipment_id], ['succeeded', '9002'])
    const events = await db
      .from('shipment_events')
      .where('shipment_id', world.shipmentId)
      .orderBy('id')
    assert.deepEqual(
      events.map((e) => e.event),
      ['booking_requested', 'needs_reconciliation', 'booked']
    )
  })

  test('T-FUL-111 a vendor cancellation of a booked parcel is a request until staff record it', async ({
    assert,
  }) => {
    const { world } = await bookedWorld(courier)
    await cancelCourierBooking(
      { shopId: world.shopId, shopOrderNumber: world.shopOrder.number, reason: 'Customer moved' },
      { actor: vendor(world), idempotency: null, present: (s) => s }
    )
    const requested = await shipment(world.shipmentId)
    assert.deepEqual([requested.status, requested.cancel_requested_by], ['booked', 'vendor'])
    // The seller's order page shows the request and the reference the courier got (6c-ii).
    const view = await sellerShopOrderView(world.shopId, world.shopOrder.number)
    assert.isNotNull(view?.shipment?.cancelRequestedAt)
    assert.equal(view?.shipment?.merchantReference, `${world.shopOrder.number}-S1`)
    assert.isNull(view?.shipment?.bookingFailure)
    const second = await cancelCourierBooking(
      { shopId: world.shopId, shopOrderNumber: world.shopOrder.number, reason: null },
      { actor: vendor(world), idempotency: null, present: (s) => s }
    ).then(
      () => null,
      (e) => e
    )
    assert.equal(second?.problemCode, 'INVALID_STATE_TRANSITION')
    const staffUser = await db
      .table('users')
      .insert({ email: `staff-${Date.now()}@example.com`, full_name: 'Staff', password_hash: 'x' })
      .returning('id')
    await resolveCourierBooking(
      {
        shopOrderNumber: world.shopOrder.number,
        outcome: 'cancelled',
        externalShipmentId: null,
        note: 'Cancelled by NCM support',
      },
      { actor: staff(staffUser[0].id), ownShop: notOwnShop, idempotency: null, present: (s) => s }
    )
    assert.equal(await pick(shipment(world.shipmentId), 'status'), 'cancelled')
    assert.equal(await pick(liveShipment(world), 'status'), 'pending')
    const shopOrder = await db.from('shop_orders').where('id', world.shopOrder.id).first()
    assert.equal(shopOrder.status, 'accepted', 'a vendor request does not end the shop order')
  })
})

test.group('T-FUL-108 replay, the return check and holds', (group) => {
  let courier: FakeCourier
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    courier = fakeCourier()
    return () => courier.restore()
  })

  test('T-FUL-108 a return marked in transit applies delivery_failed then returning with #1 and #2 keys', async ({
    assert,
  }) => {
    const { world, externalId } = await bookedWorld(courier)
    courier.script.history.set(externalId, [
      reading(externalId, 'Pickup Complete', 20),
      reading(externalId, 'Order Marked Return', 10),
    ])
    await deliverCallback(world, externalId, 'order_marked_rtv')
    await processLatest(world)
    assert.equal(await pick(shipment(world.shipmentId), 'status'), 'returning')
    const rows = await db
      .from('shipment_events')
      .where('shipment_id', world.shipmentId)
      .whereNotNull('provider_event_key')
      .orderBy('id')
    const keys = rows.map((e) => `${e.event}:${String(e.provider_event_key).slice(-2)}`)
    assert.deepEqual(keys.slice(1), ['delivery_failed:#1', 'returning:#2'])
    // One email for the run, the send-back: not also "we couldn't deliver, arrange another try"
    // (T-NOT-004; AC-FR-NOT-002-3).
    const returning = rows.find((e) => e.event === 'returning')
    assert.deepEqual(await customerSteps(world), [returning.id])
    const told = await timeline(world)
    assert.deepEqual(
      told.slice(2).map(({ type, data }) => ({ type, data })),
      [
        {
          type: 'shipment.delivery_failed',
          data: { from: 'shipped', to: 'delivery_failed', reason: 'other', attempt: 1 },
        },
        { type: 'shipment.returning', data: { from: 'delivery_failed', to: 'returning' } },
      ]
    )
  })

  test('T-FUL-108 a Delivered with the return flag is the end of a return, not a delivery', async ({
    assert,
  }) => {
    const { world, externalId } = await bookedWorld(courier)
    courier.script.history.set(externalId, [
      reading(externalId, 'Pickup Complete', 20),
      reading(externalId, 'Delivered', 10),
    ])
    courier.script.detail.set(externalId, {
      externalShipmentId: externalId,
      ...NO_RETURN,
      returnedToVendor: true,
    })
    await deliverCallback(world, externalId, 'delivery_completed')
    await processLatest(world)
    const row = await shipment(world.shipmentId)
    assert.equal(row.status, 'returning')
    assert.isNull(row.delivered_at, 'no return window, no delivery')
  })

  test('T-FUL-108 a Delivered after a return stage is the end of a return, also when the courier leaves the flag out', async ({
    assert,
  }) => {
    const { world, externalId } = await bookedWorld(courier)
    courier.script.history.set(externalId, [
      reading(externalId, 'Pickup Complete', 30),
      reading(externalId, 'RTV Delivered', 20),
      reading(externalId, 'Delivered', 10),
    ])
    courier.script.detail.set(externalId, {
      externalShipmentId: externalId,
      ...NO_RETURN,
      returnedToVendor: null,
    })
    await deliverCallback(world, externalId, 'delivery_completed')
    await processLatest(world)
    const row = await shipment(world.shipmentId)
    assert.equal(row.status, 'returning')
    assert.isNull(row.delivered_at)
    assert.isNull(row.return_window_ends_at)
  })

  test('T-FUL-108 an unreadable detail keeps the delivery open; after the retries staff are alerted once, and a later sweep applies it', async ({
    assert,
  }) => {
    const { world, externalId } = await bookedWorld(courier)
    courier.script.history.set(externalId, [
      reading(externalId, 'Pickup Complete', 20),
      reading(externalId, 'Delivered', 10),
    ])
    courier.script.detailFails = 2
    await deliverCallback(world, externalId, 'delivery_completed')
    await assert.rejects(() => processLatest(world))
    assert.equal(
      await pick(shipment(world.shipmentId), 'status'),
      'shipped',
      'the pickup before it is applied'
    )
    const delivery = () =>
      db
        .from('courier_events')
        .where({ shipment_id: world.shipmentId, source: 'history', raw_status: 'Delivered' })
        .select('processing_status', 'hold_reason', 'error')
        .first()
    const lastTry = await captureLogs(async () => {
      assert.equal(await processLatest(world, LAST_TRY), 'return_check_failed')
    })
    const alertsIn = (lines: typeof lastTry) =>
      lines.filter((line) => line.fields.alert === 'courier.return_check_failed')
    assert.lengthOf(alertsIn(lastTry), 1)
    assert.equal(alertsIn(lastTry)[0].fields.shipment_id, world.shipmentId)
    const failed = { processing_status: 'failed', hold_reason: null, error: 'return_check_failed' }
    assert.deepEqual(await delivery(), failed)
    assert.equal(await pick(shipment(world.shipmentId), 'status'), 'shipped')

    // Still unreadable: a later run asks once, is not retried and does not alert again, so a
    // parcel that waits long costs the courier's daily reads little.
    courier.script.detailFails = 1
    const details = () => courier.calls.filter((call) => call.method === 'getParcel').length
    const before = details()
    const again = await captureLogs(async () => {
      assert.equal(await processLatest(world), 'return_check_failed')
    })
    assert.equal(details() - before, 1)
    assert.lengthOf(alertsIn(again), 0)
    assert.deepEqual(await delivery(), failed)

    // Readable again: the sweeper sends the job, and the delivery is recorded.
    courier.script.detail.set(externalId, { externalShipmentId: externalId, ...NO_RETURN })
    assert.equal(await pick(sweepCourierEvents(null, -1), 'resent'), 1)
    assert.equal(await processLatest(world), 'replayed')
    const delivered = await shipment(world.shipmentId)
    assert.equal(delivered.status, 'delivered')
    assert.isNotNull(delivered.return_window_ends_at)
  })

  test('T-FUL-108 a delivery for which the courier holds another cash amount is recorded, and staff are alerted once with both amounts', async ({
    assert,
  }) => {
    for (const { courierMinor, alerts } of [
      { courierMinor: 110000, alerts: [] },
      { courierMinor: null, alerts: [] },
      { courierMinor: 99900, alerts: [{ told_minor: 110000, courier_minor: 99900 }] },
    ]) {
      const { world, externalId } = await bookedWorld(courier)
      courier.script.history.set(externalId, [
        reading(externalId, 'Pickup Complete', 20),
        reading(externalId, 'Delivered', 10),
      ])
      courier.script.detail.set(externalId, {
        ...NO_RETURN,
        externalShipmentId: externalId,
        codAmountMinor: courierMinor,
      })
      await deliverCallback(world, externalId, 'delivery_completed')
      const lines = await captureLogs(async () => {
        assert.equal(await processLatest(world), 'replayed')
        // A second run reads the same delivery and says nothing more.
        await processLatest(world)
      })
      assert.equal(await pick(shipment(world.shipmentId), 'status'), 'delivered')
      assert.deepEqual(
        lines
          .filter((line) => line.fields.alert === 'courier.cod_amount_differs')
          .map(({ fields }) => ({
            told_minor: fields.told_minor,
            courier_minor: fields.courier_minor,
          })),
        alerts
      )
    }
  })

  test('T-FUL-108 an unknown label is held and stops the replay until staff close it', async ({
    assert,
  }) => {
    const { world, externalId } = await bookedWorld(courier)
    courier.script.history.set(externalId, [
      reading(externalId, 'Teleported', 20),
      reading(externalId, 'Pickup Complete', 10),
    ])
    await deliverCallback(world, externalId, 'pickup_completed')
    assert.equal(await processLatest(world), 'held')
    assert.equal(
      await pick(shipment(world.shipmentId), 'status'),
      'booked',
      'the replay stopped at the held reading'
    )
    const held = await db
      .from('courier_events')
      .where({ shipment_id: world.shipmentId, processing_status: 'held' })
      .first()
    assert.equal(held.hold_reason, 'unmapped_status')
    const staffUser = await db
      .table('users')
      .insert({ email: `staff-${Date.now()}@example.com`, full_name: 'Staff', password_hash: 'x' })
      .returning('id')
    await resolveCourierEvent(
      { eventId: held.id, status: 'ignored', note: 'NCM internal label' },
      { actor: staff(staffUser[0].id), ownShop: notOwnShop }
    )
    await processLatest(world)
    assert.equal(
      await pick(shipment(world.shipmentId), 'status'),
      'shipped',
      'the replay continued'
    )
  })

  test('T-FUL-108 a held reading staff put back is read again, and the parcel moves (11 §10.21)', async ({
    assert,
  }) => {
    const { world, externalId } = await bookedWorld(courier)
    const pickup = reading(externalId, 'Pickup Complete', 20)
    courier.script.history.set(externalId, [pickup])
    await deliverCallback(world, externalId, 'pickup_completed')
    await processLatest(world)
    await db
      .from('payments')
      .where('id', world.paymentId)
      .update({ status: 'collected', captured_minor: 110000, captured_at: db.raw('now()') })
    courier.script.history.set(externalId, [pickup, reading(externalId, 'Order Marked Return', 10)])
    await deliverCallback(world, externalId, 'order_marked_rtv')
    assert.equal(await processLatest(world), 'held')

    // The cause first: the cash was recorded by mistake (11 §10.15 B1).
    await db
      .from('payments')
      .where('id', world.paymentId)
      .update({ status: 'awaiting_collection', captured_minor: 0, captured_at: null })
    // Then the statement of 11 §10.21, as the runbook has it.
    const runbook = await readFile(app.makePath('docs/11-deployment-and-operations.md'), 'utf8')
    const statement = /^UPDATE courier_events SET processing_status = 'pending'[^;]+;/m.exec(
      runbook
    )
    assert.isNotNull(statement)
    const held = await db
      .from('courier_events')
      .where({ shipment_id: world.shipmentId, processing_status: 'held' })
      .firstOrFail()
    const put = await db.rawQuery(statement![0].replace('<courier_event_id>', held.id))
    assert.equal(put.rowCount, 1)

    // The sweeper sends the shipment's job for it, and the parcel is on its way back.
    const sentFor = async () => {
      const jobs = await queued<{ shipment_id: string }>('orders.process_courier_event')
      return jobs.filter((job) => job.data.shipment_id === world.shipmentId).length
    }
    const before = await sentFor()
    await sweepCourierEvents(null, -1)
    assert.equal(await sentFor(), before + 1)
    await processLatest(world)
    const row = await db.from('courier_events').where('id', held.id).firstOrFail()
    assert.deepEqual([row.processing_status, row.hold_reason], ['applied', null])
    assert.equal(await pick(shipment(world.shipmentId), 'status'), 'returning')
  })

  test('T-FUL-006 an update for a terminal shop order goes to the inbox', async ({ assert }) => {
    const { world, externalId } = await bookedWorld(courier)
    await db
      .from('shop_orders')
      .where('id', world.shopOrder.id)
      .update({
        status: 'cancelled',
        cancel_reason: 'admin_cancelled',
        cancelled_at: db.raw('now()'),
      })
    courier.script.history.set(externalId, [reading(externalId, 'Pickup Complete', 10)])
    await deliverCallback(world, externalId, 'pickup_completed')
    await processLatest(world)
    const held = await db
      .from('courier_events')
      .where({ shipment_id: world.shipmentId, processing_status: 'held' })
      .first()
    assert.equal(held.hold_reason, 'terminal_shop_order')
    assert.equal(await pick(shipment(world.shipmentId), 'status'), 'booked')
  })

  test('T-FUL-006 with the COD collected, a courier return is held, not applied', async ({
    assert,
  }) => {
    const { world, externalId } = await bookedWorld(courier)
    // The courier's history is stable: the same reading keeps its time.
    const pickup = reading(externalId, 'Pickup Complete', 20)
    courier.script.history.set(externalId, [pickup])
    await deliverCallback(world, externalId, 'pickup_completed')
    await processLatest(world)
    await db
      .from('payments')
      .where('id', world.paymentId)
      .update({ status: 'collected', captured_minor: 110000, captured_at: db.raw('now()') })
    courier.script.history.set(externalId, [pickup, reading(externalId, 'Order Marked Return', 10)])
    await deliverCallback(world, externalId, 'order_marked_rtv')
    await processLatest(world)
    const held = await db
      .from('courier_events')
      .where({ shipment_id: world.shipmentId, processing_status: 'held' })
      .first()
    assert.equal(held.hold_reason, 'cod_collected')
    assert.equal(await pick(shipment(world.shipmentId), 'status'), 'shipped')
  })
})

test.group('T-FUL-006 a pickup whose stock cannot be taken', (group) => {
  let courier: FakeCourier
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    courier = fakeCourier()
    return () => courier.restore()
  })

  const stockOf = async (world: CourierWorld) => {
    const row = await db.from('inventory_items').where('variant_id', world.variantId).firstOrFail()
    return [row.on_hand, row.reserved]
  }
  const readingsOf = (world: CourierWorld) =>
    db
      .from('courier_events')
      .where({ shipment_id: world.shipmentId, source: 'history' })
      .orderBy('occurred_at')
      .select('raw_status', 'processing_status', 'error')

  test('T-FUL-006 the parcel stays booked, the pickup is marked failed and staff are alerted; a later run applies it', async ({
    assert,
  }) => {
    const { world, externalId } = await bookedWorld(courier)
    const reservation = () => db.from('inventory_reservations').where('order_item_id', world.itemId)
    await reservation().update({ status: 'released', resolved_at: db.raw('now()') })
    courier.script.history.set(externalId, [
      reading(externalId, 'Pickup Order Created', 40),
      reading(externalId, 'Pickup Complete', 30),
      reading(externalId, 'Sent for Delivery', 10),
    ])
    await deliverCallback(world, externalId, 'pickup_completed')
    const lines = await captureLogs(async () => {
      assert.equal(await processLatest(world), 'stock_failed')
    })

    const row = await shipment(world.shipmentId)
    assert.equal(row.status, 'booked')
    assert.isNull(row.shipped_at)
    assert.deepEqual(await stockOf(world), [5, 2])
    assert.lengthOf(await db.from('inventory_movements').where('reference_id', world.shipmentId), 0)
    assert.deepEqual(await customerSteps(world), [], 'the customer is told nothing')
    const alerts = lines.filter((line) => line.fields.alert === 'courier.pickup_stock_failed')
    assert.lengthOf(alerts, 1)
    assert.equal(alerts[0].fields.shipment_id, world.shipmentId)
    assert.deepEqual(await readingsOf(world), [
      { raw_status: 'Pickup Order Created', processing_status: 'pending', error: null },
      {
        raw_status: 'Pickup Complete',
        processing_status: 'failed',
        error: 'stock: no_committed_reservation',
      },
      { raw_status: 'Sent for Delivery', processing_status: 'pending', error: null },
    ])

    // The sweeper tries again every 15 minutes: staff were told once.
    const again = await captureLogs(async () => {
      assert.equal(await processLatest(world), 'stock_failed')
    })
    assert.lengthOf(
      again.filter((line) => line.fields.alert === 'courier.pickup_stock_failed'),
      0
    )

    // Staff put the reservation right: the next run takes the stock and goes on.
    await reservation().update({ status: 'committed', resolved_at: null })
    assert.equal(await processLatest(world), 'replayed')
    assert.equal(await pick(shipment(world.shipmentId), 'status'), 'out_for_delivery')
    assert.deepEqual(await stockOf(world), [3, 0])
    const after = await readingsOf(world)
    assert.deepEqual(
      after.map((event) => event.processing_status),
      ['ignored', 'applied', 'applied']
    )
  })
})

test.group('T-ORD-012 staff record an order verification', (group) => {
  let courier: FakeCourier
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    courier = fakeCourier()
    return () => courier.restore()
  })

  const staffActor = async () => {
    const [row] = await db
      .table('users')
      .insert({
        email: `staff-${Date.now()}-${Math.random()}@example.com`,
        full_name: 'Staff',
        password_hash: 'x',
      })
      .returning('id')
    return staff(row.id)
  }

  test('T-ORD-012 recording verified lifts the dispatch rule and writes one audit row', async ({
    assert,
  }) => {
    const world = await courierWorld({ verification: 'review_required' })
    const order = await db
      .from('shop_orders')
      .where('id', world.shopOrder.id)
      .select('order_id')
      .first()
    const { number } = await db.from('orders').where('id', order.order_id).select('number').first()
    const recorded = await recordOrderVerification(
      {
        orderNumber: number,
        status: 'verified',
        method: 'phone_call',
        notes: 'Customer confirmed',
      },
      { actor: await staffActor(), ownShop: notOwnShop }
    )
    assert.equal(recorded.verification_status, 'verified')
    const result = await book(world)
    assert.equal(result.body.status, 'booking_requested')
    const audits = await db
      .from('audit_logs')
      .where({ subject_id: order.order_id, action: 'order.verify' })
    assert.lengthOf(audits, 1)
  })

  test('T-ORD-012 a doubt recorded after booking raises an alert and leaves the parcel alone', async ({
    assert,
  }) => {
    const { world } = await bookedWorld(courier)
    const order = await db
      .from('shop_orders')
      .where('id', world.shopOrder.id)
      .select('order_id')
      .first()
    const { number } = await db.from('orders').where('id', order.order_id).select('number').first()
    const actor = await staffActor()
    const lines = await captureLogs(async () => {
      await recordOrderVerification(
        { orderNumber: number, status: 'failed', method: 'manual', notes: null },
        { actor, ownShop: notOwnShop }
      )
    })
    const alerts = lines.filter((line) => line.fields.alert === 'order.verification_after_booking')
    assert.lengthOf(alerts, 1)
    assert.equal(alerts[0].fields.shipment_id, world.shipmentId)
    const row = await shipment(world.shipmentId)
    assert.equal(row.status, 'booked')
  })

  test('T-ORD-012 an unknown order number answers 404', async ({ assert }) => {
    const error = await recordOrderVerification(
      { orderNumber: 'DN-ZZZZZZZ', status: 'verified', method: 'manual', notes: null },
      { actor: await staffActor(), ownShop: notOwnShop }
    ).then(
      () => null,
      (e) => e
    )
    assert.equal(error?.problemCode, 'NOT_FOUND')
  })
})

test.group('T-FUL-110 and T-FUL-111 the courier tables keep what they recorded', (group) => {
  let courier: FakeCourier
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    courier = fakeCourier()
    return () => courier.restore()
  })

  test('T-FUL-110 a callback for no shipment of the account is answered and not stored', async ({
    assert,
  }) => {
    const { world } = await bookedWorld(courier)
    const result = await deliverCallback(world, '99999999', 'pickup_completed')
    assert.equal(result.ignored, 'unmatched')
    assert.lengthOf(
      await db.from('courier_events').where('logistics_account_id', world.accountId),
      0
    )
  })

  test('T-FUL-110 varied bodies for one parcel add at most one row per documented event, plus unknown', async ({
    assert,
  }) => {
    const { world, externalId } = await bookedWorld(courier)
    const bodies = [
      {
        event: 'pickup_completed',
        order_id: Number(externalId),
        status: 'Pickup Complete',
        comment: 'a',
      },
      {
        event: 'pickup_completed',
        order_id: Number(externalId),
        timestamp: '2026-11-21T05:00:00Z',
      },
      { event: 'made_up_one', order_id: Number(externalId) },
      { event: 'made_up_two', order_id: Number(externalId), status: 'whatever' },
    ]
    for (const body of bodies) {
      await storeCourierCallback({
        providerCode: 'ncm',
        accountId: world.accountId,
        accountStatus: 'active',
        rawBody: JSON.stringify(body),
        requestId: null,
      })
    }
    const rows = await db
      .from('courier_events')
      .where({ shipment_id: world.shipmentId, source: 'callback' })
      .orderBy('event_key')
    assert.deepEqual(
      rows.map((row) => String(row.event_key).split(':').at(-1)),
      ['pickup_completed', 'unknown']
    )
  })

  test('T-FUL-110 a stored reading keeps its identity and payload (courier_events_guard, INV-34)', async ({
    assert,
  }) => {
    const { world, externalId } = await bookedWorld(courier)
    await deliverCallback(world, externalId, 'pickup_completed')
    const row = await db.from('courier_events').where('shipment_id', world.shipmentId).first()
    for (const [label, values] of [
      ['the payload', { payload: { status: 'forged' } }],
      ['the key', { event_key: `${row.event_key}-x` }],
      ['the parcel', { external_shipment_id: '1' }],
      ['the raw status', { raw_status: 'Delivered' }],
    ] as const) {
      await refused(
        assert,
        (trx) => trx.from('courier_events').where('id', row.id).update(values),
        { code: 'P0001', message: /on courier_events only/ },
        label
      )
    }
  })

  test('T-FUL-111 a written booking outcome cannot change, except unknown to succeeded', async ({
    assert,
  }) => {
    const world = await courierWorld()
    courier.script.book.push({
      outcome: 'refused',
      error: { code: 'invalid_phone', httpStatus: 400, fields: ['phone'], retryable: false },
    })
    await book(world)
    await runBookingJob(world)
    const attempt = await db
      .from('shipment_booking_attempts')
      .where('shipment_id', world.shipmentId)
      .first()
    for (const [label, values] of [
      ['refused to succeeded', { outcome: 'succeeded', external_shipment_id: '1' }],
      ['the error code', { error_code: 'timeout' }],
      ['the attempt number', { attempt_no: 2 }],
    ] as const) {
      await refused(
        assert,
        (trx) => trx.from('shipment_booking_attempts').where('id', attempt.id).update(values),
        { code: 'P0001', message: /an outcome is written once/ },
        label
      )
    }
  })

  test('T-FUL-006 a cancellation while the booking outcome is unknown gives 409', async ({
    assert,
  }) => {
    const world = await courierWorld()
    courier.script.book.push({
      outcome: 'unknown',
      error: { code: 'timeout', httpStatus: null, fields: [], retryable: false },
    })
    await book(world)
    await runBookingJob(world)
    const error = await cancelCourierBooking(
      { shopId: world.shopId, shopOrderNumber: world.shopOrder.number, reason: null },
      { actor: vendor(world), idempotency: null, present: (s) => s }
    ).then(
      () => null,
      (e) => e
    )
    assert.equal(error?.problemCode, 'INVALID_STATE_TRANSITION')
    const row = await shipment(world.shipmentId)
    assert.equal(row.status, 'needs_reconciliation')
  })

  test('T-FUL-108 a reading that restates the current status applies nothing and holds nothing', async ({
    assert,
  }) => {
    const { world, externalId } = await bookedWorld(courier)
    courier.script.history.set(externalId, [
      reading(externalId, 'Pickup Complete', 40),
      reading(externalId, 'Sent for Delivery', 30),
      reading(externalId, 'Sent for Delivery', 20),
      reading(externalId, 'Delivered', 10),
    ])
    courier.script.detail.set(externalId, { externalShipmentId: externalId, ...NO_RETURN })
    await deliverCallback(world, externalId, 'delivery_completed')
    await processLatest(world)
    assert.equal(await pick(shipment(world.shipmentId), 'status'), 'delivered')
    const held = await db
      .from('courier_events')
      .where({ shipment_id: world.shipmentId, processing_status: 'held' })
    assert.lengthOf(held, 0)
  })

  test('T-FUL-108 a repeated Delivered on a delivered shipment needs no detail read', async ({
    assert,
  }) => {
    const { world, externalId } = await bookedWorld(courier)
    // The courier's history is stable: each reading keeps its time.
    const pickup = reading(externalId, 'Pickup Complete', 20)
    const delivered = reading(externalId, 'Delivered', 10)
    courier.script.history.set(externalId, [pickup, delivered])
    courier.script.detail.set(externalId, { externalShipmentId: externalId, ...NO_RETURN })
    await deliverCallback(world, externalId, 'delivery_completed')
    await processLatest(world)
    assert.equal(await pick(shipment(world.shipmentId), 'status'), 'delivered')
    courier.script.history.set(externalId, [pickup, delivered, reading(externalId, 'Delivered', 5)])
    courier.script.detailFails = 5
    await deliverCallback(world, externalId, 'delivery_completed_again')
    await processLatest(world, LAST_TRY)
    assert.equal(await pick(shipment(world.shipmentId), 'status'), 'delivered')
    const held = await db
      .from('courier_events')
      .where({ shipment_id: world.shipmentId, processing_status: 'held' })
    assert.lengthOf(held, 0)
  })
})

test.group('T-NOT-005 a courier delivery with the cash not recorded reminds the shop', (group) => {
  let courier: FakeCourier
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    courier = fakeCourier()
    return () => courier.restore()
  })

  test("T-NOT-005 the courier's Delivered queues one reminder for 24 hours later, keyed by the shop order (05 §6.3, AC-J13-11)", async ({
    assert,
  }) => {
    const { world, externalId } = await bookedWorld(courier)
    courier.script.history.set(externalId, [
      reading(externalId, 'Pickup Complete', 20),
      reading(externalId, 'Delivered', 10),
    ])
    courier.script.detail.set(externalId, { externalShipmentId: externalId, ...NO_RETURN })
    await deliverCallback(world, externalId, 'delivery_completed')
    await processLatest(world)
    assert.equal(await pick(shipment(world.shipmentId), 'status'), 'delivered')

    const jobs = await db
      .from(`${JOB_SCHEMA}.job`)
      .where('name', 'orders.cod_outcome_reminder')
      .whereRaw(`data ->> 'shop_order_id' = ?`, [world.shopOrder.id])
      .select('singleton_key', 'start_after', 'created_on')
    assert.lengthOf(jobs, 1)
    assert.equal(jobs[0].singleton_key, world.shopOrder.id)
    const delay = (jobs[0].start_after.getTime() - jobs[0].created_on.getTime()) / 1000
    assert.closeTo(delay, 24 * 60 * 60, 60)
  })

  test('T-NOT-005 cash recorded while a booked parcel is on its way asks nothing: the courier records the delivery (05 §8.9)', async ({
    assert,
  }) => {
    const { world, externalId } = await bookedWorld(courier)
    courier.script.history.set(externalId, [reading(externalId, 'Pickup Complete', 20)])
    await deliverCallback(world, externalId, 'pickup_completed')
    await processLatest(world)
    assert.equal(await pick(shipment(world.shipmentId), 'status'), 'shipped')

    await recordCodCollection(
      {
        shopId: world.shopId,
        shopOrderNumber: world.shopOrder.number,
        outcome: 'collected',
        amountMinor: 110000,
        note: null,
      },
      { actor: vendor(world), idempotency: null, present: (result) => result }
    )
    const jobs = await db
      .from(`${JOB_SCHEMA}.job`)
      .where('name', 'orders.cod_outcome_reminder')
      .whereRaw(`data ->> 'shop_order_id' = ?`, [world.shopOrder.id])
    assert.lengthOf(jobs, 0, 'no reminder is queued')
    // And a reminder that runs anyway (a stray or redriven job) finds nothing to ask for.
    assert.equal(await sendCodOutcomeReminder(world.shopOrder.id, null), 'stale')
  })
})

test.group('T-FUL-114 a cancellation request is written on the courier parcel', (group) => {
  let courier: FakeCourier
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    courier = fakeCourier()
    return () => courier.restore()
  })

  const lost: CourierCancellationOutcome = {
    outcome: 'unknown',
    error: { code: 'timeout', httpStatus: null, fields: [], retryable: false },
  }

  async function requested() {
    const { world, externalId } = await bookedWorld(courier)
    await cancelCourierBooking(
      { shopId: world.shopId, shopOrderNumber: world.shopOrder.number, reason: 'Customer moved' },
      { actor: vendor(world), idempotency: null, present: (s) => s }
    )
    const payload = { shipment_id: world.shipmentId, shop_id: world.shopId }
    return { world, externalId, payload }
  }

  const asked = () => courier.calls.filter((c) => c.method === 'requestCancellation')
  const attempts = async (shipmentId: string) => {
    const rows = await db
      .from('shipment_booking_attempts')
      .where({ shipment_id: shipmentId, kind: 'cancel' })
      .orderBy('attempt_no')
    return rows.map((row) => [row.attempt_no, row.outcome, row.error_code])
  }

  test('T-FUL-114 the request queues the job, which asks the courier once', async ({ assert }) => {
    const { world, externalId, payload } = await requested()
    const jobs = await queued<{ shipment_id: string }>('orders.request_courier_cancellation')
    assert.deepEqual(
      jobs.map((job) => job.data.shipment_id).filter((id) => id === world.shipmentId),
      [world.shipmentId]
    )

    assert.equal(await requestCourierCancellationJob(payload, FIRST_TRY), 'asked')
    const [call] = asked()
    const args = call.args as { externalShipmentId: string; since: Date }
    assert.equal(args.externalShipmentId, externalId)
    const row = await shipment(world.shipmentId)
    assert.equal(args.since.getTime(), new Date(row.cancel_requested_at).getTime())
    // Asking changes nothing: NCM's staff cancel, then staff record it.
    assert.deepEqual([row.status, row.cancel_requested_by], ['booked', 'vendor'])
    assert.deepEqual(await attempts(world.shipmentId), [[1, 'succeeded', null]])

    // Delivered twice by the queue: nothing is posted again.
    assert.equal(await requestCourierCancellationJob(payload, FIRST_TRY), 'already_asked')
    assert.lengthOf(asked(), 1)
  })

  test('T-FUL-114 an unknown answer is retried, and the last try alerts staff', async ({
    assert,
  }) => {
    const { world, payload } = await requested()
    courier.script.cancel.push(lost, lost)
    await assert.rejects(() => requestCourierCancellationJob(payload, FIRST_TRY))
    const lines = await captureLogs(async () => {
      assert.equal(await requestCourierCancellationJob(payload, LAST_TRY), 'failed')
    })
    assert.deepEqual(await attempts(world.shipmentId), [
      [1, 'unknown', 'timeout'],
      [2, 'unknown', 'timeout'],
    ])
    assert.lengthOf(
      lines.filter((line) => line.fields.alert === 'courier.cancellation_comment_failed'),
      1
    )
  })

  test('T-FUL-114 a refusal that cannot pass on a retry alerts at once', async ({ assert }) => {
    const { world, payload } = await requested()
    courier.script.cancel.push({
      outcome: 'refused',
      error: { code: 'auth_failed', httpStatus: 401, fields: [], retryable: false },
    })
    const lines = await captureLogs(async () => {
      assert.equal(await requestCourierCancellationJob(payload, FIRST_TRY), 'failed')
    })
    assert.lengthOf(
      lines.filter((line) => line.fields.alert === 'courier.cancellation_comment_failed'),
      1
    )
    const account = await db.from('logistics_accounts').where('id', world.accountId).first()
    assert.equal(account.status, 'invalid')
  })

  test('T-FUL-114 nothing is asked once the request is gone', async ({ assert }) => {
    const { world, payload } = await requested()
    await db.from('shipments').where('id', world.shipmentId).update({
      cancel_requested_at: null,
      cancel_requested_by: null,
    })
    assert.equal(await requestCourierCancellationJob(payload, FIRST_TRY), 'not_waiting')
    assert.lengthOf(asked(), 0)
  })

  test('T-FUL-114 an open claim is waited for, the last try alerts, and a swept claim is retried', async ({
    assert,
  }) => {
    const { world, payload } = await requested()
    // A worker that died mid-call: its claim is still open until the sweeper closes it.
    await db.table('shipment_booking_attempts').insert({
      shipment_id: world.shipmentId,
      shop_id: world.shopId,
      logistics_account_id: world.accountId,
      kind: 'cancel',
      attempt_no: 1,
      started_at: db.raw("now() - interval '1 hour'"),
    })
    await assert.rejects(() => requestCourierCancellationJob(payload, FIRST_TRY))
    const lines = await captureLogs(async () => {
      assert.equal(await requestCourierCancellationJob(payload, LAST_TRY), 'failed')
    })
    assert.lengthOf(
      lines.filter((line) => line.fields.alert === 'courier.cancellation_comment_failed'),
      1
    )
    assert.lengthOf(asked(), 0)

    await sweepCourierBookings(null)
    assert.equal(await requestCourierCancellationJob(payload, FIRST_TRY), 'asked')
    assert.deepEqual(await attempts(world.shipmentId), [
      [1, 'unknown', 'timeout'],
      [2, 'succeeded', null],
    ])
    assert.equal(await pick(shipment(world.shipmentId), 'status'), 'booked')
  })

  test('T-FUL-114 a refusal of this parcel alone leaves the account active', async ({ assert }) => {
    const { world, payload } = await requested()
    courier.script.cancel.push({
      outcome: 'refused',
      error: { code: 'auth_failed', httpStatus: 403, fields: [], retryable: false },
    })
    assert.equal(await requestCourierCancellationJob(payload, FIRST_TRY), 'failed')
    const account = await db.from('logistics_accounts').where('id', world.accountId).first()
    assert.equal(account.status, 'active')
  })

  test('T-FUL-114 nothing is asked for another shop, or once the parcel is no longer booked', async ({
    assert,
  }) => {
    const { world, payload } = await requested()
    const other = { ...payload, shop_id: '0193a000-0000-7000-8000-00000000ffff' }
    assert.equal(await requestCourierCancellationJob(other, FIRST_TRY), 'not_waiting')
    const staffUser = await db
      .table('users')
      .insert({ email: `staff-${Date.now()}@example.com`, full_name: 'Staff', password_hash: 'x' })
      .returning('id')
    await resolveCourierBooking(
      {
        shopOrderNumber: world.shopOrder.number,
        outcome: 'cancelled',
        externalShipmentId: null,
        note: 'Cancelled by NCM support',
      },
      { actor: staff(staffUser[0].id), ownShop: notOwnShop, idempotency: null, present: (s) => s }
    )
    assert.equal(await requestCourierCancellationJob(payload, FIRST_TRY), 'not_waiting')
    assert.lengthOf(asked(), 0)
  })
})

// Runs `notifications.dispatch` for every step of this parcel's shop order queued so far.
async function dispatchSteps(world: CourierWorld) {
  const jobs = await queued<JobPayloads['notifications.dispatch'] & JobEnvelope>(
    'notifications.dispatch'
  )
  for (const { data } of jobs) {
    if (data.event === 'shipment.updated' && data.shop_order_id === world.shopOrder.id) {
      await dispatchNotification(data)
    }
  }
}

const parcelTextRows = () =>
  db.from('notification_deliveries').where('channel', 'sms').select('id', 'template', 'status')

async function parcelTextJob(deliveryId: string) {
  const jobs = await queued<JobPayloads['notifications.send_sms'] & JobEnvelope>(
    'notifications.send_sms'
  )
  return jobs.find((job) => job.data.delivery_id === deliveryId)!.data
}

test.group("T-NOT-010 the texts of a courier's steps", (group) => {
  let courier: FakeCourier
  let texts: ReturnType<typeof captureTexts>
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    courier = fakeCourier()
    texts = captureTexts()
    return () => {
      texts.restore()
      courier.restore()
    }
  })

  test("T-NOT-010 a courier's pickup gives one shipped text; out for delivery and delivered give none", async ({
    assert,
  }) => {
    await setSetting('order_sms_enabled', true)
    const { world, externalId } = await bookedWorld(courier)
    // One reading each: the courier's history repeats a step with the same time.
    const pickup = reading(externalId, 'Pickup Complete', 30)
    const outForDelivery = reading(externalId, 'Sent for Delivery', 20)
    courier.script.history.set(externalId, [pickup])
    await deliverCallback(world, externalId, 'pickup_completed')
    await processLatest(world)
    await dispatchSteps(world)
    const [row] = await parcelTextRows()
    assert.equal(row.template, 'shipment.shipped.sms')

    // Out for delivery before the text is sent: the parcel is still on its way.
    courier.script.history.set(externalId, [pickup, outForDelivery])
    await deliverCallback(world, externalId, 'sent_for_delivery')
    await processLatest(world)
    assert.equal(await pick(shipment(world.shipmentId), 'status'), 'out_for_delivery')
    await dispatchSteps(world)
    const outcome = await sendSms(await parcelTextJob(row.id))
    assert.equal(outcome.kind, 'sent')
    assert.include(texts.fake.sent[0].text, `(order ${world.orderNumber}). Keep Rs 1,100 ready`)

    courier.script.history.set(externalId, [
      pickup,
      outForDelivery,
      reading(externalId, 'Delivered', 10),
    ])
    courier.script.detail.set(externalId, { externalShipmentId: externalId, ...NO_RETURN })
    await deliverCallback(world, externalId, 'delivery_completed')
    await processLatest(world)
    assert.equal(await pick(shipment(world.shipmentId), 'status'), 'delivered')
    await dispatchSteps(world)
    assert.lengthOf(await parcelTextRows(), 1)
  })

  test("T-NOT-010 a courier's return to origin gives no text about another try, and drops the pickup's text still waiting [T-NOT-012]", async ({
    assert,
  }) => {
    await setSetting('order_sms_enabled', true)
    const { world, externalId } = await bookedWorld(courier)
    const pickup = reading(externalId, 'Pickup Complete', 30)
    courier.script.history.set(externalId, [pickup])
    await deliverCallback(world, externalId, 'pickup_completed')
    await processLatest(world)
    await dispatchSteps(world)

    courier.script.history.set(externalId, [pickup, reading(externalId, 'Order Marked Return', 10)])
    await deliverCallback(world, externalId, 'order_marked_rtv')
    await processLatest(world)
    assert.equal(await pick(shipment(world.shipmentId), 'status'), 'returning')
    await dispatchSteps(world)

    const rows = await parcelTextRows()
    assert.deepEqual(
      rows.map((row) => row.template),
      ['shipment.shipped.sms']
    )
    // The pickup's text, still waiting, is no longer true either.
    assert.deepEqual(await sendSms(await parcelTextJob(rows[0].id)), {
      kind: 'failed',
      reason: 'superseded',
    })
    assert.equal(texts.fake.calls, 0)
  })
})
