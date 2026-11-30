import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { appUrl } from '#config/app'
import { hmacKeys } from '#config/crypto'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { keyedHash } from '#modules/platform/crypto/keyed_hash'
import type { JobEnvelope, JobPayloads } from '#modules/platform/jobs'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import { dispatchNotification } from '#modules/notifications/jobs/dispatch'
import { sendEmail } from '#modules/notifications/jobs/send_email'
import { formatNPR } from '#shared/format/money'
import {
  PHONE,
  PHONE_E164,
  PLACE,
  addLine,
  call,
  cartOfToken,
  cartOfUser,
  customer,
  forgetMade,
  guestPlaceBody,
  orderLines,
  placeBody,
  savedAddress,
  tee,
  tokenOf,
  visitor,
  type Tee,
} from '#tests/support/checkout'
import { key } from '#tests/support/courier_http'
import { captureEmails } from '#tests/support/email'
import { queued, useJobBoss } from '#tests/support/jobs'
import { captureLogs } from '#tests/support/logs'

/*
 * The order-placed emails (01 AC-FR-NOT-002-1, AC-FR-NOT-002-2, AC-FR-NOT-002-3,
 * AC-FR-CHK-005-3; 05 §4.3 step 9, §4.7; 04a §14.3; R1-S part 4f-iii). Orders are
 * placed through the real `placeOrder` over HTTP, which sends the
 * `notifications.dispatch` jobs; the handlers are called directly with the
 * queued payloads, and the `EmailSender` port is the capturing fake, as in
 * tests/functional/notifications/token_emails.spec.ts. The standard order is the
 * tee shop's black M twice and white M once at the valley's zone rate (10000, an
 * estimate of 0 to 1 day): 389700 of items, 399700 to pay, delivered to
 * Kathmandu.
 *
 * - T-NOT-002 (new), the customer's email: one `notification_deliveries` row (a
 *   signed-in order's names the user, a guest's names no user and no shop; the
 *   `dedupe_key`, the keyed hash of the address), one email to the address the
 *   order keeps, whose subject has the order number and whose text and HTML list
 *   the shop, the lines, the fee, the totals and the estimate and name no
 *   recipient, phone or street; a guest who gave no email gets no row.
 * - T-NOT-002, the shop's email: a row for the shop owner's account and one for
 *   the shop's contact address, each with its email, one row when the two
 *   addresses are the same, and no customer name, phone, email or street in it,
 *   with a link to the shop's seller area.
 * - T-NOT-002, a replayed dispatch inserts nothing new and sends nothing new
 *   (AC-FR-NOT-002-3); an order or shop order that does not exist gets no row; and
 *   a row whose address is gone or changed before the send fails without sending.
 *
 * The limiter store commits on its own connection, so each test deletes the keys
 * it made (docs/10 §3.3).
 */

const TOTAL = 399700
const LANDMARK = 'Near the Garden of Dreams'
const RECIPIENT = 'Sita Shrestha'
const AREA = 'Thamel'

type Dispatch = JobPayloads['notifications.dispatch'] & JobEnvelope
type Send = JobPayloads['notifications.send_email'] & JobEnvelope

type Placed = {
  t: Tee
  number: string
  orderId: string
  shopOrderIds: string[]
}

// The order `number` and its shop orders, as the database has them.
async function placedOrder(t: Tee, number: string): Promise<Placed> {
  const order = await db.from('orders').where('number', number).firstOrFail()
  const shopOrders = await db.from('shop_orders').where('order_id', order.id).orderBy('number')
  return { t, number, orderId: order.id, shopOrderIds: shopOrders.map((row) => row.id as string) }
}

// A signed-in customer places the standard order.
async function signedInOrder() {
  const t = await tee()
  const { user, client } = await customer()
  const bmLine = await addLine(client, t.bm, 2)
  const wmLine = await addLine(client, t.wm, 1)
  await orderLines([bmLine, wmLine])
  const addressId = await savedAddress(client, { street_landmark: LANDMARK })
  const cart = await cartOfUser(user.id)
  const response = await call(client, 'POST', PLACE, placeBody(addressId, TOTAL, cart.version), {
    'Idempotency-Key': key(),
  })
  if (response.status !== 201) throw new Error(`placeOrder answered ${response.status}`)
  return { ...(await placedOrder(t, response.body.data.number)), user }
}

