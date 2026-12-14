import { encryptField } from '#modules/platform/crypto/field_encrypter'
import { key, send, signIn } from '#tests/support/courier_http'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { dispatchNotification } from '#modules/notifications/jobs/dispatch'
import { sendEmail } from '#modules/notifications/jobs/send_email'
import { bookCourierShipment } from '#modules/orders/actions/book_courier_shipment'
import { cancelShopOrderByCustomer } from '#modules/orders/actions/cancel_shop_order'
import {
  cancelCourierBooking,
  resolveCourierBooking,
} from '#modules/orders/actions/courier_bookings'
import { storeCourierCallback } from '#modules/orders/actions/receive_courier_callback'
import { bookCourierShipmentJob } from '#modules/orders/jobs/book_courier_shipment'
import { processCourierEventJob } from '#modules/orders/jobs/process_courier_event'
import { customerOrder } from '#modules/orders/queries'
import type { Actor } from '#modules/platform/actor'
import type { JobEnvelope, JobPayloads } from '#modules/platform/jobs'
import { customerOrderJson } from '#transformers/orders/customer_order_transformer'
import {
  courierWorld,
  fakeCourier,
  NCM_TOKEN,
  notOwnShop,
  reading,
  type CourierWorld,
  type FakeCourier,
} from '#tests/support/courier'
import { captureEmails } from '#tests/support/email'
import { FIRST_TRY, queued, useJobBoss } from '#tests/support/jobs'
import { insertUser } from '#tests/support/schema_rows'

/*
 * T-FUL-111, the customer's side (docs/05 §6.3 "Without `cancellation`"; 01
 * FR-ORD-002, 2026-12-14): a parcel already booked with Nepal Can Move is not
 * cancelled at once. The customer's request is recorded as the shop order's
 * (`cancel_requested_by = 'shop_order'`) and the courier's staff are asked by
 * comment; the package is cancelled when staff record that they did it, and
 * goes on when they could not, or picked it up first. The customer and the
 * shop are told either way.
 */

const vendor = (world: CourierWorld): Actor => ({
  type: 'shop_member',
  userId: world.ownerId,
  role: `shop:${world.shopId}:owner`,
  requestId: null,
})

async function book(world: CourierWorld, accountId: string) {
  await bookCourierShipment(
    {
      shopId: world.shopId,
      shopOrderNumber: world.shopOrder.number,
      accountId,
      pickupAddressId: world.addressId,
      serviceCode: 'Door2Door',
      originBranchId: world.originBranchId,
      destinationBranchId: world.destinationBranchId,
    },
    { actor: vendor(world), idempotency: null, present: (shipment) => shipment }
  )
  await bookCourierShipmentJob({ shipment_id: world.shipmentId, shop_id: world.shopId }, FIRST_TRY)
  const booked = await db.from('shipments').where('id', world.shipmentId).firstOrFail()
  if (booked.status !== 'booked') throw new Error(`the parcel is ${booked.status}`)
  return booked.external_shipment_id as string
}

async function bookedWorld(courier: FakeCourier, options: Parameters<typeof courierWorld>[0] = {}) {
  const world = await courierWorld(options)
  const externalId = await book(world, world.accountId)
  return { world, externalId, courier }
}

async function ask(world: CourierWorld) {
  const order = await db.from('orders').where('id', world.orderId).firstOrFail()
  return cancelShopOrderByCustomer(
    {
      orderNumber: order.number,
      shopOrderNumber: world.shopOrder.number,
      customerUserId: order.customer_user_id,
      reason: 'changed_mind',
    },
    { requestId: null, idempotency: null }
  )
}

async function staffSays(world: CourierWorld, outcome: 'cancelled' | 'cancel_declined') {
  const userId = await insertUser()
  return resolveCourierBooking(
    {
      shopOrderNumber: world.shopOrder.number,
      outcome,
      externalShipmentId: null,
      note: 'What Nepal Can Move told us',
    },
    {
      actor: { type: 'platform_staff', userId, role: 'platform:support_agent', requestId: null },
      ownShop: notOwnShop,
      idempotency: null,
      present: (shipment) => shipment,
    }
  )
}

