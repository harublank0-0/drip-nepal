import type { Assert } from '@japa/assert'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { appUrl } from '#config/app'
import { bookCourierShipment } from '#modules/orders/actions/book_courier_shipment'
import {
  cancelCourierBooking,
  resolveCourierBooking,
} from '#modules/orders/actions/courier_bookings'
import { storeCourierCallback } from '#modules/orders/actions/receive_courier_callback'
import { bookCourierShipmentJob } from '#modules/orders/jobs/book_courier_shipment'
import { processCourierEventJob } from '#modules/orders/jobs/process_courier_event'
import { dispatchNotification } from '#modules/notifications/jobs/dispatch'
import { sendEmail } from '#modules/notifications/jobs/send_email'
import type { Actor } from '#modules/platform/actor'
import type { JobEnvelope, JobPayloads } from '#modules/platform/jobs'
import {
  courierWorld,
  fakeCourier,
  NO_RETURN,
  notOwnShop,
  reading,
  RECIPIENT,
  type CourierWorld,
  type FakeCourier,
} from '#tests/support/courier'
import { captureEmails } from '#tests/support/email'
import { FIRST_TRY, LAST_TRY, queued, useJobBoss } from '#tests/support/jobs'

/*
 * T-NOT-013: the shop is told what a courier did when it must act on it (05 §6.3): a booking the
 * courier refused for good, with its reason, and a returned parcel that is back. Each goes to the
 * owner and the contact address once for a parcel, in the transaction of the change, and is dropped
 * when nothing is left to do as it is sent. Neither names the customer (07 §5.2).
 */
type Dispatch = JobPayloads['notifications.dispatch'] & JobEnvelope
type Send = JobPayloads['notifications.send_email'] & JobEnvelope
type Notice = 'shop_order.booking_failed' | 'shop_order.parcel_returned'

const vendor = (world: CourierWorld): Actor => ({
  type: 'shop_member',
  userId: world.ownerId,
  role: `shop:${world.shopId}:owner`,
  requestId: null,
})

async function book(world: CourierWorld) {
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
    { actor: vendor(world), idempotency: null, present: (shipment) => shipment }
  )
}

async function runBooking(world: CourierWorld, attempt = FIRST_TRY) {
  const live = await db
    .from('shipments')
    .where('shop_order_id', world.shopOrder.id)
    .whereNot('status', 'cancelled')
    .firstOrFail()
  return bookCourierShipmentJob({ shipment_id: live.id, shop_id: world.shopId }, attempt)
}

const cancelBooking = (world: CourierWorld) =>
  cancelCourierBooking(
    { shopId: world.shopId, shopOrderNumber: world.shopOrder.number, reason: null },
    { actor: vendor(world), idempotency: null, present: (s) => s }
  )

const REFUSED = {
  outcome: 'refused' as const,
  error: { code: 'invalid_phone' as const, httpStatus: 400, fields: ['phone'], retryable: false },
}

const UNKNOWN = {
  outcome: 'unknown' as const,
  error: { code: 'timeout' as const, httpStatus: null, fields: [], retryable: false },
}

// Staff looked at the courier's portal and say how an unknown booking ended.
async function staffResolve(world: CourierWorld, outcome: 'booked' | 'booking_failed') {
  const [member] = await db
    .table('users')
    .insert({
      email: `staff-${world.shipmentId}@example.com`,
      full_name: 'Staff',
      password_hash: 'x',
    })
    .returning('id')
  await resolveCourierBooking(
    {
      shopOrderNumber: world.shopOrder.number,
      outcome,
      externalShipmentId: outcome === 'booked' ? '9001' : null,
      note: 'Checked on the NCM portal',
    },
    {
      actor: {
        type: 'platform_staff',
        userId: member.id,
        role: 'platform:support_agent',
        requestId: null,
      },
      ownShop: notOwnShop,
      idempotency: null,
      present: (shown) => shown,
    }
  )
}

async function noticesOf(world: CourierWorld, event: Notice) {
  const jobs = await queued<Dispatch>('notifications.dispatch')
  return jobs
    .map((job) => job.data)
    .filter((data) => data.event === event && data.shop_order_id === world.shopOrder.id)
}

async function sendsOf(notice: Dispatch) {
  const outcome = await dispatchNotification(notice)
  if (outcome.kind !== 'queued') throw new Error(`dispatch gave ${outcome.kind}`)
  const jobs = await queued<Send>('notifications.send_email')
  return jobs.map((job) => job.data).filter((job) => outcome.deliveryIds.includes(job.delivery_id))
}

