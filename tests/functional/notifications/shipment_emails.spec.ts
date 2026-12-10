import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { hmacKeys } from '#config/crypto'
import { recordCodCollection } from '#modules/orders/actions/record_cod_collection'
import { recordFulfillmentEvent } from '#modules/orders/actions/record_fulfillment_event'
import { keyedHash } from '#modules/platform/crypto/keyed_hash'
import type { Actor } from '#modules/platform/actor'
import type { JobEnvelope, JobPayloads } from '#modules/platform/jobs'
import { dispatchNotification } from '#modules/notifications/jobs/dispatch'
import { sendEmail } from '#modules/notifications/jobs/send_email'
import { formatDateTime } from '#shared/format/date'
import { formatNPR } from '#shared/format/money'
import { courierWorld, RECIPIENT, type CourierWorld } from '#tests/support/courier'
import { captureEmails } from '#tests/support/email'
import { queued, useJobBoss } from '#tests/support/jobs'

/*
 * The customer's emails of a parcel's steps, of a cancellation by the return to origin, and
 * of the cash collected (01 AC-FR-NOT-002-1, AC-FR-FUL-001-3, AC-FR-FUL-002-4,
 * AC-FR-NOT-002-3; 05 §6.3, §6.5; 04a §14.3; R1-S part 6d-iii). The world is
 * `courierWorld({ mode: 'manual' })`: an account's accepted COD shop order of Rs 1,100,
 * whose address is `buyer@example.com`. The shop's steps run through the actions, which
 * send `notifications.dispatch` in their transactions; the handlers are called directly with
 * the queued payloads, and the `EmailSender` port is the capturing fake.
 *
 * - T-NOT-004: each step the customer is told of gives one row and one email, keyed by its
 *   `shipment_events` row (shipped with the courier and tracking, the tracking corrected,
 *   delivered with the last day for a return, a failed attempt with its reason, another
 *   attempt, on its way back); `packed` and the return to origin give no step email, and
 *   the return gives the cancellation email instead; the cash collected gives the receipt
 *   with the amount paid; a second failed attempt has its own email; a replayed dispatch
 *   adds nothing; a guest without an email gets no row; a receipt whose cash was put back
 *   by hand before it left is `superseded`; no email holds the recipient's name, phone or
 *   street, or the shop's note.
 */

type Dispatch = JobPayloads['notifications.dispatch'] & JobEnvelope
type Send = JobPayloads['notifications.send_email'] & JobEnvelope

const EMAIL = 'buyer@example.com'
const NOTE = 'Gate locked, left a slip in the box'
const SHIP = {
  courierName: 'Sajilo Courier',
  trackingNumber: 'SJ-100200',
  trackingUrl: 'https://track.example.com.np/SJ-100200',
}

const vendor = (world: CourierWorld): Actor => ({
  type: 'shop_member',
  userId: world.ownerId,
  role: `shop:${world.shopId}:owner`,
  requestId: null,
})

async function step(world: CourierWorld, event: string, extra: Record<string, unknown> = {}) {
  await recordFulfillmentEvent(
    {
      shopId: world.shopId,
      shopOrderNumber: world.shopOrder.number,
      event: event as never,
      courierName: null,
      trackingNumber: null,
      trackingUrl: null,
      failureReason: null,
      note: null,
      items: null,
      ...extra,
    },
    { actor: vendor(world), idempotency: null, present: (outcome) => outcome }
  )
}

async function collect(world: CourierWorld) {
  await recordCodCollection(
    {
      shopId: world.shopId,
      shopOrderNumber: world.shopOrder.number,
      outcome: 'collected',
      amountMinor: 110000,
      note: null,
    },
    { actor: vendor(world), idempotency: null, present: (outcome) => outcome }
  )
}

// The dispatch jobs of this shop order, oldest first.
async function dispatchesOf(world: CourierWorld): Promise<Dispatch[]> {
  const jobs = await queued<Dispatch>('notifications.dispatch')
  return jobs
    .map((job) => job.data)
    .filter((data) => 'shop_order_id' in data && data.shop_order_id === world.shopOrder.id)
}

async function sendJobOf(deliveryId: string): Promise<Send> {
  const jobs = await queued<Send>('notifications.send_email')
  const found = jobs.filter((job) => job.data.delivery_id === deliveryId)
  if (found.length !== 1) throw new Error(`${found.length} send jobs for a row`)
  return found[0].data
}