async function state(world: CourierWorld) {
  const parcels = await db
    .from('shipments')
    .where('shop_order_id', world.shopOrder.id)
    .orderBy('created_at')
  const events = await db.from('order_events').where('shop_order_id', world.shopOrder.id)
  const jobs = await queued<{ event?: string; shop_order_id?: string }>('notifications.dispatch')
  return {
    shopOrder: await db.from('shop_orders').where('id', world.shopOrder.id).firstOrFail(),
    payment: await db.from('payments').where('id', world.paymentId).firstOrFail(),
    stock: await db.from('inventory_items').where('variant_id', world.variantId).firstOrFail(),
    parcels,
    events: events.map((event) => event.type as string),
    cancelled: events.find((event) => event.type === 'shop_order.cancelled'),
    notices: jobs
      .map((job) => job.data)
      .filter((data) => data.shop_order_id === world.shopOrder.id && data.event?.includes('cancel'))
      .map((data) => data.event as string)
      .sort(),
  }
}

async function codeOf(call: Promise<unknown>) {
  return call.then(
    () => 'done',
    (error) => (error as { problemCode?: string }).problemCode ?? String(error)
  )
}

// Sends every queued notice of the shop order, and the emails they queue.
async function deliverEmails(world: CourierWorld) {
  const notices = await queued<JobPayloads['notifications.dispatch'] & JobEnvelope>(
    'notifications.dispatch'
  )
  for (const job of notices) {
    const data = job.data
    if (data.event.includes('cancel') && 'shop_order_id' in data) {
      if (data.shop_order_id === world.shopOrder.id) await dispatchNotification(data)
    }
  }
  const sends = await queued<JobPayloads['notifications.send_email'] & JobEnvelope>(
    'notifications.send_email'
  )
  for (const job of sends) await sendEmail(job.data)
}