// The courier's history as it reads now, and a run of the job over it.
async function courierSays(courier: FakeCourier, world: CourierWorld, labels: string[]) {
  const row = await db.from('shipments').where('id', world.shipmentId).firstOrFail()
  const id = row.external_shipment_id as string
  // A reading the courier gave before keeps its time, or it would be another reading.
  const before = courier.script.history.get(id) ?? []
  courier.script.history.set(
    id,
    labels.map((label, index) => before[index] ?? reading(id, label, 60 - index))
  )
  courier.script.detail.set(id, { externalShipmentId: id, ...NO_RETURN, returnedToVendor: null })
  await storeCourierCallback({
    providerCode: 'ncm',
    accountId: world.accountId,
    accountStatus: 'active',
    rawBody: JSON.stringify({
      event: 'rtv_delivery',
      order_id: Number(id),
      status: labels.at(-1),
      timestamp: new Date().toISOString(),
    }),
    requestId: null,
  })
  const jobs = await queued<{ courier_event_id: string | null }>('orders.process_courier_event')
  await processCourierEventJob(
    {
      shipment_id: world.shipmentId,
      shop_id: world.shopId,
      courier_event_id: jobs.at(-1)!.data.courier_event_id,
    },
    FIRST_TRY
  )
}

async function statusOf(world: CourierWorld) {
  const row = await db.from('shipments').where('id', world.shipmentId).firstOrFail()
  return row.status as string
}

