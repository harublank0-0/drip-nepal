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
  return {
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
    assert.equal(cancelled.body.data.shop_orders[0].status, 'cancelled')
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
    assert.deepEqual(response.body.data, { number: order.number, url: `/track/${order.number}` })
    await assertCancelled(assert, order.number)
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
})