test.group('T-FUL-111 a customer cancels a parcel already booked', (group) => {
  let courier: FakeCourier

  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    courier = fakeCourier()
    return () => courier.restore()
  })

  test('T-FUL-111 the request is recorded and the courier asked; nothing is cancelled yet', async ({
    assert,
  }) => {
    const { world } = await bookedWorld(courier)
    const answer = await ask(world)
    assert.deepEqual(answer.body.data, {
      number: world.shopOrder.number,
      status: 'cancellation_requested',
    })

    const after = await state(world)
    assert.equal(after.shopOrder.status, 'accepted')
    assert.equal(after.payment.status, 'awaiting_collection')
    assert.equal(Number(after.stock.reserved), 2)
    assert.lengthOf(after.parcels, 1)
    assert.equal(after.parcels[0].status, 'booked')
    assert.equal(after.parcels[0].cancel_requested_by, 'shop_order')
    assert.include(after.events, 'shop_order.cancellation_requested')
    assert.deepEqual(after.notices, ['shop_order.cancellation_requested'])
    const asked = await queued<{ shipment_id: string }>('orders.request_courier_cancellation')
    assert.lengthOf(
      asked.filter((job) => job.data.shipment_id === world.shipmentId),
      1
    )

    // Asked once: a second request is refused.
    assert.equal(await codeOf(ask(world)), 'INVALID_STATE_TRANSITION')
    const view = customerOrderJson(
      (await customerOrder(world.orderNumber, world.shopOrder.customerUserId))!
    )
    assert.isFalse(view.shop_orders[0].can_cancel)
    assert.equal(view.shop_orders[0].cancellation, 'requested')
  })

  test('T-FUL-111 when the courier cancels it, the package is cancelled with the customer’s reason', async ({
    assert,
  }) => {
    const { world } = await bookedWorld(courier)
    await ask(world)
    await staffSays(world, 'cancelled')

    const after = await state(world)
    assert.equal(after.shopOrder.status, 'cancelled')
    assert.equal(after.shopOrder.cancel_reason, 'customer_cancelled')
    assert.equal(after.payment.status, 'cancelled')
    assert.equal(Number(after.stock.reserved), 0)
    // No new parcel for an order that ended.
    assert.deepEqual(
      after.parcels.map((row) => row.status),
      ['cancelled']
    )
    assert.equal(after.cancelled!.data.customer_reason, 'changed_mind')
    assert.equal(after.cancelled!.actor_type, 'platform_staff')
    assert.includeMembers(after.notices, ['shop_order.cancelled', 'shop_order.customer_cancelled'])
  })

  test('T-FUL-111 a guest’s request is settled the same way', async ({ assert }) => {
    const { world } = await bookedWorld(courier, { guest: true })
    await ask(world)
    await staffSays(world, 'cancelled')
    const after = await state(world)
    assert.equal(after.shopOrder.status, 'cancelled')
    assert.equal(Number(after.stock.reserved), 0)
  })

  test('T-FUL-111 when the courier cannot cancel it, the order goes on and the customer is told', async ({
    assert,
    cleanup,
  }) => {
    const emails = captureEmails()
    cleanup(emails.restore)
    const { world } = await bookedWorld(courier)
    await ask(world)
    // The shop's notice leaves while the courier is still being asked.
    await deliverEmails(world)
    await staffSays(world, 'cancel_declined')

    const after = await state(world)
    assert.equal(after.shopOrder.status, 'accepted')
    assert.equal(after.parcels[0].status, 'booked')
    assert.isNull(after.parcels[0].cancel_requested_by)
    assert.include(after.events, 'shop_order.cancellation_declined')
    assert.include(after.notices, 'shop_order.cancellation_declined')

    await deliverEmails(world)
    const templates = emails.fake.sent.map((one) => one.template)
    assert.include(templates, 'shop_order.cancellation_requested.shop')
    assert.include(templates, 'shop_order.cancellation_declined.customer')
    const told = emails.fake.sent.find(
      (one) => one.template === 'shop_order.cancellation_declined.customer'
    )!
    assert.include(told.text, world.shopOrder.number)
    assert.include(told.text, 'you pay nothing')
  })

  test('T-FUL-111 when the courier picks it up first, the request ends and the customer is told', async ({
    assert,
  }) => {
    const { world, externalId } = await bookedWorld(courier)
    await ask(world)
    courier.script.history.set(externalId, [reading(externalId, 'Pickup Complete', 1)])
    await storeCourierCallback({
      providerCode: 'ncm',
      accountId: world.accountId,
      accountStatus: 'active',
      rawBody: JSON.stringify({
        event: 'pickup_completed',
        order_id: Number(externalId),
        status: 'pickup_completed',
        timestamp: new Date().toISOString(),
      }),
      requestId: null,
    })
    await processCourierEventJob(
      { shipment_id: world.shipmentId, shop_id: world.shopId, courier_event_id: null },
      FIRST_TRY
    )

    const after = await state(world)
    assert.equal(after.parcels[0].status, 'shipped')
    assert.isNull(after.parcels[0].cancel_requested_by)
    assert.equal(after.shopOrder.status, 'accepted')
    assert.include(after.notices, 'shop_order.cancellation_declined')
  })

  test('T-FUL-111 asked again after a refusal, the shop and the customer are told again', async ({
    assert,
    cleanup,
  }) => {
    const emails = captureEmails()
    cleanup(emails.restore)
    const { world } = await bookedWorld(courier)
    const count = (template: string) =>
      emails.fake.sent.filter((one) => one.template === template).length

    await ask(world)
    await deliverEmails(world)
    const toShop = count('shop_order.cancellation_requested.shop')
    assert.isAbove(toShop, 0)
    await staffSays(world, 'cancel_declined')
    await deliverEmails(world)
    assert.equal(count('shop_order.cancellation_declined.customer'), 1)

    await ask(world)
    await deliverEmails(world)
    assert.equal(count('shop_order.cancellation_requested.shop'), toShop * 2)
    await staffSays(world, 'cancel_declined')
    await deliverEmails(world)
    assert.equal(count('shop_order.cancellation_declined.customer'), 2)
  })

  test('T-FUL-111 a notice that is no longer true when it is sent is dropped', async ({
    assert,
    cleanup,
  }) => {
    const emails = captureEmails()
    cleanup(emails.restore)
    const { world } = await bookedWorld(courier)
    await ask(world)
    // The courier cancels before the shop's "do not hand it over" has left.
    await staffSays(world, 'cancelled')
    await deliverEmails(world)
    const templates = emails.fake.sent.map((one) => one.template)
    assert.notInclude(templates, 'shop_order.cancellation_requested.shop')
    assert.include(templates, 'shop_order.cancelled.shop')
  })

  test('T-FUL-111 a booking the shop asked to cancel becomes the customer’s request', async ({
    assert,
  }) => {
    const { world } = await bookedWorld(courier)
    await cancelCourierBooking(
      { shopId: world.shopId, shopOrderNumber: world.shopOrder.number, reason: null },
      { actor: vendor(world), idempotency: null, present: (shipment) => shipment }
    )
    await ask(world)
    const asked = await db.from('shipments').where('id', world.shipmentId).firstOrFail()
    assert.equal(asked.cancel_requested_by, 'shop_order')
    await staffSays(world, 'cancelled')
    const after = await state(world)
    assert.equal(after.shopOrder.status, 'cancelled')
    assert.deepEqual(
      after.parcels.map((row) => row.status),
      ['cancelled']
    )
  })
})

