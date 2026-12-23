import { ORDER_LOOKUP_PER_NUMBER_HOUR } from '#modules/platform/rate_limits'
import { insertEncryptedPickupAddress, insertNcmAccount } from '#tests/support/courier'
import type { JobEnvelope, JobPayloads } from '#modules/platform/jobs'
import { captureEmails } from '#tests/support/email'
import { sendEmail } from '#modules/notifications/jobs/send_email'
import { dispatchNotification } from '#modules/notifications/jobs/dispatch'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import type { Group } from '@japa/runner/core'
import db from '@adonisjs/lucid/services/db'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import {
  PHONE,
  call,
  customer,
  forgetMade,
  placedAccountOrder,
  placedGuestOrder,
  visitor,
} from '#tests/support/checkout'
import { key } from '#tests/support/courier_http'
import { queued, useJobBoss } from '#tests/support/jobs'

/*
 * T-ORD-113 and T-ORD-114 (docs/06 §13.4; 05 §6.1; 01 FR-ORD-002, extended
 * 2026-12-14; 07 §4.6): a customer cancels a package before it is dispatched.
 * Signed in, their own order; a guest, the order their browser looked up, with
 * its mobile number again. The stock is given back, the cash is no longer due,
 * and the shop and the customer are told.
 */

const mine = (number: string) => `/api/v1/me/orders/${number}/shop-orders/${number}-1/cancel`
const theirs = (number: string) => `/api/v1/orders/${number}/shop-orders/${number}-1/cancel`
const lookup = '/api/v1/orders/lookup'
const withKey = () => ({ 'Idempotency-Key': key() })

const shopOrderOf = (number: string) =>
  db.from('shop_orders').where('number', `${number}-1`).firstOrFail()

async function after(number: string) {
  const shopOrder = await shopOrderOf(number)
  const payment = await db.from('payments').where('shop_order_id', shopOrder.id).firstOrFail()
  const lines = await db.from('order_items').where('shop_order_id', shopOrder.id)
  const reservations = await db.from('inventory_reservations').whereIn(
    'order_item_id',
    lines.map((line) => line.id)
  )
  const events = await db
    .from('order_events')
    .where({ shop_order_id: shopOrder.id, type: 'shop_order.cancelled' })
  const jobs = await queued<{ event: string; shop_order_id?: string }>('notifications.dispatch')
  const stock = await db.from('inventory_items').whereIn(
    'variant_id',
    lines.map((line) => line.variant_id)
  )
  const audit = await db
    .from('audit_logs')
    .where({ action: 'shop_order.cancel', subject_id: shopOrder.id })
  return {
    stock,
    audit,
    shopOrder,
    payment,
    lines,
    reservations,
    events,
    notices: jobs
      .map((job) => job.data)
      .filter((job) => job.shop_order_id === shopOrder.id && job.event.includes('cancel'))
      .map((job) => job.event)
      .sort(),
  }
}

async function assertCancelled(assert: Assert, number: string) {
  const rows = await after(number)
  assert.deepEqual(
    [rows.shopOrder.status, rows.shopOrder.cancel_reason],
    ['cancelled', 'customer_cancelled']
  )
  assert.isNotNull(rows.shopOrder.cancelled_at)
  assert.equal(rows.payment.status, 'cancelled')
  for (const line of rows.lines) assert.equal(line.cancelled_quantity, line.quantity)
  for (const reservation of rows.reservations) assert.equal(reservation.status, 'released')
  // Only the fixture's own reserved unit of black M is left: nothing of this order's three.
  assert.equal(
    rows.stock.reduce((sum, item) => sum + Number(item.reserved), 0),
    1
  )
  assert.lengthOf(rows.audit, 1)
  assert.isNotNull(rows.audit[0].ip_hash)
  assert.lengthOf(rows.events, 1)
  assert.equal(rows.events[0].data.customer_reason, 'changed_mind')
  assert.deepEqual(rows.notices, ['shop_order.cancelled', 'shop_order.customer_cancelled'])
}

async function accept(number: string) {
  await db
    .from('shop_orders')
    .where('number', `${number}-1`)
    .update({ status: 'accepted', accepted_at: db.raw('now()') })
}

// Statuses only a courier parcel can be in: it names an account, a pickup and the cash.
const COURIER_STATUSES = ['booking_requested', 'booking_failed', 'needs_reconciliation', 'booked']

async function courierColumns(shopId: string, number: string, status: string) {
  return {
    logistics_account_id: await insertNcmAccount(shopId),
    pickup_address_id: await insertEncryptedPickupAddress(shopId),
    merchant_reference: `${number}-1-S1`,
    cod_amount_minor: 1000,
    ...(status === 'booked' ? { external_shipment_id: number, booked_at: db.raw('now()') } : {}),
  }
}