test.group('T-NOT-013 the shop is told what a courier did', (group) => {
  let emails: ReturnType<typeof captureEmails>
  let courier: FakeCourier
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    emails = captureEmails()
    courier = fakeCourier()
    return () => {
      courier.restore()
      emails.restore()
    }
  })

  // The two emails of a notice, sent; and what every email to a shop keeps to.
  async function assertSent(
    assert: Assert,
    world: CourierWorld,
    notice: Dispatch,
    subject: string
  ) {
    const shop = await db.from('shops').where('id', world.shopId).firstOrFail()
    const owner = await db.from('users').where('id', world.ownerId).firstOrFail()
    for (const job of await sendsOf(notice)) {
      const outcome = await sendEmail(job)
      assert.equal(outcome.kind, 'sent')
    }
    assert.sameMembers(
      emails.fake.sent.map((message) => message.to),
      [owner.email, shop.contact_email]
    )
    const link = new URL(
      `/seller/${world.slug}/orders/${world.shopOrder.number}`,
      appUrl
    ).toString()
    for (const message of emails.fake.sent) {
      assert.equal(message.subject, subject)
      for (const part of [message.text, message.html]) {
        assert.include(part, link)
        for (const personal of [RECIPIENT.name, RECIPIENT.digits, RECIPIENT.area]) {
          assert.notInclude(part, personal)
        }
      }
    }
    return emails.fake.sent.map((message) => message.text)
  }

  test('T-NOT-013 a booking refused for good emails the shop once, with the reason', async ({
    assert,
  }) => {
    const world = await courierWorld()
    courier.script.book.push(REFUSED)
    await book(world)
    assert.equal(await runBooking(world), 'booking_failed')
    const notices = await noticesOf(world, 'shop_order.booking_failed')
    assert.lengthOf(notices, 1)
    const texts = await assertSent(
      assert,
      world,
      notices[0],
      `Order ${world.shopOrder.number}: the courier booking didn't go through`
    )
    for (const text of texts) assert.include(text, "it doesn't accept the customer's phone number")
    const replay = await dispatchNotification(notices[0])
    assert.equal(replay.kind, 'duplicate')

    // Booked again and refused again: another parcel, and news of its own.
    await cancelBooking(world)
    courier.script.book.push(REFUSED)
    await book(world)
    assert.equal(await runBooking(world), 'booking_failed')
    const all = await noticesOf(world, 'shop_order.booking_failed')
    assert.lengthOf(all, 2)
    const second = await dispatchNotification(all[1])
    assert.equal(second.kind, 'queued')
  })

  test('T-NOT-013 a refusal that is tried again, or a booking that goes through, emails nobody', async ({
    assert,
  }) => {
    const world = await courierWorld()
    courier.script.book.push({
      outcome: 'refused',
      error: { code: 'rate_limited', httpStatus: 429, fields: [], retryable: true },
    })
    await book(world)
    await assert.rejects(() => runBooking(world))
    assert.equal(await runBooking(world, LAST_TRY), 'booked')
    assert.isEmpty(await noticesOf(world, 'shop_order.booking_failed'))
  })

  test('T-NOT-013 an unknown booking emails the shop once staff settle it as failed, and not when they find it booked', async ({
    assert,
  }) => {
    const world = await courierWorld()
    courier.script.book.push(UNKNOWN)
    await book(world)
    assert.equal(await runBooking(world), 'needs_reconciliation')
    assert.isEmpty(await noticesOf(world, 'shop_order.booking_failed'))
    await staffResolve(world, 'booking_failed')
    const notices = await noticesOf(world, 'shop_order.booking_failed')
    assert.lengthOf(notices, 1)
    const texts = await assertSent(
      assert,
      world,
      notices[0],
      `Order ${world.shopOrder.number}: the courier booking didn't go through`
    )
    // The courier refused nothing, so the email gives no reason of its own.
    for (const text of texts) assert.include(text, "The booking didn't go through.")

    const found = await courierWorld()
    courier.script.book.push(UNKNOWN)
    await book(found)
    await runBooking(found)
    await staffResolve(found, 'booked')
    assert.isEmpty(await noticesOf(found, 'shop_order.booking_failed'))
  })

  test('T-NOT-013 a failed booking the shop has already cancelled is not reported any more', async ({
    assert,
  }) => {
    const world = await courierWorld()
    courier.script.book.push(REFUSED)
    await book(world)
    await runBooking(world)
    const [notice] = await noticesOf(world, 'shop_order.booking_failed')
    const sends = await sendsOf(notice)
    await cancelBooking(world)
    for (const job of sends) {
      assert.deepEqual(await sendEmail(job), { kind: 'failed', reason: 'superseded' })
    }
    assert.isEmpty(emails.fake.sent)
  })

  test('T-NOT-013 a returned parcel that is back emails the shop once, however often the courier says so', async ({
    assert,
  }) => {
    const world = await courierWorld()
    await book(world)
    await runBooking(world)
    const back = ['Pickup Complete', 'Order Marked Return', 'RTV Delivered']
    await courierSays(courier, world, back)
    assert.equal(await statusOf(world), 'returning')
    const [notice, ...more] = await noticesOf(world, 'shop_order.parcel_returned')
    assert.isEmpty(more)
    const texts = await assertSent(
      assert,
      world,
      notice,
      `Order ${world.shopOrder.number}: confirm that the parcel is back`
    )
    for (const text of texts) assert.include(text, 'Confirm it came back')
    // The courier closes the parcel as `Delivered`: the same news.
    await courierSays(courier, world, [...back, 'Delivered'])
    const said = await noticesOf(world, 'shop_order.parcel_returned')
    assert.lengthOf(said, 2)
    for (const again of said) {
      const outcome = await dispatchNotification(again)
      assert.equal(outcome.kind, 'duplicate')
    }
  })

  test('T-NOT-013 a parcel that is not on its way back here yet is reported once the shop can confirm it', async ({
    assert,
  }) => {
    const world = await courierWorld()
    await book(world)
    await runBooking(world)
    await courierSays(courier, world, ['Pickup Complete', 'RTV Delivered'])
    assert.equal(await statusOf(world), 'shipped')
    assert.isEmpty(await noticesOf(world, 'shop_order.parcel_returned'))
    await courierSays(courier, world, ['Pickup Complete', 'RTV Delivered', 'Delivered'])
    assert.equal(await statusOf(world), 'returning')
    assert.lengthOf(await noticesOf(world, 'shop_order.parcel_returned'), 1)
  })

  test('T-NOT-013 a return on its way emails nobody, and one the shop has recorded is not reported any more', async ({
    assert,
  }) => {
    const world = await courierWorld()
    await book(world)
    await runBooking(world)
    await courierSays(courier, world, ['Pickup Complete', 'Order Marked Return'])
    assert.isEmpty(await noticesOf(world, 'shop_order.parcel_returned'))
    await courierSays(courier, world, ['Pickup Complete', 'Order Marked Return', 'RTV Delivered'])
    const [notice] = await noticesOf(world, 'shop_order.parcel_returned')
    const sends = await sendsOf(notice)
    await db
      .from('shop_orders')
      .where('id', world.shopOrder.id)
      .update({
        status: 'cancelled',
        cancel_reason: 'undeliverable',
        cancelled_at: db.raw('now()'),
      })
    for (const job of sends) {
      assert.deepEqual(await sendEmail(job), { kind: 'failed', reason: 'superseded' })
    }
    assert.isEmpty(emails.fake.sent)
  })
})