/*
 * T-FUL-115 (docs/05 §6.3; product owner 2026-12-14): the shop records what
 * Nepal Can Move did with a cancellation asked of it, for a parcel booked on the
 * shop's own account. A parcel on DripNepal's account stays with its staff.
 */
const answerPath = (world: CourierWorld, slug = world.slug) =>
  `/api/v1/seller/shops/${slug}/orders/${world.shopOrder.number}/courier-booking/cancellation`

// `requestedBy` is whose request the page showed; by default the one that waits now.
async function record(
  world: CourierWorld,
  outcome: string,
  headers: Record<string, string> = { 'Idempotency-Key': key() },
  requestedBy?: 'vendor' | 'shop_order'
) {
  const browser = await signIn(world.ownerId)
  const parcel = await db.from('shipments').where('id', world.shipmentId).firstOrFail()
  const body = {
    outcome,
    requested_by: requestedBy ?? parcel.cancel_requested_by ?? 'shop_order',
  }
  return send(browser, 'POST', answerPath(world), body, headers)
}

async function insertPlatformAccount(shopId: string) {
  const [row] = await db
    .table('logistics_accounts')
    .insert({
      provider_code: 'ncm',
      owner_type: 'platform',
      shop_id: null,
      name: `DripNepal NCM ${key().slice(0, 8)}`,
      environment: 'sandbox',
      credentials_enc: encryptField(
        JSON.stringify({ token: NCM_TOKEN }),
        'logistics_accounts.credentials_enc'
      ),
      status: 'active',
      verified_at: db.raw('now()'),
    })
    .returning('id')
  await db.table('logistics_account_shops').insert({
    account_id: row.id,
    shop_id: shopId,
    account_owner_type: 'platform',
    owner_shop_id: null,
  })
  return row.id as string
}

// A parcel booked on DripNepal's account, with its cancellation asked for by the customer.
async function askedOnPlatform() {
  const world = await courierWorld({ mode: 'manual' })
  await db.from('logistics_accounts').where('id', world.accountId).update({ status: 'pending' })
  const accountId = await insertPlatformAccount(world.shopId)
  await db.table('shop_logistics_settings').insert({
    shop_id: world.shopId,
    fulfillment_mode: 'platform',
    default_account_id: accountId,
    default_account_owner_type: 'platform',
  })
  await db.rawQuery(
    `INSERT INTO platform_settings (key, value) VALUES ('platform_account_cod_enabled', 'true'::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`
  )
  await book(world, accountId)
  await ask(world)
  return world
}