async function parcel(number: string, status: string) {
  const shopOrder = await shopOrderOf(number)
  await db.table('shipments').insert({ shop_order_id: shopOrder.id, shop_id: shopOrder.shop_id })
  if (status !== 'pending') {
    await db
      .from('shipments')
      .where('shop_order_id', shopOrder.id)
      .update({
        status,
        ...(status === 'shipped'
          ? { courier_name: 'Own courier', shipped_at: db.raw('now()'), attempt_count: 1 }
          : {}),
        ...(COURIER_STATUSES.includes(status)
          ? await courierColumns(shopOrder.shop_id, number, status)
          : {}),
      })
  }
}

function useChecks(group: Group) {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    resetDeliveryFeeCache()
    resetCheckoutStatusCache()
  })
  group.each.teardown(forgetMade)
}

test.group('T-ORD-113 a signed-in customer cancels a package', (group) => {
  useChecks(group)

  test('T-ORD-113 before the shop accepts: cancelled, stock back, nothing to pay, both told', async ({
    assert,
  }) => {
    const order = await placedAccountOrder()
    const headers = withKey()
    const cancelled = await call(
      order.client,
      'POST',
      mine(order.number),
      { reason: 'changed_mind' },
      headers
    )
    assert.equal(cancelled.status, 200, cancelled.text)
    assert.deepEqual(cancelled.body.data, { number: `${order.number}-1`, status: 'cancelled' })
    await assertCancelled(assert, order.number)

    // The same key answers again without cancelling twice.
    const replay = await call(
      order.client,
      'POST',
      mine(order.number),
      { reason: 'changed_mind' },
      headers
    )
    assert.equal(replay.status, 200, replay.text)
    const rows = await after(order.number)
    assert.lengthOf(rows.events, 1)
  })

  test('T-ORD-113 once accepted, until the parcel leaves', async ({ assert }) => {
    const order = await placedAccountOrder()
    await accept(order.number)
    await parcel(order.number, 'packed')
    const cancelled = await call(
      order.client,
      'POST',
      mine(order.number),
      { reason: 'changed_mind' },
      withKey()
    )
    assert.equal(cancelled.status, 200, cancelled.text)
    await assertCancelled(assert, order.number)
  })

  test('T-ORD-113 a booking the courier refused ends with the order, and no new parcel is opened', async ({
    assert,
  }) => {
    const order = await placedAccountOrder()
    await accept(order.number)
    await parcel(order.number, 'booking_failed')
    const cancelled = await call(
      order.client,
      'POST',
      mine(order.number),
      { reason: 'changed_mind' },
      withKey()
    )
    assert.equal(cancelled.status, 200, cancelled.text)
    await assertCancelled(assert, order.number)
    const shopOrder = await shopOrderOf(order.number)
    const parcels = await db.from('shipments').where('shop_order_id', shopOrder.id)
    assert.deepEqual(
      parcels.map((row) => row.status),
      ['cancelled']
    )
  })

  test('T-ORD-113 while the courier booking is being sent, it is refused', async ({ assert }) => {
    for (const status of ['booking_requested', 'needs_reconciliation']) {
      const order = await placedAccountOrder()
      await accept(order.number)
      await parcel(order.number, status)
      const response = await call(
        order.client,
        'POST',
        mine(order.number),
        { reason: 'changed_mind' },
        withKey()
      )
      assert.equal(response.status, 409, `${status}: ${response.text}`)
      const rows = await after(order.number)
      assert.equal(rows.shopOrder.status, 'accepted', status)
      assert.equal(rows.payment.status, 'awaiting_collection', status)
    }
  })

  test('T-ORD-113 a dispatched package is refused and nothing changes', async ({ assert }) => {
    const order = await placedAccountOrder()
    await accept(order.number)
    await parcel(order.number, 'shipped')
    const response = await call(
      order.client,
      'POST',
      mine(order.number),
      { reason: 'changed_mind' },
      withKey()
    )
    assert.equal(response.status, 409, response.text)
    assert.equal(response.body.code, 'INVALID_STATE_TRANSITION')
    const rows = await after(order.number)
    assert.equal(rows.shopOrder.status, 'accepted')
    assert.equal(rows.payment.status, 'awaiting_collection')
  })

  test('T-ORD-113 another customer’s order is the 404 of an unknown one; a reason is required', async ({
    assert,
  }) => {
    const order = await placedAccountOrder()
    const other = await customer()
    const foreign = await call(
      other.client,
      'POST',
      mine(order.number),
      { reason: 'changed_mind' },
      withKey()
    )
    assert.equal(foreign.status, 404, foreign.text)
    const unknown = await call(
      other.client,
      'POST',
      mine('DN-ZZZZZZZ'),
      { reason: 'changed_mind' },
      withKey()
    )
    assert.equal(unknown.status, 404, unknown.text)
    const noReason = await call(order.client, 'POST', mine(order.number), {}, withKey())
    assert.equal(noReason.status, 422, noReason.text)
    const extra = await call(
      order.client,
      'POST',
      mine(order.number),
      { reason: 'other', phone: PHONE },
      withKey()
    )
    assert.equal(extra.status, 422, extra.text)
    const shopOrder = await shopOrderOf(order.number)
    assert.equal(shopOrder.status, 'awaiting_acceptance')
  })
})

