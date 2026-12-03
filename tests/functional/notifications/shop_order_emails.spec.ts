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
import { formatDateTime } from '#shared/format/date'
import { formatNPR } from '#shared/format/money'
import { world } from '#tests/support/catalog'
import {
  PHONE,
  PHONE_E164,
  PLACE,
  PLACED_TOTAL,
  addLine,
  call,
  cartOfUser,
  customer,
  forgetMade,
  orderLines,
  placeBody,
  placedAccountOrder,
  placedGuestOrder,
  savedAddress,
  tee,
} from '#tests/support/checkout'
import { key, send } from '#tests/support/courier_http'
import { captureEmails } from '#tests/support/email'
import { queued, useJobBoss } from '#tests/support/jobs'
import { captureLogs } from '#tests/support/logs'
import { publishedPlain } from '#tests/support/storefront_products'

/*
 * The customer's emails of a shop order's acceptance and rejection (01
 * AC-FR-NOT-002-1 "accepted" and "fully or partly rejected", AC-FR-NOT-002-3; 02 J-12
 * steps 4 and 5; 04a §14.3; R1-S part 6b-i). `acceptShopOrder` and `rejectShopOrder`
 * run over HTTP, as the seller's order page sends them, and each sends the
 * `notifications.dispatch` job for its event in its own transaction; the handlers are
 * called directly with the queued payloads, and the `EmailSender` port is the capturing
 * fake, as in tests/functional/notifications/order_emails.spec.ts. The standard order is
 * the tee shop's black M twice and white M once (399700 to pay, delivered to
 * Kathmandu); the guest's email is `sita@example.com`.
 *
 * - T-NOT-003, the accepted email: one `notification_deliveries` row (a guest's names no
 *   user and no shop, a signed-in order's names the user; the `dedupe_key` is the shop
 *   order's ID, the template and `guest` or the user), one email to the address the order
 *   keeps, whose subject has the shop and the order number and whose text and HTML list
 *   the shop, the parcel's number, the lines and the total, and link the order's page as
 *   the order-placed email does (a guest's signed link, an account's order page), with no
 *   recipient name, phone or street.
 * - T-NOT-003, the rejected email: the same row and links, the reason as its sentence, the
 *   assurance that nothing is owed, and never the vendor's note.
 * - T-NOT-003, a replayed dispatch inserts nothing and sends nothing (AC-FR-NOT-002-3); a
 *   guest without an email gets no row and a warning with IDs only; a shop order that does
 *   not exist gets no row; a row whose address changed or was cleared before the send
 *   fails without sending; a two-shop order sends one email per shop's decision.
 *
 * The limiter store commits on its own connection, so each test deletes the keys it made
 * (docs/10 §3.3).
 */

const SHOP_ORDER_EMAIL = {
  'shop_order.accepted': 'shop_order.accepted.customer',
  'shop_order.rejected': 'shop_order.rejected.customer',
} as const

type Event = keyof typeof SHOP_ORDER_EMAIL
type Dispatch = JobPayloads['notifications.dispatch'] & JobEnvelope
type Send = JobPayloads['notifications.send_email'] & JobEnvelope

const GUEST_EMAIL = 'sita@example.com'
const RECIPIENT_DATA = ['Sita Shrestha', PHONE, PHONE_E164, 'Thamel', 'Near the Garden of Dreams']
const NOTE = 'Sold the last pair in the shop'

const base = (slug: string, number: string) => `/api/v1/seller/shops/${slug}/orders/${number}`
const hashOf = (email: string) => keyedHash(hmacKeys.notifyAddress.release(), email)

// How a send job ended: `sent`, `not_queued` when its row was done already, or `failed`.
async function sendKind(job: Send) {
  const outcome = await sendEmail(job)
  return outcome.kind
}

type Seller = Awaited<ReturnType<typeof world>>

// Accepts the shop order as the shop's owner, over HTTP; answers the shop order's row.
async function accept(seller: Seller, number: string) {
  const response = await send(
    seller.owner,
    'POST',
    `${base(seller.shop.slug, number)}/accept`,
    undefined,
    { 'Idempotency-Key': key() }
  )
  if (response.status !== 200) throw new Error(`acceptShopOrder answered ${response.status}`)
  return db.from('shop_orders').where('number', number).firstOrFail()
}