test.group('T-FUL-115 the shop records the courier’s answer to a cancellation', (group) => {
  let courier: FakeCourier

  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    courier = fakeCourier()
    return () => courier.restore()
  })

  test('T-FUL-115 "cancelled": the customer’s package is cancelled, once', async ({ assert }) => {
    const { world } = await bookedWorld(courier)
    await ask(world)
    const headers = { 'Idempotency-Key': key() }
    const response = await record(world, 'cancelled', headers)
    assert.equal(response.status, 200, response.text)
    assert.equal(response.body.data.status, 'cancelled')

    const after = await state(world)
    assert.equal(after.shopOrder.status, 'cancelled')
    assert.equal(after.shopOrder.cancel_reason, 'customer_cancelled')
    assert.equal(after.payment.status, 'cancelled')
    assert.equal(Number(after.stock.reserved), 0)
    assert.equal(after.cancelled!.actor_type, 'shop_member')
    assert.includeMembers(after.notices, ['shop_order.cancelled', 'shop_order.customer_cancelled'])

    const replay = await record(world, 'cancelled', headers)
    assert.equal(replay.status, 200, replay.text)
    const events = await state(world)
    assert.lengthOf(
      events.events.filter((type) => type === 'shop_order.cancelled'),
      1
    )
  })

  test('T-FUL-115 "couldn’t cancel": the parcel goes out and the customer is told', async ({
    assert,
  }) => {
    const { world } = await bookedWorld(courier)
    await ask(world)
    const response = await record(world, 'cancel_declined')
    assert.equal(response.status, 200, response.text)
    const after = await state(world)
    assert.equal(after.shopOrder.status, 'accepted')
    assert.equal(after.parcels[0].status, 'booked')
    assert.isNull(after.parcels[0].cancel_requested_by)
    assert.include(after.notices, 'shop_order.cancellation_declined')
  })

  test('T-FUL-115 the shop’s own request: cancelled, a new parcel opens to book again', async ({
    assert,
  }) => {
    const { world } = await bookedWorld(courier)
    await cancelCourierBooking(
      { shopId: world.shopId, shopOrderNumber: world.shopOrder.number, reason: null },
      { actor: vendor(world), idempotency: null, present: (shipment) => shipment }
    )
    const response = await record(world, 'cancelled')
    assert.equal(response.status, 200, response.text)
    assert.equal(response.body.data.status, 'pending')
    const after = await state(world)
    assert.equal(after.shopOrder.status, 'accepted')
    assert.sameMembers(
      after.parcels.map((row) => row.status),
      ['cancelled', 'pending']
    )
  })

  test('T-FUL-115 refused: nothing asked, another shop, DripNepal’s account, an unknown member', async ({
    assert,
  }) => {
    const { world } = await bookedWorld(courier)
    const nothingAsked = await record(world, 'cancelled')
    assert.equal(nothingAsked.status, 409, nothingAsked.text)

    await ask(world)
    const other = await courierWorld()
    const stranger = await signIn(other.ownerId)
    const foreign = await send(
      stranger,
      'POST',
      answerPath(world, other.slug),
      { outcome: 'cancelled', requested_by: 'shop_order' },
      { 'Idempotency-Key': key() }
    )
    assert.equal(foreign.status, 404, foreign.text)
    const unknown = await record(world, 'booked')
    assert.equal(unknown.status, 422, unknown.text)

    const platform = await askedOnPlatform()
    const theirs = await record(platform, 'cancelled')
    assert.equal(theirs.status, 403, theirs.text)
    const untouched = await state(platform)
    assert.equal(untouched.shopOrder.status, 'accepted')
    assert.equal(untouched.parcels[0].cancel_requested_by, 'shop_order')
  })

  test('T-FUL-115 the customer asked while the shop’s own dialog was open: refused, nothing ends', async ({
    assert,
  }) => {
    const { world } = await bookedWorld(courier)
    await cancelCourierBooking(
      { shopId: world.shopId, shopOrderNumber: world.shopOrder.number, reason: null },
      { actor: vendor(world), idempotency: null, present: (shipment) => shipment }
    )
    // The page showed the shop's own request; the customer's has replaced it since.
    await ask(world)
    const response = await record(world, 'cancelled', { 'Idempotency-Key': key() }, 'vendor')
    assert.equal(response.status, 409, response.text)
    assert.equal(response.body.code, 'INVALID_STATE_TRANSITION')
    const after = await state(world)
    assert.equal(after.shopOrder.status, 'accepted')
    assert.equal(after.parcels[0].cancel_requested_by, 'shop_order')
  })

  test('T-FUL-115 the order page says whether the shop may record it', async ({ assert }) => {
    const { world } = await bookedWorld(courier)
    const platform = await askedOnPlatform()
    await ask(world)
    for (const [each, expected] of [
      [world, true],
      [platform, false],
    ] as const) {
      const browser = await signIn(each.ownerId)
      const read = await send(
        browser,
        'GET',
        `/api/v1/seller/shops/${each.slug}/orders/${each.shopOrder.number}`
      )
      assert.equal(read.status, 200, read.text)
      assert.equal(read.body.data.shipment.cancellation_recordable, expected)
    }
  })
})