// A guest places the standard order, with the email they give or none.
async function guestOrder(email: string | null) {
  const t = await tee()
  const client = await visitor()
  const bmLine = await addLine(client, t.bm, 2)
  const wmLine = await addLine(client, t.wm, 1)
  await orderLines([bmLine, wmLine])
  const { token } = tokenOf(client)
  const cart = await cartOfToken(token)
  const body = guestPlaceBody(TOTAL, cart.version, {
    guest: { name: RECIPIENT, phone: PHONE, email, age_confirmed: true },
  })
  const response = await call(client, 'POST', PLACE, body, { 'Idempotency-Key': key() })
  if (response.status !== 201) throw new Error(`placeOrder answered ${response.status}`)
  return placedOrder(t, response.body.data.number)
}

// The `notifications.dispatch` jobs `placeOrder` queued for the order and for its shop orders.
async function eventsOf(placed: Placed) {
  const queuedJobs = await queued<Dispatch>('notifications.dispatch')
  const jobs = queuedJobs.map((job) => job.data)
  return {
    order: jobs.filter((job) => job.event === 'order.placed' && job.order_id === placed.orderId),
    shops: jobs.filter(
      (job) => job.event === 'shop_order.placed' && placed.shopOrderIds.includes(job.shop_order_id)
    ),
  }
}

// The `notifications.send_email` job of each delivery row, the one that dispatch queued.
async function sendJobsOf(deliveryIds: string[]) {
  const jobs = await queued<Send>('notifications.send_email')
  return deliveryIds.map((id) => {
    const found = jobs.filter((job) => job.data.delivery_id === id)
    if (found.length !== 1) throw new Error(`dispatch queued ${found.length} send jobs for a row`)
    return found[0].data
  })
}

// Dispatches an event; returns its outcome's rows and their send jobs.
async function dispatched(event: Dispatch) {
  const outcome = await dispatchNotification(event)
  if (outcome.kind !== 'queued') throw new Error(`dispatch gave ${outcome.kind}`)
  return { deliveryIds: outcome.deliveryIds, sends: await sendJobsOf(outcome.deliveryIds) }
}

// The delivery rows of an event, by the event ID its keys start with.
const rowsOf = (eventId: string) =>
  db
    .from('notification_deliveries')
    .where('dedupe_key', 'like', `${eventId}:%`)
    .orderBy('created_at')
    .orderBy('id')

const hashOf = (email: string) => keyedHash(hmacKeys.notifyAddress.release(), email)

async function emailOfUser(userId: string) {
  const user = await db.from('users').where('id', userId).firstOrFail()
  return user.email as string
}

// How a send job ended: `sent`, or `failed` with its reason in the outcome.
async function sendKind(send: Send) {
  const outcome = await sendEmail(send)
  return outcome.kind
}

// What an order email must never print of the recipient, who is the one in the address.
const RECIPIENT_DATA = [RECIPIENT, PHONE, PHONE_E164, AREA, LANDMARK]