// Rejects the whole shop order, with the reason and, when given, a note.
async function reject(seller: Seller, number: string, reason: string, note?: string) {
  const response = await send(
    seller.owner,
    'POST',
    `${base(seller.shop.slug, number)}/reject`,
    { scope: 'all', reason, ...(note === undefined ? {} : { note }) },
    { 'Idempotency-Key': key() }
  )
  if (response.status !== 200) throw new Error(`rejectShopOrder answered ${response.status}`)
  return db.from('shop_orders').where('number', number).firstOrFail()
}

// The one `notifications.dispatch` job of `event` for the shop order.
async function eventOf(event: Event, shopOrderId: string): Promise<Dispatch> {
  const jobs = await queued<Dispatch>('notifications.dispatch')
  const found = jobs
    .map((job) => job.data)
    .filter((data) => data.event === event && 'shop_order_id' in data)
    .filter((data) => 'shop_order_id' in data && data.shop_order_id === shopOrderId)
  if (found.length !== 1) throw new Error(`${found.length} jobs of ${event} for the shop order`)
  return found[0]
}

async function sendJobsOf(deliveryIds: string[]) {
  const jobs = await queued<Send>('notifications.send_email')
  return deliveryIds.map((id) => {
    const found = jobs.filter((job) => job.data.delivery_id === id)
    if (found.length !== 1) throw new Error(`dispatch queued ${found.length} send jobs for a row`)
    return found[0].data
  })
}

// Dispatches the event; returns its rows and their send jobs.
async function dispatched(event: Dispatch) {
  const outcome = await dispatchNotification(event)
  if (outcome.kind !== 'queued') throw new Error(`dispatch gave ${outcome.kind}`)
  return { deliveryIds: outcome.deliveryIds, sends: await sendJobsOf(outcome.deliveryIds) }
}

const rowsOf = (shopOrderId: string) =>
  db
    .from('notification_deliveries')
    .where('dedupe_key', 'like', `${shopOrderId}:%`)
    .orderBy('created_at')
    .orderBy('id')

// A guest places the standard order with the email they give, or none.
async function guestOrder(email: string | null) {
  const placed = await placedGuestOrder({
    guest: { name: 'Sita Shrestha', phone: PHONE, email, age_confirmed: true },
  })
  return { ...placed, shopOrderNumber: `${placed.number}-1` }
}

