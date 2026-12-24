import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { appUrl } from '#config/app'
import { hmacKeys } from '#config/crypto'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { orderLinkExpiry, signOrderLink, verifyOrderLink } from '#modules/orders/queries'
import { keyedHash } from '#modules/platform/crypto/keyed_hash'
import type { JobEnvelope, JobPayloads } from '#modules/platform/jobs'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import { dispatchNotification } from '#modules/notifications/jobs/dispatch'
import { sendEmail } from '#modules/notifications/jobs/send_email'
import { formatNPR } from '#shared/format/money'
import { world, type World } from '#tests/support/catalog'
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
import { insertOrder, insertShop, insertShopOrder, insertUser } from '#tests/support/schema_rows'
import { publishedPlain } from '#tests/support/storefront_products'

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
 * - T-NOT-002, the tracking link (01 §4.7; R1-S part 5b): after the intro, a
 *   guest's email (text and HTML) links `/track/open/{token}`, whose token
 *   `verifyOrderLink` accepts for the order's number and is the one signed for
 *   `placed_at` plus 90 days, with the sentence that the link works for 90 days;
 *   a signed-in order's links its account order page `/account/orders/{number}`
 *   (R1-S part 5c) and nothing else, without that sentence.
 * - T-NOT-002, a two-shop order: one customer email that lists the shops in shop
 *   order number order, each with its own lines, fee and total, then the grand
 *   total; an estimate whose two ends are the same prints in its exact form.
 * - T-NOT-002, the shop's email: a row for the shop owner's account and one for
 *   the shop's contact address, each with its email, only the contact row when the
 *   two addresses are the same (checked against `contact_email`, not the owner's
 *   account, when it is sent), and
 *   no customer name, phone, email or street in it, with a link to the shop's
 *   seller area.
 * - T-NOT-002, a replayed dispatch inserts nothing new and sends nothing new
 *   (AC-FR-NOT-002-3); an order or shop order that does not exist gets no row; and
 *   a row whose address is gone or changed before the send fails without sending:
 *   an order or shop order deleted (`order_missing`), an owner anonymised or no
 *   longer the shop's owner (`recipient_unreachable`), a contact address that moved.
 * - T-NOT-002, an order that ended before its email left (docs/05 §8.14): the shop's
 *   email of a cancelled or rejected shop order, and the customer's once every shop order
 *   is, fail `superseded`; one shop order still going keeps the customer's email.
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