test.group('T-NOT-002 the order-placed emails', (group) => {
  let emails: ReturnType<typeof captureEmails>
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    resetDeliveryFeeCache()
    resetCheckoutStatusCache()
    emails = captureEmails()
    return () => {
      emails.restore()
      resetDeliveryFeeCache()
      resetCheckoutStatusCache()
    }
  })
  group.each.teardown(forgetMade)

  test('T-NOT-002 a signed-in order gives one row naming the customer and one email, grouped by shop, to the address the order keeps [AC-FR-NOT-002-1, AC-FR-CHK-005-3]', async ({
    assert,
  }) => {
    const placed = await signedInOrder()
    const { user } = placed
    const events = await eventsOf(placed)
    assert.lengthOf(events.order, 1)

    const { deliveryIds, sends } = await dispatched(events.order[0])
    assert.lengthOf(deliveryIds, 1)
    const rows = await rowsOf(placed.orderId)
    assert.lengthOf(rows, 1)
    assert.deepInclude(rows[0], {
      id: deliveryIds[0],
      dedupe_key: `${placed.orderId}:order.placed.customer:${user.id}`,
      channel: 'email',
      template: 'order.placed.customer',
      recipient_user_id: user.id,
      shop_id: null,
      status: 'queued',
      attempts: 0,
    })
    assert.deepEqual(rows[0].to_address_hash, hashOf(user.email))
    assert.include(sends[0], {
      event: 'order.placed',
      order_id: placed.orderId,
      causation_id: placed.orderId,
    })

    const outcome = await sendEmail(sends[0])
    assert.equal(outcome.kind, 'sent')
    assert.lengthOf(emails.fake.sent, 1)
    const [message] = emails.fake.sent
    assert.equal(message.to, user.email)
    assert.equal(message.template, 'order.placed.customer')
    assert.equal(message.subject, `Your DripNepal order ${placed.number}`)
    assert.equal(message.idempotencyKey, deliveryIds[0])

    // The shop, the lines, the fee, the totals and the estimate, in both parts.
    const shopOrderNumber = `${placed.number}-1`
    const wanted = [
      placed.t.w.shop.name,
      shopOrderNumber,
      'Organic cotton crew tee',
      'Colour: Black / Size: M',
      'Colour: White / Size: M',
      formatNPR(259800),
      formatNPR(129900),
      formatNPR(10000),
      formatNPR(TOTAL),
      'Kathmandu',
    ]
    for (const part of [message.text, message.html]) {
      for (const text of wanted) assert.include(part, text)
      assert.isBelow(part.indexOf('Colour: Black'), part.indexOf('Colour: White'))
    }
    assert.include(message.text, `2 x Organic cotton crew tee: ${formatNPR(259800)}`)
    assert.include(message.text, `1 x Organic cotton crew tee: ${formatNPR(129900)}`)
    assert.include(message.text, `Delivery: ${formatNPR(10000)}`)
    assert.include(message.text, `To pay when this parcel arrives: ${formatNPR(TOTAL)}`)
    assert.include(message.text, 'Estimated delivery: 0 to 1 day')
    assert.include(message.text, `Total to pay in cash: ${formatNPR(TOTAL)}`)
    assert.include(message.text, 'Each shop sends its own parcel')
    assert.include(message.text, 'cash')

    // No recipient, phone or street; no link, since no order page exists yet.
    const forbidden = [...RECIPIENT_DATA, ...(user.fullName ? [user.fullName] : [])]
    for (const part of [message.subject, message.text, message.html]) {
      for (const text of forbidden) assert.notInclude(part, text)
    }
    assert.notMatch(message.text, /https?:\/\//)
    assert.notInclude(message.html, 'href=')

    const sent = await db.from('notification_deliveries').where('id', deliveryIds[0]).firstOrFail()
    assert.include(sent, { status: 'sent', attempts: 1, provider_message_id: 'fake-1' })
  })

  test('T-NOT-002 a guest order with an email gives one row with no user and no shop and one email to that address [AC-FR-NOT-002-1]', async ({
    assert,
  }) => {
    const email = `guest-${randomUUID()}@example.com`
    const placed = await guestOrder(email)
    const events = await eventsOf(placed)
    assert.lengthOf(events.order, 1)

    const { deliveryIds, sends } = await dispatched(events.order[0])
    const rows = await rowsOf(placed.orderId)
    assert.lengthOf(rows, 1)
    assert.deepInclude(rows[0], {
      id: deliveryIds[0],
      dedupe_key: `${placed.orderId}:order.placed.customer:guest`,
      template: 'order.placed.customer',
      recipient_user_id: null,
      shop_id: null,
      status: 'queued',
    })
    assert.deepEqual(rows[0].to_address_hash, hashOf(email))

    assert.equal(await sendKind(sends[0]), 'sent')
    assert.lengthOf(emails.fake.sent, 1)
    const [message] = emails.fake.sent
    assert.equal(message.to, email)
    assert.equal(message.subject, `Your DripNepal order ${placed.number}`)
    assert.include(message.text, `${placed.number}-1`)
    assert.include(message.text, `To pay when this parcel arrives: ${formatNPR(TOTAL)}`)
    for (const part of [message.text, message.html]) {
      for (const text of RECIPIENT_DATA) assert.notInclude(part, text)
    }
  })

  test('T-NOT-002 a guest order without an email gives no row and a warning with IDs only; the order stands', async ({
    assert,
  }) => {
    const placed = await guestOrder(null)
    const events = await eventsOf(placed)
    assert.lengthOf(events.order, 1)

    const outcomes: unknown[] = []
    const lines = await captureLogs(async () => {
      outcomes.push(await dispatchNotification(events.order[0]))
    })
    assert.deepEqual(outcomes, [{ kind: 'dropped', reason: 'no_address' }])
    assert.lengthOf(await rowsOf(placed.orderId), 0)
    const warning = lines.find((line) => line.fields.event === 'notifications.email_not_sent')
    assert.isDefined(warning)
    assert.include(warning!.fields, {
      queue: 'notifications.dispatch',
      order_id: placed.orderId,
      reason: 'no_address',
    })
    const order = await db.from('orders').where('id', placed.orderId).firstOrFail()
    assert.equal(order.status, 'placed')
    assert.isNull(order.customer_email_snapshot)
    assert.lengthOf(emails.fake.sent, 0)
  })

  test("T-NOT-002 a shop order gives a row for the shop owner and one for the shop's contact address, each with its email, and no customer data [AC-FR-NOT-002-2]", async ({
    assert,
  }) => {
    const placed = await signedInOrder()
    const { user, t } = placed
    const events = await eventsOf(placed)
    assert.lengthOf(events.shops, 1)
    const [shopOrderId] = placed.shopOrderIds
    const { shop } = t.w
    const ownerEmail = await emailOfUser(shop.ownerId)

    const { deliveryIds, sends } = await dispatched(events.shops[0])
    assert.lengthOf(deliveryIds, 2)
    const rows = await rowsOf(shopOrderId)
    assert.lengthOf(rows, 2)
    const owner = rows.find((row) => row.recipient_user_id === shop.ownerId)!
    const contact = rows.find((row) => row.shop_id === shop.shopId)!
    assert.deepInclude(owner, {
      dedupe_key: `${shopOrderId}:shop_order.placed.shop:${shop.ownerId}`,
      template: 'shop_order.placed.shop',
      shop_id: null,
      status: 'queued',
    })
    assert.deepEqual(owner.to_address_hash, hashOf(ownerEmail))
    assert.deepInclude(contact, {
      dedupe_key: `${shopOrderId}:shop_order.placed.shop:shop-${shop.shopId}`,
      template: 'shop_order.placed.shop',
      recipient_user_id: null,
      status: 'queued',
    })
    assert.deepEqual(contact.to_address_hash, hashOf(shop.contactEmail))
    for (const send of sends) {
      assert.include(send, {
        event: 'shop_order.placed',
        shop_order_id: shopOrderId,
        causation_id: shopOrderId,
      })
    }

    for (const send of sends) assert.equal(await sendKind(send), 'sent')
    assert.sameMembers(
      emails.fake.sent.map((message) => message.to),
      [ownerEmail, shop.contactEmail]
    )
    const link = new URL(`/seller/${shop.slug}`, appUrl).toString()
    const forbidden = [...RECIPIENT_DATA, user.email, ...(user.fullName ? [user.fullName] : [])]
    for (const message of emails.fake.sent) {
      assert.equal(message.template, 'shop_order.placed.shop')
      assert.equal(message.subject, `New order ${placed.number}-1`)
      for (const part of [message.text, message.html]) {
        assert.include(part, `${placed.number}-1`)
        assert.include(part, 'Organic cotton crew tee')
        assert.include(part, 'Colour: Black / Size: M')
        assert.include(part, formatNPR(259800))
        assert.include(part, formatNPR(TOTAL))
        assert.include(part, 'Kathmandu')
        assert.include(part, link)
      }
      assert.include(message.text, `2 x Organic cotton crew tee: ${formatNPR(259800)}`)
      assert.include(message.text, `Cash to collect on delivery: ${formatNPR(TOTAL)}`)
      assert.include(message.html, `href="${link}"`)
      for (const part of [message.subject, message.text, message.html]) {
        for (const text of forbidden) assert.notInclude(part, text)
      }
    }
  })

  test("T-NOT-002 a shop whose contact address is its owner's gets one row and one email [AC-FR-NOT-002-3]", async ({
    assert,
  }) => {
    const placed = await signedInOrder()
    const { shop } = placed.t.w
    const ownerEmail = await emailOfUser(shop.ownerId)
    await db.from('shops').where('id', shop.shopId).update({ contact_email: ownerEmail })
    const events = await eventsOf(placed)

    const { deliveryIds, sends } = await dispatched(events.shops[0])
    assert.lengthOf(deliveryIds, 1)
    const rows = await rowsOf(placed.shopOrderIds[0])
    assert.lengthOf(rows, 1)
    assert.equal(rows[0].recipient_user_id, shop.ownerId)
    assert.isNull(rows[0].shop_id)

    assert.equal(await sendKind(sends[0]), 'sent')
    assert.lengthOf(emails.fake.sent, 1)
    assert.equal(emails.fake.sent[0].to, ownerEmail)
  })

  test('T-NOT-002 a replayed dispatch inserts no row, queues no job and sends nothing new [AC-FR-NOT-002-3]', async ({
    assert,
  }) => {
    const placed = await signedInOrder()
    const events = await eventsOf(placed)
    const customerEvent = events.order[0]
    const shopEvent = events.shops[0]

    const first = [await dispatched(customerEvent), await dispatched(shopEvent)]
    const ids = first.flatMap((result) => result.deliveryIds)
    const sends = first.flatMap((result) => result.sends)
    assert.lengthOf(ids, 3)

    for (const event of [customerEvent, shopEvent, customerEvent, shopEvent]) {
      assert.deepEqual(await dispatchNotification(event), { kind: 'duplicate' })
    }
    assert.lengthOf(await rowsOf(placed.orderId), 1)
    assert.lengthOf(await rowsOf(placed.shopOrderIds[0]), 2)
    const sendJobs = await queued<Send>('notifications.send_email')
    assert.lengthOf(
      sendJobs.filter((job) => ids.includes(job.data.delivery_id)),
      3
    )

    // The send jobs delivered twice: still one email for each recipient.
    for (const send of [...sends, ...sends]) await sendEmail(send)
    assert.lengthOf(emails.fake.sent, 3)
    assert.lengthOf(new Set(emails.fake.sent.map((message) => message.to)), 3)
  })

  test('T-NOT-002 an order or shop order that does not exist gets no row and a warning [docs/03 §10.4]', async ({
    assert,
  }) => {
    const missing = randomUUID()
    const envelope = { request_id: null, causation_id: null }
    const outcomes: unknown[] = []
    const lines = await captureLogs(async () => {
      outcomes.push(
        await dispatchNotification({ event: 'order.placed', order_id: missing, ...envelope })
      )
      outcomes.push(
        await dispatchNotification({
          event: 'shop_order.placed',
          shop_order_id: missing,
          ...envelope,
        })
      )
    })
    assert.deepEqual(outcomes, [
      { kind: 'dropped', reason: 'order_missing' },
      { kind: 'dropped', reason: 'order_missing' },
    ])
    assert.lengthOf(await rowsOf(missing), 0)
    const warnings = lines.filter((line) => line.fields.event === 'notifications.email_not_sent')
    assert.lengthOf(warnings, 2)
    assert.include(warnings[0].fields, { order_id: missing, reason: 'order_missing' })
    assert.include(warnings[1].fields, { shop_order_id: missing, reason: 'order_missing' })
  })

  test('T-NOT-002 an order whose email is gone before the send fails the row without sending', async ({
    assert,
  }) => {
    const placed = await signedInOrder()
    const events = await eventsOf(placed)
    const { deliveryIds, sends } = await dispatched(events.order[0])
    // The retention redaction of docs/04 §19.3, which nulls the order's email.
    await db.from('orders').where('id', placed.orderId).update({ customer_email_snapshot: null })

    assert.deepEqual(await sendEmail(sends[0]), { kind: 'failed', reason: 'recipient_unreachable' })
    const failed = await db
      .from('notification_deliveries')
      .where('id', deliveryIds[0])
      .firstOrFail()
    assert.include(failed, { status: 'failed', last_error: 'recipient_unreachable' })
    assert.lengthOf(emails.fake.sent, 0)
  })

  test('T-NOT-002 an order email whose address changed before the send fails the row without sending', async ({
    assert,
  }) => {
    const placed = await guestOrder(`guest-${randomUUID()}@example.com`)
    const events = await eventsOf(placed)
    const { deliveryIds, sends } = await dispatched(events.order[0])
    await db
      .from('orders')
      .where('id', placed.orderId)
      .update({ customer_email_snapshot: `moved-${randomUUID()}@example.com` })

    assert.deepEqual(await sendEmail(sends[0]), { kind: 'failed', reason: 'address_changed' })
    const failed = await db
      .from('notification_deliveries')
      .where('id', deliveryIds[0])
      .firstOrFail()
    assert.include(failed, { status: 'failed', last_error: 'address_changed' })
    assert.lengthOf(emails.fake.sent, 0)
  })

  test("T-NOT-002 a shop's contact address changed before the send fails that row; the owner's row still sends", async ({
    assert,
  }) => {
    const placed = await signedInOrder()
    const { shop } = placed.t.w
    const events = await eventsOf(placed)
    const { sends } = await dispatched(events.shops[0])
    await db
      .from('shops')
      .where('id', shop.shopId)
      .update({ contact_email: `moved-${randomUUID()}@example.com` })

    const outcomes: string[] = []
    for (const send of sends) outcomes.push(await sendKind(send))
    assert.sameMembers(outcomes, ['sent', 'failed'])
    assert.lengthOf(emails.fake.sent, 1)
    assert.equal(emails.fake.sent[0].to, await emailOfUser(shop.ownerId))
    const failed = await db
      .from('notification_deliveries')
      .where({ shop_id: shop.shopId, status: 'failed' })
      .firstOrFail()
    assert.equal(failed.last_error, 'address_changed')
  })

  test('T-NOT-002 a shop owner anonymised before the dispatch gets no row; the contact address still does', async ({
    assert,
  }) => {
    const placed = await signedInOrder()
    const { shop } = placed.t.w
    const events = await eventsOf(placed)
    // The anonymisation of docs/04 §19.2, as M7's action will write it.
    await db
      .from('users')
      .where('id', shop.ownerId)
      .update({
        status: 'anonymized',
        anonymized_at: db.raw('now()'),
        email: `deleted-${shop.ownerId}@anonymized.invalid`,
        full_name: null,
        password_hash: null,
        phone_enc: null,
        phone_hash: null,
        phone_last4: null,
        age_confirmed_at: null,
      })

    const { deliveryIds, sends } = await dispatched(events.shops[0])
    assert.lengthOf(deliveryIds, 1)
    const rows = await rowsOf(placed.shopOrderIds[0])
    assert.lengthOf(rows, 1)
    assert.equal(rows[0].shop_id, shop.shopId)
    assert.equal(await sendKind(sends[0]), 'sent')
    assert.equal(emails.fake.sent[0].to, shop.contactEmail)
  })
})