test.group('T-NOT-003 the customer emails of a shop order', (group) => {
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

  test("T-NOT-003 accepting a guest's order gives one row with no user and no shop, and one email with the shop, the lines, the total and the signed order link [AC-FR-NOT-002-1]", async ({
    assert,
  }) => {
    const email = `guest-${randomUUID()}@example.com`
    const placed = await guestOrder(email)
    const shopOrder = await accept(placed.w, placed.shopOrderNumber)
    const event = await eventOf('shop_order.accepted', shopOrder.id)

    const { deliveryIds, sends } = await dispatched(event)
    const rows = await rowsOf(shopOrder.id)
    assert.lengthOf(rows, 1)
    assert.deepInclude(rows[0], {
      id: deliveryIds[0],
      dedupe_key: `${shopOrder.id}:shop_order.accepted.customer:guest`,
      channel: 'email',
      template: 'shop_order.accepted.customer',
      recipient_user_id: null,
      shop_id: null,
      status: 'queued',
      attempts: 0,
    })
    assert.deepEqual(rows[0].to_address_hash, hashOf(email))
    assert.include(sends[0], {
      event: 'shop_order.accepted',
      shop_order_id: shopOrder.id,
      causation_id: shopOrder.id,
    })

    const outcome = await sendEmail(sends[0])
    assert.equal(outcome.kind, 'sent')
    assert.lengthOf(emails.fake.sent, 1)
    const [message] = emails.fake.sent
    assert.equal(message.to, email)
    assert.equal(message.template, 'shop_order.accepted.customer')
    assert.equal(
      message.subject,
      `${placed.w.shop.name} accepted your DripNepal order ${placed.number}`
    )
    assert.equal(message.idempotencyKey, deliveryIds[0])

    const wanted = [
      placed.w.shop.name,
      placed.shopOrderNumber,
      placed.number,
      'Organic cotton crew tee',
      'Colour: Black / Size: M',
      'Colour: White / Size: M',
      formatNPR(259800),
      formatNPR(129900),
      formatNPR(PLACED_TOTAL),
      'Kathmandu',
    ]
    for (const part of [message.text, message.html]) {
      for (const text of wanted) assert.include(part, text)
      assert.isBelow(part.indexOf('Colour: Black'), part.indexOf('Colour: White'))
    }
    assert.include(message.text, `has accepted your parcel ${placed.shopOrderNumber}`)
    assert.include(message.text, `2 x Organic cotton crew tee: ${formatNPR(259800)}`)
    assert.include(message.text, `To pay when this parcel arrives: ${formatNPR(PLACED_TOTAL)}`)
    for (const part of [message.subject, message.text, message.html]) {
      for (const text of RECIPIENT_DATA) assert.notInclude(part, text)
    }

    // The signed link of the order-placed email: its token opens this order, for 90 days.
    const trackUrl = /https?:\/\/\S+\/track\/open\/[^\s"<]+/.exec(message.text)?.[0] ?? ''
    assert.isNotEmpty(trackUrl)
    assert.include(message.text, `View your order: ${trackUrl}`)
    assert.deepEqual(message.html.match(/href="[^"]*"/g), [`href="${trackUrl}"`])
    const token = new URL(trackUrl).pathname.slice('/track/open/'.length)
    assert.equal(new URL(trackUrl).origin, new URL(appUrl).origin)
    assert.equal(verifyOrderLink(hmacKeys.orderLink.release(), token, new Date()), placed.number)
    const order = await db.from('orders').where('number', placed.number).firstOrFail()
    const expiresAt = orderLinkExpiry(order.placed_at as Date)
    assert.equal(token, signOrderLink(hmacKeys.orderLink.release(), placed.number, expiresAt))
    for (const part of [message.text, message.html]) {
      // The expiry itself, not a day count: it is 90 days after the placement, not after this email.
      assert.include(part, `The link works until ${formatDateTime(expiresAt.toISOString())}`)
    }

    const sent = await db.from('notification_deliveries').where('id', deliveryIds[0]).firstOrFail()
    assert.include(sent, { status: 'sent', attempts: 1, provider_message_id: 'fake-1' })
  })

  test("T-NOT-003 accepting a signed-in customer's order names the user and links the account's order page, with no expiry sentence", async ({
    assert,
  }) => {
    const placed = await placedAccountOrder()
    const shopOrderNumber = `${placed.number}-1`
    const shopOrder = await accept(placed.w, shopOrderNumber)
    const { deliveryIds, sends } = await dispatched(
      await eventOf('shop_order.accepted', shopOrder.id)
    )
    const rows = await rowsOf(shopOrder.id)
    assert.deepInclude(rows[0], {
      dedupe_key: `${shopOrder.id}:shop_order.accepted.customer:${placed.user.id}`,
      recipient_user_id: placed.user.id,
      shop_id: null,
    })
    assert.deepEqual(rows[0].to_address_hash, hashOf(placed.user.email))

    assert.equal(await sendKind(sends[0]), 'sent')
    const [message] = emails.fake.sent
    assert.equal(message.to, placed.user.email)
    const trackUrl = new URL(`/account/orders/${placed.number}`, appUrl).toString()
    assert.include(message.text, `View your order: ${trackUrl}`)
    assert.deepEqual(message.text.match(/https?:\/\/\S+/g), [trackUrl])
    assert.deepEqual(message.html.match(/href="[^"]*"/g), [`href="${trackUrl}"`])
    for (const part of [message.text, message.html]) {
      assert.notInclude(part, '/track/')
      assert.notInclude(part, 'The link works for')
    }
    assert.lengthOf(deliveryIds, 1)
  })

  test(
    "T-NOT-003 rejecting gives the reason as a sentence and the assurance that nothing is owed, and never the vendor's note [AC-FR-NOT-002-1]"
  )
    .with([
      {
        reason: 'out_of_stock',
        sentence: "The shop's reason: an item in this parcel is out of stock.",
      },
      { reason: 'cannot_fulfil', sentence: "The shop's reason: it cannot fulfil this parcel." },
      {
        reason: 'pricing_error',
        sentence: "The shop's reason: the price listed for an item was wrong.",
      },
      { reason: 'other', sentence: "The shop's reason: it could not complete this parcel." },
    ])
    .run(async ({ assert }, { reason, sentence }) => {
      const placed = await guestOrder(GUEST_EMAIL)
      const shopOrder = await reject(placed.w, placed.shopOrderNumber, reason, NOTE)
      const { deliveryIds, sends } = await dispatched(
        await eventOf('shop_order.rejected', shopOrder.id)
      )
      const rows = await rowsOf(shopOrder.id)
      assert.lengthOf(rows, 1)
      assert.deepInclude(rows[0], {
        dedupe_key: `${shopOrder.id}:shop_order.rejected.customer:guest`,
        template: 'shop_order.rejected.customer',
        recipient_user_id: null,
        shop_id: null,
      })
      assert.equal(await sendKind(sends[0]), 'sent')
      assert.lengthOf(deliveryIds, 1)
      const [message] = emails.fake.sent
      assert.equal(message.to, GUEST_EMAIL)
      assert.equal(
        message.subject,
        `${placed.w.shop.name} could not fulfil your DripNepal order ${placed.number}`
      )
      assert.include(message.text, sentence)
      assert.include(message.html, sentence.replace("'", '&#x27;'))
      assert.include(message.text, 'nothing was charged')
      assert.include(message.text, `has been cancelled`)
      for (const part of [message.text, message.html]) {
        assert.include(part, placed.shopOrderNumber)
        assert.include(part, 'Organic cotton crew tee')
        assert.notInclude(part, 'last pair')
        for (const text of RECIPIENT_DATA) assert.notInclude(part, text)
      }
      assert.match(message.text, /View your order: https?:\/\/\S+\/track\/open\//)
    })

  test('T-NOT-003 an accepted email still unsent when the shop order is rejected is failed as superseded, and the rejected email goes out alone (05 §6.1)', async ({
    assert,
  }) => {
    const placed = await guestOrder(GUEST_EMAIL)
    const accepted = await accept(placed.w, placed.shopOrderNumber)
    const first = await dispatched(await eventOf('shop_order.accepted', accepted.id))
    // A late rejection, before the first email has left.
    const rejected = await reject(placed.w, placed.shopOrderNumber, 'out_of_stock')
    const second = await dispatched(await eventOf('shop_order.rejected', rejected.id))

    assert.deepEqual(await sendEmail(first.sends[0]), { kind: 'failed', reason: 'superseded' })
    const row = await db
      .from('notification_deliveries')
      .where('id', first.deliveryIds[0])
      .firstOrFail()
    assert.equal(row.status, 'failed')
    assert.include(row.last_error as string, 'superseded')
    assert.equal(await sendKind(second.sends[0]), 'sent')
    assert.lengthOf(emails.fake.sent, 1)
    assert.equal(emails.fake.sent[0].template, 'shop_order.rejected.customer')
  })

  test('T-NOT-003 a replayed dispatch inserts no second row and sends no second email [AC-FR-NOT-002-3]', async ({
    assert,
  }) => {
    const placed = await guestOrder(GUEST_EMAIL)
    const shopOrder = await accept(placed.w, placed.shopOrderNumber)
    const event = await eventOf('shop_order.accepted', shopOrder.id)
    const { sends } = await dispatched(event)
    assert.deepEqual(await dispatchNotification(event), { kind: 'duplicate' })
    assert.lengthOf(await rowsOf(shopOrder.id), 1)
    // One send job for the row, however often the event was dispatched.
    const sendJobs = await queued<Send>('notifications.send_email')
    assert.lengthOf(
      sendJobs.filter((job) => job.data.delivery_id === sends[0].delivery_id),
      1
    )
    assert.equal(await sendKind(sends[0]), 'sent')
    assert.equal(await sendKind(sends[0]), 'not_queued')
    assert.lengthOf(emails.fake.sent, 1)
  })

  test('T-NOT-003 a guest without an email gets no row and a warning with IDs only; the shop order stands', async ({
    assert,
  }) => {
    const placed = await guestOrder(null)
    const shopOrder = await accept(placed.w, placed.shopOrderNumber)
    const event = await eventOf('shop_order.accepted', shopOrder.id)
    const outcomes: unknown[] = []
    const lines = await captureLogs(async () => {
      outcomes.push(await dispatchNotification(event))
    })
    assert.deepEqual(outcomes, [{ kind: 'dropped', reason: 'no_address' }])
    assert.lengthOf(await rowsOf(shopOrder.id), 0)
    const warning = lines.find((line) => line.fields.event === 'notifications.email_not_sent')
    assert.isDefined(warning)
    assert.include(warning!.fields, {
      queue: 'notifications.dispatch',
      shop_order_id: shopOrder.id,
      reason: 'no_address',
    })
    const row = await db.from('shop_orders').where('id', shopOrder.id).firstOrFail()
    assert.equal(row.status, 'accepted')
    assert.lengthOf(emails.fake.sent, 0)
  })

  test('T-NOT-003 a shop order that does not exist gets no row', async ({ assert }) => {
    const outcomes: unknown[] = []
    await captureLogs(async () => {
      outcomes.push(
        await dispatchNotification({
          event: 'shop_order.rejected',
          shop_order_id: randomUUID(),
          request_id: null,
          causation_id: null,
        })
      )
    })
    assert.deepEqual(outcomes, [{ kind: 'dropped', reason: 'order_missing' }])
  })

  test('T-NOT-003 an address that changed or was cleared before the send fails the row without sending', async ({
    assert,
  }) => {
    for (const [change, reason] of [
      [{ customer_email_snapshot: 'someone-else@example.com' }, 'address_changed'],
      [{ customer_email_snapshot: null }, 'recipient_unreachable'],
    ] as const) {
      const placed = await guestOrder(GUEST_EMAIL)
      const shopOrder = await accept(placed.w, placed.shopOrderNumber)
      const { deliveryIds, sends } = await dispatched(
        await eventOf('shop_order.accepted', shopOrder.id)
      )
      await db.from('orders').where('number', placed.number).update(change)
      const outcome = await sendEmail(sends[0])
      assert.deepEqual(outcome, { kind: 'failed', reason })
      const row = await db.from('notification_deliveries').where('id', deliveryIds[0]).firstOrFail()
      assert.equal(row.status, 'failed')
      assert.include(row.last_error as string, reason)
      assert.lengthOf(emails.fake.sent, 0)
    }
  })

  test("T-NOT-003 a two-shop order sends one email per shop's decision, each naming its own shop and parcel", async ({
    assert,
  }) => {
    const t = await tee()
    const second = await world()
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
    assert.equal(response.status, 201)
    const number = response.body.data.number as string

    const accepted = await accept(t.w, `${number}-1`)
    const rejected = await reject(second, `${number}-2`, 'out_of_stock')
    const first = await dispatched(await eventOf('shop_order.accepted', accepted.id))
    const other = await dispatched(await eventOf('shop_order.rejected', rejected.id))
    for (const sendJob of [...first.sends, ...other.sends]) {
      assert.equal(await sendKind(sendJob), 'sent')
    }
    assert.lengthOf(emails.fake.sent, 2)
    const [acceptedMail, rejectedMail] = emails.fake.sent
    assert.equal(acceptedMail.template, 'shop_order.accepted.customer')
    assert.include(acceptedMail.text, t.w.shop.name)
    assert.include(acceptedMail.text, `${number}-1`)
    assert.notInclude(acceptedMail.text, second.shop.name)
    assert.equal(rejectedMail.template, 'shop_order.rejected.customer')
    assert.include(rejectedMail.text, second.shop.name)
    assert.include(rejectedMail.text, `${number}-2`)
    assert.include(rejectedMail.text, formatNPR(350000 + 10000))
    // The two emails are to the one customer, at the address the order keeps.
    assert.equal(acceptedMail.to, user.email)
    assert.equal(rejectedMail.to, user.email)
  })
})