// Dispatches and sends one event; answers its row and the email it sent.
async function deliver(event: Dispatch, emails: ReturnType<typeof captureEmails>) {
  const outcome = await dispatchNotification(event)
  if (outcome.kind !== 'queued') throw new Error(`dispatch gave ${outcome.kind}`)
  const row = await db.from('notification_deliveries').where('id', outcome.deliveryId).firstOrFail()
  const sent = await sendEmail(await sendJobOf(outcome.deliveryId))
  if (sent.kind !== 'sent') throw new Error(`send gave ${sent.kind}`)
  return { row, message: emails.fake.sent.at(-1)! }
}

function assertNoPersonal(
  assert: { notInclude: (a: string, b: string) => void },
  message: { subject: string; text: string; html: string }
) {
  for (const part of [message.subject, message.text, message.html]) {
    for (const value of [RECIPIENT.name, RECIPIENT.phone, RECIPIENT.area, NOTE]) {
      assert.notInclude(part, value)
    }
  }
}

test.group('T-NOT-004 the customer emails of a parcel and its cash', (group) => {
  let emails: ReturnType<typeof captureEmails>
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    emails = captureEmails()
    return () => emails.restore()
  })

  test('T-NOT-004 shipped: one row keyed by the step, one email with the courier, the tracking and the cash to pay [AC-FR-FUL-001-3]', async ({
    assert,
  }) => {
    const world = await courierWorld({ mode: 'manual' })
    await step(world, 'packed')
    await step(world, 'shipped', SHIP)
    const dispatches = await dispatchesOf(world)
    assert.deepEqual(
      dispatches.map((data) => data.event),
      ['shipment.updated']
    )
    const event = dispatches[0] as Extract<Dispatch, { event: 'shipment.updated' }>
    const shipped = await db
      .from('shipment_events')
      .where({ shipment_id: world.shipmentId, event: 'shipped' })
      .firstOrFail()
    assert.equal(event.shipment_event_id, shipped.id)

    const { row, message } = await deliver(event, emails)
    assert.include(row, {
      dedupe_key: `${shipped.id}:shipment.shipped.customer:${world.shopOrder.customerUserId}`,
      template: 'shipment.shipped.customer',
      recipient_user_id: world.shopOrder.customerUserId,
    })
    assert.deepEqual(row.to_address_hash, keyedHash(hmacKeys.notifyAddress.release(), EMAIL))
    assert.equal(message.to, EMAIL)
    assert.equal(message.subject, `Your DripNepal parcel ${world.shopOrder.number} is on its way`)
    for (const part of [message.text, message.html]) {
      for (const text of [
        'Sajilo Courier',
        'SJ-100200',
        SHIP.trackingUrl,
        world.shopOrder.number,
        formatNPR(110000),
        'Kurta suruwal',
      ]) {
        assert.include(part, text)
      }
    }
    assert.include(message.text, `Tracking number: SJ-100200`)
    assert.include(message.html, `href="${SHIP.trackingUrl}"`)
    assertNoPersonal(assert, message)
  })

  test('T-NOT-004 each step has its own email, a second failed attempt included, and none for packed or the return itself', async ({
    assert,
  }) => {
    const world = await courierWorld({ mode: 'manual' })
    const delivered = new Set<Dispatch>()
    const sent: Awaited<ReturnType<typeof deliver>>[] = []
    // Each step's email is dispatched and sent before the next step, as the jobs run in practice.
    const record = async (event: string, extra: Record<string, unknown> = {}) => {
      await step(world, event, extra)
      for (const job of await dispatchesOf(world)) {
        if ([...delivered].some((done) => JSON.stringify(done) === JSON.stringify(job))) continue
        delivered.add(job)
        sent.push(await deliver(job, emails))
      }
    }
    await record('shipped', SHIP)
    await record('shipped', { ...SHIP, trackingNumber: 'SJ-100299' })
    await record('delivery_failed', { failureReason: 'customer_unreachable', note: NOTE })
    await record('reattempt')
    await record('delivery_failed', { failureReason: 'refused' })
    await record('returning')
    await record('returned_to_origin', {
      items: [{ orderItemId: world.itemId, restockQuantity: 2 }],
    })
    assert.deepEqual(
      sent.map(({ row }) => row.template),
      [
        'shipment.shipped.customer',
        'shipment.tracking_updated.customer',
        'shipment.delivery_failed.customer',
        'shipment.reattempt.customer',
        'shipment.delivery_failed.customer',
        'shipment.returning.customer',
        'shop_order.cancelled.customer',
      ]
    )
    // The two failed attempts are two rows: the key names each step's own row.
    assert.notEqual(sent[2].row.dedupe_key, sent[4].row.dedupe_key)
    assert.include(sent[1].message.text, 'SJ-100299')
    assert.include(sent[2].message.text, "The courier couldn't reach you.")
    assert.include(sent[3].message.text, `Have ${formatNPR(110000)} ready in cash`)
    assert.include(sent[4].message.text, 'The parcel was refused at the door.')
    assert.include(sent[5].message.text, 'You owe nothing for it.')
    assert.equal(
      sent[6].message.subject,
      `Your DripNepal parcel ${world.shopOrder.number} was cancelled`
    )
    assert.include(sent[6].message.text, "couldn't be delivered and is back with")
    for (const { message } of sent) assertNoPersonal(assert, message)
  })

  test('T-NOT-004 a step email still queued when the return cancels the order is superseded', async ({
    assert,
  }) => {
    const world = await courierWorld({ mode: 'manual' })
    await step(world, 'shipped', SHIP)
    await step(world, 'delivery_failed', { failureReason: 'refused' })
    // Found by its step, not by position: jobs sent in one test transaction share `created_on`.
    const failedStep = await db
      .from('shipment_events')
      .where({ shipment_id: world.shipmentId, event: 'delivery_failed' })
      .firstOrFail()
    const pending = await dispatchesOf(world)
    const failed = pending.find(
      (data) => 'shipment_event_id' in data && data.shipment_event_id === failedStep.id
    )
    if (!failed) throw new Error('no dispatch for the delivery_failed step')
    const outcome = await dispatchNotification(failed)
    if (outcome.kind !== 'queued') throw new Error(outcome.kind)
    await step(world, 'returning')
    await step(world, 'returned_to_origin', {
      items: [{ orderItemId: world.itemId, restockQuantity: 2 }],
    })
    const sent = await sendEmail(await sendJobOf(outcome.deliveryId))
    assert.deepEqual(sent, { kind: 'failed', reason: 'superseded' })
    assert.lengthOf(emails.fake.sent, 0)
  })

  test('T-NOT-004 a cancellation email whose shop order is no longer cancelled is superseded', async ({
    assert,
  }) => {
    const world = await courierWorld({ mode: 'manual' })
    await step(world, 'shipped', SHIP)
    await step(world, 'delivery_failed', { failureReason: 'refused' })
    await step(world, 'returning')
    await step(world, 'returned_to_origin', {
      items: [{ orderItemId: world.itemId, restockQuantity: 2 }],
    })
    const dispatches = await dispatchesOf(world)
    const cancelled = dispatches.find((data) => data.event === 'shop_order.cancelled')!
    const outcome = await dispatchNotification(cancelled)
    if (outcome.kind !== 'queued') throw new Error(outcome.kind)
    await db
      .from('shop_orders')
      .where('id', world.shopOrder.id)
      .update({ status: 'accepted', cancel_reason: null, cancelled_at: null })
    const sent = await sendEmail(await sendJobOf(outcome.deliveryId))
    assert.deepEqual(sent, { kind: 'failed', reason: 'superseded' })
  })

  test("T-NOT-004 a courier's pickup gives the shipped email with the courier's name, and a guest's email is keyed to guest", async ({
    assert,
  }) => {
    const world = await courierWorld({ guest: true })
    // The parcel as a courier's pickup leaves it: booked on the shop's account, then shipped.
    await db
      .from('shipments')
      .where('id', world.shipmentId)
      .update({
        status: 'shipped',
        logistics_account_id: world.accountId,
        pickup_address_id: world.addressId,
        merchant_reference: `${world.shopOrder.number}-S1`,
        service_code: 'Door2Door',
        courier_name: 'Nepal Can Move',
        cod_amount_minor: 110000,
        external_shipment_id: '900300',
        booked_at: db.raw(`now() - interval '1 hour'`),
        shipped_at: db.raw('now()'),
        attempt_count: 1,
      })
    const [row] = await db
      .table('shipment_events')
      .insert({
        shipment_id: world.shipmentId,
        shop_id: world.shopId,
        event: 'picked_up',
        status: 'shipped',
        actor_type: 'provider',
        raw_status: 'Pickup Complete',
        provider_event_key: 'walk:pickup',
      })
      .returning('id')
    const { row: delivery, message } = await deliver(
      {
        event: 'shipment.updated',
        shop_order_id: world.shopOrder.id,
        shipment_event_id: row.id,
        request_id: null,
        causation_id: null,
      },
      emails
    )
    assert.include(delivery, {
      dedupe_key: `${row.id}:shipment.shipped.customer:guest`,
      template: 'shipment.shipped.customer',
      recipient_user_id: null,
    })
    assert.include(message.text, 'to Nepal Can Move.')
  })

  test('T-NOT-004 a step named with another shop order is dropped as order_missing', async ({
    assert,
  }) => {
    const world = await courierWorld({ mode: 'manual' })
    const other = await courierWorld({ mode: 'manual' })
    await step(world, 'shipped', SHIP)
    const [event] = await dispatchesOf(world)
    const stepId = 'shipment_event_id' in event ? event.shipment_event_id : ''
    const outcome = await dispatchNotification({
      event: 'shipment.updated',
      shop_order_id: other.shopOrder.id,
      shipment_event_id: stepId,
      request_id: null,
      causation_id: null,
    })
    assert.deepEqual(outcome, { kind: 'dropped', reason: 'order_missing' })
  })

  test('T-NOT-004 delivered gives the last day for a return, and the cash gives a receipt with the amount paid', async ({
    assert,
  }) => {
    const world = await courierWorld({ mode: 'manual' })
    await step(world, 'shipped', SHIP)
    await step(world, 'delivered')
    await collect(world)
    const dispatches = await dispatchesOf(world)
    // Jobs sent inside one test transaction share `created_on`, so the queue's order is not
    // the steps' order: the events are compared sorted and each job is found by what it names.
    assert.deepEqual(dispatches.map((data) => data.event).sort(), [
      'payment.cod_collected',
      'shipment.updated',
      'shipment.updated',
    ])
    const deliveredStep = await db
      .from('shipment_events')
      .where({ shipment_id: world.shipmentId, event: 'delivered' })
      .firstOrFail()
    const deliveredJob = dispatches.find(
      (data) => 'shipment_event_id' in data && data.shipment_event_id === deliveredStep.id
    )
    const receiptJob = dispatches.find((data) => data.event === 'payment.cod_collected')
    assert.isDefined(deliveredJob)
    assert.isDefined(receiptJob)
    const delivered = await deliver(deliveredJob!, emails)
    assert.equal(delivered.row.template, 'shipment.delivered.customer')
    const shipment = await db.from('shipments').where('id', world.shipmentId).firstOrFail()
    const until = formatDateTime((shipment.return_window_ends_at as Date).toISOString())
    assert.include(delivered.message.text, `you can ask for a return until ${until}`)
    const receipt = await deliver(receiptJob!, emails)
    assert.include(receipt.row, {
      dedupe_key: `${world.shopOrder.id}:payment.cod_collected.customer:${world.shopOrder.customerUserId}`,
      template: 'payment.cod_collected.customer',
    })
    assert.equal(
      receipt.message.subject,
      `Receipt for your DripNepal parcel ${world.shopOrder.number}`
    )
    assert.include(receipt.message.text, `You paid ${formatNPR(110000)} in cash`)
    assert.include(receipt.message.text, 'Kurta suruwal')
  })

  test('T-NOT-004 a replayed dispatch adds nothing, and a guest without an email gets no row', async ({
    assert,
  }) => {
    const world = await courierWorld({ mode: 'manual' })
    await step(world, 'shipped', SHIP)
    const [event] = await dispatchesOf(world)
    await deliver(event, emails)
    const replay = await dispatchNotification(event)
    assert.equal(replay.kind, 'duplicate')
    assert.lengthOf(emails.fake.sent, 1)

    // A guest who gave no email (AC-FR-CHK-001-6), whose order the shop confirmed by phone.
    const guest = await courierWorld({ mode: 'manual', guest: true })
    await db.from('orders').where('id', guest.orderId).update({ customer_email_snapshot: null })
    await step(guest, 'shipped', SHIP)
    const [guestEvent] = await dispatchesOf(guest)
    const outcome = await dispatchNotification(guestEvent)
    assert.deepEqual(outcome, { kind: 'dropped', reason: 'no_address' })
    const stepId = 'shipment_event_id' in guestEvent ? guestEvent.shipment_event_id : ''
    const rows = await db.from('notification_deliveries').where('dedupe_key', 'like', `${stepId}:%`)
    assert.lengthOf(rows, 0)
  })

  test('T-NOT-004 a receipt whose cash was put back by hand before it left is superseded', async ({
    assert,
  }) => {
    const world = await courierWorld({ mode: 'manual' })
    await step(world, 'shipped', SHIP)
    await collect(world)
    const dispatches = await dispatchesOf(world)
    const receipt = dispatches.find((data) => data.event === 'payment.cod_collected')!
    const outcome = await dispatchNotification(receipt)
    if (outcome.kind !== 'queued') throw new Error(outcome.kind)
    // 11 §10.15 B1, as staff would run it.
    await db.from('payments').where('id', world.paymentId).update({
      status: 'awaiting_collection',
      captured_minor: 0,
      captured_at: null,
    })
    await db
      .from('payment_allocations')
      .where('payment_id', world.paymentId)
      .update({ captured_minor: 0 })
    const sent = await sendEmail(await sendJobOf(outcome.deliveryId))
    assert.deepEqual(sent, { kind: 'failed', reason: 'superseded' })
    assert.lengthOf(emails.fake.sent, 0)
  })
})