test.group('T-ORD-114 a guest cancels a package from the tracking page', (group) => {
  useChecks(group)

  async function tracking() {
    const order = await placedGuestOrder()
    const browser = await visitor()
    const found = await call(browser, 'POST', lookup, {
      order_number: order.number,
      phone: PHONE,
    })
    if (found.status !== 200) throw new Error(`lookupOrder answered ${found.status}`)
    return { ...order, browser }
  }

  test('T-ORD-114 with the order’s mobile number again, the package is cancelled', async ({
    assert,
  }) => {
    const order = await tracking()
    const response = await call(
      order.browser,
      'POST',
      theirs(order.number),
      { reason: 'changed_mind', phone: PHONE },
      withKey()
    )
    assert.equal(response.status, 200, response.text)
    assert.deepEqual(response.body.data, { number: `${order.number}-1`, status: 'cancelled' })
    await assertCancelled(assert, order.number)
  })

  test('T-ORD-114 the browser that placed the order can cancel it too', async ({ assert }) => {
    const order = await placedGuestOrder()
    const response = await call(
      order.client,
      'POST',
      theirs(order.number),
      { reason: 'changed_mind', phone: PHONE },
      withKey()
    )
    assert.equal(response.status, 200, response.text)
    await assertCancelled(assert, order.number)
  })

  test('T-ORD-114 after the session ended, a lookup and the same call again cancel the package', async ({
    assert,
  }) => {
    const order = await tracking()
    // An anonymous session ends after 2 hours; only the tests' own browsers are in this table.
    await db.from('sessions').whereNull('user_id').delete()
    const headers = withKey()
    const cancel = () =>
      call(
        order.browser,
        'POST',
        theirs(order.number),
        { reason: 'changed_mind', phone: PHONE },
        headers
      )
    const stale = await cancel()
    assert.deepEqual([stale.status, stale.body.code], [403, 'FORBIDDEN'])
    // What the dialog does (`foundAgain`): the 403 brought a new token, but not the order.
    const found = await call(order.browser, 'POST', lookup, {
      order_number: order.number,
      phone: PHONE,
    })
    assert.equal(found.status, 200, found.text)
    const again = await cancel()
    assert.equal(again.status, 200, again.text)
    await assertCancelled(assert, order.number)
  })

  test('T-ORD-114 a new session that something else brought finds nothing until the order is looked up', async ({
    assert,
  }) => {
    const order = await tracking()
    await db.from('sessions').whereNull('user_id').delete()
    // Another page of the site: a fresh token, and a session that lists no order.
    await order.browser.browser.request('/track')
    const headers = withKey()
    const cancel = (phone: string) =>
      call(order.browser, 'POST', theirs(order.number), { reason: 'changed_mind', phone }, headers)
    const missed = await cancel(PHONE)
    assert.deepEqual([missed.status, missed.body.code], [404, 'NOT_FOUND'])
    const found = await call(order.browser, 'POST', lookup, {
      order_number: order.number,
      phone: PHONE,
    })
    assert.equal(found.status, 200, found.text)
    const again = await cancel(PHONE)
    assert.equal(again.status, 200, again.text)
    await assertCancelled(assert, order.number)
  })

  test('T-ORD-114 after five wrong numbers the sixth try waits', async ({ assert }) => {
    const order = await tracking()
    const answers: number[] = []
    for (let attempt = 1; attempt <= 6; attempt++) {
      const response = await call(
        order.browser,
        'POST',
        theirs(order.number),
        { reason: 'changed_mind', phone: `980000000${attempt}` },
        withKey()
      )
      answers.push(response.status)
    }
    assert.deepEqual(answers, [404, 404, 404, 404, 404, 429])
  })

  test('T-ORD-114 strangers who know only the order number cannot use up the buyer’s tries', async ({
    assert,
  }) => {
    const order = await tracking()
    // As many as the order's own limit, each from a network of its own.
    for (let n = 0; n < ORDER_LOOKUP_PER_NUMBER_HOUR; n++) {
      const stranger = await visitor()
      const response = await call(
        stranger,
        'POST',
        theirs(order.number),
        { reason: 'changed_mind', phone: '9800000000' },
        withKey()
      )
      assert.equal(response.status, 404, response.text)
    }
    const response = await call(
      order.browser,
      'POST',
      theirs(order.number),
      { reason: 'changed_mind', phone: PHONE },
      withKey()
    )
    assert.equal(response.status, 200, response.text)
  })

  test('T-ORD-114 a wrong number, or a browser that never looked it up, finds nothing', async ({
    assert,
  }) => {
    const order = await tracking()
    const wrong = await call(
      order.browser,
      'POST',
      theirs(order.number),
      { reason: 'changed_mind', phone: '9800000000' },
      withKey()
    )
    assert.equal(wrong.status, 404, wrong.text)
    const stranger = await visitor()
    const unseen = await call(
      stranger,
      'POST',
      theirs(order.number),
      { reason: 'changed_mind', phone: PHONE },
      withKey()
    )
    assert.equal(unseen.status, 404, unseen.text)
    const account = await customer()
    const signedIn = await call(
      account.client,
      'POST',
      theirs(order.number),
      { reason: 'changed_mind', phone: PHONE },
      withKey()
    )
    assert.equal(signedIn.status, 404, signedIn.text)
    const shopOrder = await shopOrderOf(order.number)
    assert.equal(shopOrder.status, 'awaiting_acceptance')
  })
})