// A signed-in customer places the standard order; `estimate` sets the valley's days first.
async function signedInOrder(options: { estimate?: [number, number] } = {}) {
  const t = await tee()
  if (options.estimate) {
    await db
      .from('shop_shipping_rates')
      .where({ shop_id: t.w.shop.shopId, zone_code: 'ktm_valley' })
      .update({ est_min_days: options.estimate[0], est_max_days: options.estimate[1] })
  }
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

// A signed-in customer places the tee shop's two lines and a watch of a second shop (350000), in
// that cart order: 759700 to pay, the tee shop's parcel first.
async function twoShopOrder() {
  const t = await tee()
  const second: World = await world()
  const plain = await publishedPlain(second, { priceMinor: 350000, onHand: 5 })
  const { user, client } = await customer()
  const bmLine = await addLine(client, t.bm, 2)
  const wmLine = await addLine(client, t.wm, 1)
  const plLine = await addLine(client, plain.variants.get('PL')!, 1)
  await orderLines([bmLine, wmLine, plLine])
  const addressId = await savedAddress(client)
  const cart = await cartOfUser(user.id)
  const response = await call(client, 'POST', PLACE, placeBody(addressId, 759700, cart.version), {
    'Idempotency-Key': key(),
  })
  if (response.status !== 201) throw new Error(`placeOrder answered ${response.status}`)
  return { ...(await placedOrder(t, response.body.data.number)), second, user }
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

// The row of a shop order's email that names the shop's owner.
async function ownerRowOf(shopOrderId: string, ownerId: string) {
  const rows = await rowsOf(shopOrderId)
  return rows.find((row) => row.recipient_user_id === ownerId)!
}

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

// The two ways a shop order ends with nothing sent, with the columns each needs.
const ENDINGS = [
  {
    status: 'cancelled',
    columns: { cancel_reason: 'customer_cancelled', cancelled_at: new Date() },
  },
  { status: 'rejected', columns: { rejection_reason: 'out_of_stock', rejected_at: new Date() } },
]

const end = (shopOrderId: string, { status, columns }: (typeof ENDINGS)[number]) =>
  db
    .from('shop_orders')
    .where('id', shopOrderId)
    .update({ status, ...columns })

// The anonymisation of docs/04 §19.2, as M7's action will write it.
async function anonymise(userId: string) {
  await db
    .from('users')
    .where('id', userId)
    .update({
      status: 'anonymized',
      anonymized_at: db.raw('now()'),
      email: `deleted-${userId}@anonymized.invalid`,
      full_name: null,
      password_hash: null,
      phone_enc: null,
      phone_hash: null,
      phone_last4: null,
      age_confirmed_at: null,
    })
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
    // Only chat's reply emails name a stop page (T-NOT-007): no List-Unsubscribe here.
    assert.isUndefined(message.listUnsubscribe)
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
    for (const part of [message.text, message.html]) {
      assert.include(part, 'Estimated delivery: within 1 day')
    }
    assert.include(message.text, `Total to pay in cash: ${formatNPR(TOTAL)}`)
    assert.include(message.text, 'Each shop sends its own parcel')
    assert.include(message.text, 'cash')

    // No recipient, phone or street.
    const forbidden = [...RECIPIENT_DATA, ...(user.fullName ? [user.fullName] : [])]
    for (const part of [message.subject, message.text, message.html]) {
      for (const text of forbidden) assert.notInclude(part, text)
    }
    // One link, after the intro: the account's order page, which opens once the customer signs in.
    const trackUrl = new URL(`/account/orders/${placed.number}`, appUrl).toString()
    assert.include(message.text, `Track your order: ${trackUrl}`)
    assert.deepEqual(message.text.match(/https?:\/\/\S+/g), [trackUrl])
    assert.deepEqual(message.html.match(/href="[^"]*"/g), [`href="${trackUrl}"`])
    assert.isBelow(message.text.indexOf('Your order number is'), message.text.indexOf(trackUrl))
    for (const part of [message.text, message.html]) {
      assert.notInclude(part, '/track/')
      assert.notInclude(part, 'The link works for')
    }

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

    // The signed tracking link, after the intro, in both parts: its token opens this order.
    const trackUrl = /https?:\/\/\S+\/track\/open\/[^\s"<]+/.exec(message.text)?.[0] ?? ''
    assert.isNotEmpty(trackUrl)
    assert.include(message.text, `Track your order: ${trackUrl}`)
    assert.isBelow(message.text.indexOf('Your order number is'), message.text.indexOf(trackUrl))
    assert.deepEqual(message.html.match(/href="[^"]*"/g), [`href="${trackUrl}"`])
    const token = new URL(trackUrl).pathname.slice('/track/open/'.length)
    assert.equal(new URL(trackUrl).origin, new URL(appUrl).origin)
    assert.equal(verifyOrderLink(hmacKeys.orderLink.release(), token, new Date()), placed.number)
    // Signed for 90 days after the order was placed, so a retried send renders the same link.
    const order = await db.from('orders').where('id', placed.orderId).firstOrFail()
    const expiresAt = orderLinkExpiry(order.placed_at as Date)
    assert.equal(token, signOrderLink(hmacKeys.orderLink.release(), placed.number, expiresAt))
    for (const part of [message.text, message.html]) {
      assert.include(
        part,
        'The link works for 90 days; after that, find your order with its number and mobile number on DripNepal.'
      )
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
    const link = new URL(`/seller/${shop.slug}/orders/${placed.number}-1`, appUrl).toString()
    const forbidden = [...RECIPIENT_DATA, user.email, ...(user.fullName ? [user.fullName] : [])]
    for (const message of emails.fake.sent) {
      assert.equal(message.template, 'shop_order.placed.shop')
      assert.isUndefined(message.listUnsubscribe)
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
      assert.include(message.text, `Open the order:\n${link}\n`)
      assert.include(message.html, `href="${link}"`)
      for (const part of [message.subject, message.text, message.html]) {
        for (const text of forbidden) assert.notInclude(part, text)
      }
    }
  })

  test("T-NOT-002 a shop whose contact address is its owner's gets the contact row only and one email, even if the owner's email changes before the send [AC-FR-NOT-002-3]", async ({
    assert,
  }) => {
    const placed = await signedInOrder()
    const { shop } = placed.t.w
    const [shopOrderId] = placed.shopOrderIds
    const ownerEmail = await emailOfUser(shop.ownerId)
    await db.from('shops').where('id', shop.shopId).update({ contact_email: ownerEmail })
    const events = await eventsOf(placed)

    const { deliveryIds, sends } = await dispatched(events.shops[0])
    assert.lengthOf(deliveryIds, 1)
    const rows = await rowsOf(shopOrderId)
    assert.lengthOf(rows, 1)
    assert.deepInclude(rows[0], {
      dedupe_key: `${shopOrderId}:shop_order.placed.shop:shop-${shop.shopId}`,
      template: 'shop_order.placed.shop',
      recipient_user_id: null,
      shop_id: shop.shopId,
    })
    assert.deepEqual(rows[0].to_address_hash, hashOf(ownerEmail))

    // The contact row follows `contact_email`, not the owner's account: the owner may change
    // their account email before the send without costing the shop its email.
    await db
      .from('users')
      .where('id', shop.ownerId)
      .update({ email: `moved-${randomUUID()}@example.com` })
    assert.equal(await sendKind(sends[0]), 'sent')
    assert.lengthOf(emails.fake.sent, 1)
    assert.equal(emails.fake.sent[0].to, ownerEmail)
  })

  test("T-NOT-002 a replay after a same-address shop's contact address changed adds no owner row for the address the contact row already reached [AC-FR-NOT-002-3]", async ({
    assert,
  }) => {
    const placed = await signedInOrder()
    const { shop } = placed.t.w
    const [shopOrderId] = placed.shopOrderIds
    const ownerEmail = await emailOfUser(shop.ownerId)
    await db.from('shops').where('id', shop.shopId).update({ contact_email: ownerEmail })
    const events = await eventsOf(placed)

    const first = await dispatched(events.shops[0])
    assert.lengthOf(first.deliveryIds, 1)
    // The shop moves its contact address; the owner keeps theirs, which the contact row holds.
    await db
      .from('shops')
      .where('id', shop.shopId)
      .update({ contact_email: `moved-${randomUUID()}@example.com` })
    const replay = await dispatchNotification(events.shops[0])
    assert.equal(replay.kind, 'duplicate')
    const rows = await rowsOf(shopOrderId)
    assert.lengthOf(rows, 1)
    assert.isNull(rows[0].recipient_user_id)
  })

  test("T-NOT-002 a replay after a same-address shop's contact row failed does add the owner's row, since that address was never reached [AC-FR-NOT-002-3]", async ({
    assert,
  }) => {
    const placed = await signedInOrder()
    const { shop } = placed.t.w
    const [shopOrderId] = placed.shopOrderIds
    const ownerEmail = await emailOfUser(shop.ownerId)
    await db.from('shops').where('id', shop.shopId).update({ contact_email: ownerEmail })
    const events = await eventsOf(placed)

    const first = await dispatched(events.shops[0])
    assert.lengthOf(first.deliveryIds, 1)
    // The contact address moves before the send, so the one row fails and the owner is not reached.
    await db
      .from('shops')
      .where('id', shop.shopId)
      .update({ contact_email: `moved-${randomUUID()}@example.com` })
    assert.equal(await sendKind(first.sends[0]), 'failed')
    const replay = await dispatched(events.shops[0])
    assert.lengthOf(replay.deliveryIds, 1)
    const owner = await ownerRowOf(shopOrderId, shop.ownerId)
    assert.deepEqual(owner.to_address_hash, hashOf(ownerEmail))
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
    await anonymise(shop.ownerId)

    const { deliveryIds, sends } = await dispatched(events.shops[0])
    assert.lengthOf(deliveryIds, 1)
    const rows = await rowsOf(placed.shopOrderIds[0])
    assert.lengthOf(rows, 1)
    assert.equal(rows[0].shop_id, shop.shopId)
    assert.equal(await sendKind(sends[0]), 'sent')
    assert.equal(emails.fake.sent[0].to, shop.contactEmail)
  })

  test("T-NOT-002 a shop owner anonymised after the dispatch: the owner's row fails at the send with recipient_unreachable and sends nothing; the contact row sends", async ({
    assert,
  }) => {
    const placed = await signedInOrder()
    const { shop } = placed.t.w
    const events = await eventsOf(placed)
    // The shop's contact address is not the owner's (`ownerShopInput`), so there are two rows.
    const { deliveryIds, sends } = await dispatched(events.shops[0])
    assert.lengthOf(deliveryIds, 2)
    const ownerEmail = await emailOfUser(shop.ownerId)
    await anonymise(shop.ownerId)

    const ownerRow = await ownerRowOf(placed.shopOrderIds[0], shop.ownerId)
    const ownerSend = sends.find((send) => send.delivery_id === ownerRow.id)!
    const contactSend = sends.find((send) => send.delivery_id !== ownerRow.id)!
    assert.deepEqual(await sendEmail(ownerSend), {
      kind: 'failed',
      reason: 'recipient_unreachable',
    })
    const failed = await db.from('notification_deliveries').where('id', ownerRow.id).firstOrFail()
    assert.include(failed, { status: 'failed', last_error: 'recipient_unreachable' })
    assert.lengthOf(emails.fake.sent, 0)

    assert.equal(await sendKind(contactSend), 'sent')
    assert.lengthOf(emails.fake.sent, 1)
    assert.equal(emails.fake.sent[0].to, shop.contactEmail)
    for (const message of emails.fake.sent) assert.notEqual(message.to, ownerEmail)
  })

  test('T-NOT-002 an owner row whose user no longer owns the shop fails at the send with recipient_unreachable; the contact row sends', async ({
    assert,
  }) => {
    const placed = await signedInOrder()
    const { shop } = placed.t.w
    const events = await eventsOf(placed)
    const { deliveryIds, sends } = await dispatched(events.shops[0])
    assert.lengthOf(deliveryIds, 2)
    // Ownership transfer is R2 (FR-SHOP-009): the shop's `owner_user_id` is written directly.
    await db
      .from('shops')
      .where('id', shop.shopId)
      .update({ owner_user_id: await insertUser() })

    const ownerRow = await ownerRowOf(placed.shopOrderIds[0], shop.ownerId)
    const ownerSend = sends.find((send) => send.delivery_id === ownerRow.id)!
    const contactSend = sends.find((send) => send.delivery_id !== ownerRow.id)!
    assert.deepEqual(await sendEmail(ownerSend), {
      kind: 'failed',
      reason: 'recipient_unreachable',
    })
    const failed = await db.from('notification_deliveries').where('id', ownerRow.id).firstOrFail()
    assert.include(failed, { status: 'failed', last_error: 'recipient_unreachable' })
    assert.lengthOf(emails.fake.sent, 0)

    assert.equal(await sendKind(contactSend), 'sent')
    assert.lengthOf(emails.fake.sent, 1)
    assert.equal(emails.fake.sent[0].to, shop.contactEmail)
  })

  test(
    'T-NOT-002 a shop order {status} before the send fails the order-placed and new-order emails as superseded'
  )
    .with(ENDINGS)
    .run(async ({ assert }, ending) => {
      const placed = await signedInOrder()
      const events = await eventsOf(placed)
      const buyer = await dispatched(events.order[0])
      const shop = await dispatched(events.shops[0])
      assert.lengthOf(shop.sends, 2)
      await end(placed.shopOrderIds[0], ending)

      const sends = [...buyer.sends, ...shop.sends]
      for (const send of sends) {
        assert.deepEqual(await sendEmail(send), { kind: 'failed', reason: 'superseded' })
      }
      const rows = await db
        .from('notification_deliveries')
        .whereIn('id', [...buyer.deliveryIds, ...shop.deliveryIds])
      assert.lengthOf(rows, 3)
      for (const row of rows) {
        assert.include(row, { status: 'failed', last_error: 'superseded' })
      }
      assert.lengthOf(emails.fake.sent, 0)
    })

  test('T-NOT-002 a two-shop order with one shop order ended still emails the customer and the other shop, and the last ending stops the email', async ({
    assert,
  }) => {
    const placed = await twoShopOrder()
    const events = await eventsOf(placed)
    const buyer = await dispatched(events.order[0])
    const eventOf = (shopOrderId: string) =>
      events.shops.find((job) => 'shop_order_id' in job && job.shop_order_id === shopOrderId)!
    const ended = await dispatched(eventOf(placed.shopOrderIds[0]))
    const waiting = await dispatched(eventOf(placed.shopOrderIds[1]))
    await end(placed.shopOrderIds[0], ENDINGS[0])

    for (const send of ended.sends) assert.equal(await sendKind(send), 'failed')
    for (const send of waiting.sends) assert.equal(await sendKind(send), 'sent')
    assert.equal(await sendKind(buyer.sends[0]), 'sent')

    // The same order, both ended before its email left.
    const other = await twoShopOrder()
    const otherEvents = await eventsOf(other)
    const late = await dispatched(otherEvents.order[0])
    await end(other.shopOrderIds[0], ENDINGS[0])
    await end(other.shopOrderIds[1], ENDINGS[1])
    assert.deepEqual(await sendEmail(late.sends[0]), { kind: 'failed', reason: 'superseded' })
  })

  test('T-NOT-002 an order accepted before the send still gets its order-placed and new-order emails', async ({
    assert,
  }) => {
    const placed = await signedInOrder()
    const events = await eventsOf(placed)
    const buyer = await dispatched(events.order[0])
    const shop = await dispatched(events.shops[0])
    await db
      .from('shop_orders')
      .where('id', placed.shopOrderIds[0])
      .update({ status: 'accepted', accepted_at: new Date() })
    for (const send of [...buyer.sends, ...shop.sends]) {
      assert.equal(await sendKind(send), 'sent')
    }
  })

  test('T-NOT-002 an order or shop order deleted before the send fails each row with order_missing and sends nothing', async ({
    assert,
  }) => {
    // Rows made by the schema helpers have no events or movements, which are append-only (04 §2.12)
    // and would keep an order placed through `placeOrder` from being deleted.
    const envelope = { request_id: null, causation_id: null }
    const order = await insertOrder()
    const shopOrder = await insertShopOrder(await insertShop())
    const customerDispatch = await dispatched({
      event: 'order.placed',
      order_id: order.id,
      ...envelope,
    })
    const shopDispatch = await dispatched({
      event: 'shop_order.placed',
      shop_order_id: shopOrder.id,
      ...envelope,
    })
    assert.lengthOf(customerDispatch.sends, 1)
    assert.lengthOf(shopDispatch.sends, 2)

    await db.from('orders').where('id', order.id).delete()
    await db.from('shop_orders').where('id', shopOrder.id).delete()
    await db.from('orders').where('id', shopOrder.orderId).delete()

    for (const send of [...customerDispatch.sends, ...shopDispatch.sends]) {
      assert.deepEqual(await sendEmail(send), { kind: 'failed', reason: 'order_missing' })
    }
    const rows = await db
      .from('notification_deliveries')
      .whereIn('id', [...customerDispatch.deliveryIds, ...shopDispatch.deliveryIds])
    assert.lengthOf(rows, 3)
    for (const row of rows) {
      assert.include(row, { status: 'failed', last_error: 'order_missing' })
    }
    assert.lengthOf(emails.fake.sent, 0)
  })

  test('T-NOT-002 a two-shop order gives one customer email that lists the shops in shop order number order, each with its own lines, fee and total, then the grand total [AC-FR-NOT-002-1]', async ({
    assert,
  }) => {
    const placed = await twoShopOrder()
    assert.lengthOf(placed.shopOrderIds, 2)
    const events = await eventsOf(placed)
    // One email for the order, and one event for each shop order.
    assert.lengthOf(events.order, 1)
    assert.lengthOf(events.shops, 2)

    const { deliveryIds, sends } = await dispatched(events.order[0])
    assert.lengthOf(deliveryIds, 1)
    assert.equal(await sendKind(sends[0]), 'sent')
    assert.lengthOf(emails.fake.sent, 1)
    const [message] = emails.fake.sent
    const firstShop = placed.t.w.shop.name
    const secondShop = placed.second.shop.name
    const parcelOne = `Parcel ${placed.number}-1`
    const parcelTwo = `Parcel ${placed.number}-2`
    const grandTotal = 'Total to pay in cash'

    // The tee shop's parcel, then the watch shop's, then the grand total, in both parts.
    for (const part of [message.text, message.html]) {
      const at = [firstShop, parcelOne, secondShop, parcelTwo, grandTotal].map((text) =>
        part.indexOf(text)
      )
      for (const index of at) assert.isAtLeast(index, 0)
      assert.deepEqual(
        at,
        [...at].sort((a, b) => a - b)
      )
    }

    const text = message.text
    const firstSection = text.slice(text.indexOf(parcelOne), text.indexOf(secondShop))
    const secondSection = text.slice(text.indexOf(parcelTwo), text.indexOf(grandTotal))
    assert.include(firstSection, `2 x Organic cotton crew tee: ${formatNPR(259800)}`)
    assert.include(firstSection, 'Colour: Black / Size: M')
    assert.include(firstSection, `1 x Organic cotton crew tee: ${formatNPR(129900)}`)
    assert.include(firstSection, 'Colour: White / Size: M')
    assert.include(firstSection, `Delivery: ${formatNPR(10000)}`)
    assert.include(firstSection, `To pay when this parcel arrives: ${formatNPR(399700)}`)
    assert.include(secondSection, `1 x Organic cotton crew tee: ${formatNPR(350000)}`)
    assert.include(secondSection, `Delivery: ${formatNPR(10000)}`)
    assert.include(secondSection, `To pay when this parcel arrives: ${formatNPR(360000)}`)
    // The watch has no variant label, and none of the tee shop's amounts are in its parcel.
    assert.notInclude(secondSection, 'Colour:')
    assert.notInclude(secondSection, formatNPR(399700))
    assert.notInclude(firstSection, formatNPR(360000))
    assert.include(text, `${grandTotal}: ${formatNPR(759700)}`)
  })

  test('T-NOT-002 a delivery estimate whose two ends are the same prints in its exact form [AC-FR-CHK-004-4]', async ({
    assert,
  }) => {
    const placed = await signedInOrder({ estimate: [2, 2] })
    const events = await eventsOf(placed)
    const { sends } = await dispatched(events.order[0])
    assert.equal(await sendKind(sends[0]), 'sent')
    const [message] = emails.fake.sent
    for (const part of [message.text, message.html]) {
      assert.include(part, 'Estimated delivery: 2 days')
      assert.notInclude(part, 'Estimated delivery: 2 to 2')
    }
  })
})