test.group('T-ORD-113 the emails of a cancellation', (group) => {
  group.each.setup(() => forgetMade())

  test('T-ORD-113 the customer is told they cancelled, and the shop not to send it', async ({
    assert,
    cleanup,
  }) => {
    await useJobBoss()
    const emails = captureEmails()
    cleanup(emails.restore)
    const order = await placedAccountOrder()
    const response = await call(
      order.client,
      'POST',
      mine(order.number),
      { reason: 'changed_mind' },
      withKey()
    )
    assert.equal(response.status, 200, response.text)

    const cancellations = ['shop_order.cancelled', 'shop_order.customer_cancelled']
    const jobs = await queued<JobPayloads['notifications.dispatch'] & JobEnvelope>(
      'notifications.dispatch'
    )
    for (const job of jobs.filter((one) => cancellations.includes(one.data.event))) {
      await dispatchNotification(job.data)
    }
    const sends = await queued<JobPayloads['notifications.send_email'] & JobEnvelope>(
      'notifications.send_email'
    )
    for (const job of sends) await sendEmail(job.data)

    const { sent } = emails.fake
    const toCustomer = sent.filter((one) => one.template === 'shop_order.cancelled.customer')
    assert.lengthOf(toCustomer, 1)
    assert.include(toCustomer[0].text, `You cancelled your parcel ${order.number}-1`)
    assert.include(toCustomer[0].text, 'You owe nothing for it.')

    // The owner and the shop's contact address, as the "new order" email.
    const toShop = sent.filter((one) => one.template === 'shop_order.cancelled.shop')
    assert.lengthOf(toShop, 2)
    for (const email of toShop) {
      assert.include(email.text, `The customer cancelled order ${order.number}-1`)
      assert.include(email.text, 'Do not send it.')
      assert.include(email.html, `/orders/${order.number}-1`)
      assert.notInclude(email.text, PHONE)
    }
  })

  test('T-ORD-113 an "accepted" email not yet sent is dropped once the customer cancels', async ({
    assert,
    cleanup,
  }) => {
    await useJobBoss()
    const emails = captureEmails()
    cleanup(emails.restore)
    const order = await placedAccountOrder()
    await accept(order.number)
    const shopOrder = await shopOrderOf(order.number)
    const response = await call(
      order.client,
      'POST',
      mine(order.number),
      { reason: 'changed_mind' },
      withKey()
    )
    assert.equal(response.status, 200, response.text)

    // The acceptance's job runs late, after the cancellation.
    await dispatchNotification({
      event: 'shop_order.accepted',
      shop_order_id: shopOrder.id,
      request_id: null,
      causation_id: null,
    })
    const sends = await queued<JobPayloads['notifications.send_email'] & JobEnvelope>(
      'notifications.send_email'
    )
    for (const job of sends) await sendEmail(job.data)
    assert.notInclude(
      emails.fake.sent.map((one) => one.template),
      'shop_order.accepted.customer'
    )
  })
})
