import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { appUrl } from '#config/app'
import { remindCodOutcome } from '#modules/orders/actions/remind_cod_outcome'
import { sendCodOutcomeReminder } from '#modules/orders/jobs/cod_outcome_reminder'
import { JOB_SCHEMA, type JobEnvelope, type JobPayloads } from '#modules/platform/jobs'
import { dispatchNotification } from '#modules/notifications/jobs/dispatch'
import { sendEmail } from '#modules/notifications/jobs/send_email'
import { formatDateTime } from '#shared/format/date'
import { formatNPR } from '#shared/format/money'
import { collect, deliver } from '#tests/support/completion'
import { courierWorld, RECIPIENT, type CourierWorld } from '#tests/support/courier'
import { key, send, signIn } from '#tests/support/courier_http'
import { captureEmails } from '#tests/support/email'
import { queued, useJobBoss } from '#tests/support/jobs'

/*
 * T-NOT-005, the shop's COD-outcome reminder (docs/05 §8.9, §6.3 `delivered`, §6.5
 * `collected`; 01 AC-FR-PAY-001-3; 02 AC-J13-11, AC-J13-14; R1-S part 6e-ii):
 *
 * - the sends: the shop's `delivered` with the cash not recorded, and the shop's `collected`
 *   while the parcel is on its way, queue `orders.cod_outcome_reminder` for 24 hours later,
 *   keyed by the shop order (`stately`); a step that leaves nothing open queues none. The
 *   courier's `delivered` is in tests/functional/orders/courier_flow.spec.ts, and the rule
 *   itself, with the courier path, in tests/unit/orders/cod_outcome.spec.ts;
 * - the job: it reads the rows, and sends the shop's email naming the step still missing,
 *   or nothing when the shop recorded it since;
 * - dispatch and send: the owner's and the contact address's rows, the email's content
 *   with no customer contact data, and the time-bound check at send (05 §8.14).
 *
 * The real actions record the steps through the API where the test is about a sender;
 * elsewhere the rows are set as those steps leave them (`tests/support/completion.ts`).
 */

const DUE = 110000
const DAY = 24 * 60 * 60

type Dispatch = JobPayloads['notifications.dispatch'] & JobEnvelope
type Send = JobPayloads['notifications.send_email'] & JobEnvelope

const base = (world: CourierWorld) =>
  `/api/v1/seller/shops/${world.slug}/orders/${world.shopOrder.number}`

async function codWorld() {
  const world = await courierWorld({ mode: 'manual' })
  const owner = await signIn(world.ownerId)
  const step = async (body: Record<string, unknown>) => {
    const response = await send(owner, 'POST', `${base(world)}/fulfillment-events`, body, {
      'Idempotency-Key': key(),
    })
    if (response.status !== 200) throw new Error(`setup step failed: ${response.text}`)
  }
  const cash = async (body: Record<string, unknown>) => {
    const response = await send(owner, 'POST', `${base(world)}/cod-collection`, body, {
      'Idempotency-Key': key(),
    })
    if (response.status !== 200) throw new Error(`cod-collection answered ${response.status}`)
  }
  return { world, step, cash }
}

const SHIPPED = { event: 'shipped', courier_name: 'Sajilo Courier' }

// The parcel handed to the shop's own rider, as `shipped` leaves it.
async function ship(shipmentId: string) {
  await db
    .from('shipments')
    .where('id', shipmentId)
    .update({
      status: 'shipped',
      courier_name: 'Own rider',
      shipped_at: db.raw("now() - interval '1 hour'"),
      attempt_count: 1,
    })
}

// The shop order ended under the reminder (any terminal status will do for the rule).
async function cancel(world: CourierWorld) {
  await db
    .from('shop_orders')
    .where('id', world.shopOrder.id)
    .update({
      status: 'cancelled',
      cancel_reason: 'undeliverable',
      cancelled_at: db.raw('now()'),
    })
}

async function shopNameOf(world: CourierWorld) {
  const row = await db.from('shop_orders').where('id', world.shopOrder.id).firstOrFail()
  return row.shop_name_snapshot as string
}

async function reminders(world: CourierWorld) {
  return db
    .from(`${JOB_SCHEMA}.job`)
    .where('name', 'orders.cod_outcome_reminder')
    .whereRaw(`data ->> 'shop_order_id' = ?`, [world.shopOrder.id])
    .select('singleton_key', 'start_after', 'created_on', 'data', 'state')
}

async function dispatchesOf(world: CourierWorld) {
  const jobs = await queued<Dispatch>('notifications.dispatch')
  return jobs
    .map((job) => job.data)
    .filter(
      (data) =>
        data.event === 'shop_order.cod_outcome_reminder' &&
        data.shop_order_id === world.shopOrder.id
    )
}

const reminderEvent = (world: CourierWorld, missing: 'collection' | 'delivery'): Dispatch => ({
  event: 'shop_order.cod_outcome_reminder',
  shop_order_id: world.shopOrder.id,
  missing,
  request_id: null,
  causation_id: null,
})

async function dispatched(event: Dispatch) {
  const outcome = await dispatchNotification(event)
  if (outcome.kind !== 'queued') throw new Error(`dispatch gave ${outcome.kind}`)
  const jobs = await queued<Send>('notifications.send_email')
  const sends = outcome.deliveryIds.map((id) => {
    const found = jobs.filter((job) => job.data.delivery_id === id)
    if (found.length !== 1) throw new Error(`dispatch queued ${found.length} send jobs for a row`)
    return found[0].data
  })
  return { deliveryIds: outcome.deliveryIds, sends }
}

const rowsOf = (world: CourierWorld) =>
  db
    .from('notification_deliveries')
    .where('dedupe_key', 'like', `${world.shopOrder.id}:%`)
    .orderBy('created_at')
    .orderBy('id')

test.group('T-NOT-005 the shop is reminded of a COD outcome it has not recorded', (group) => {
  let emails: ReturnType<typeof captureEmails>
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    emails = captureEmails()
    return () => emails.restore()
  })

  test('T-NOT-005 a parcel delivered with its cash not recorded queues one reminder for 24 hours later, keyed by the shop order (AC-J13-11)', async ({
    assert,
  }) => {
    const { world, step } = await codWorld()
    await step(SHIPPED)
    await step({ event: 'delivered' })

    const jobs = await reminders(world)
    assert.lengthOf(jobs, 1)
    assert.equal(jobs[0].singleton_key, world.shopOrder.id)
    assert.equal(jobs[0].state, 'created')
    // IDs only (docs/09 §7.2).
    assert.sameMembers(Object.keys(jobs[0].data), ['shop_order_id', 'request_id', 'causation_id'])
    const delay = (jobs[0].start_after.getTime() - jobs[0].created_on.getTime()) / 1000
    assert.closeTo(delay, DAY, 60)
  })

  test('T-NOT-005 cash recorded while the parcel is on its way queues one reminder to record the delivery (AC-J13-14)', async ({
    assert,
  }) => {
    const { world, step, cash } = await codWorld()
    await step(SHIPPED)
    await cash({ outcome: 'collected', amount_minor: DUE })

    const jobs = await reminders(world)
    assert.lengthOf(jobs, 1)
    assert.equal(jobs[0].singleton_key, world.shopOrder.id)
    const delay = (jobs[0].start_after.getTime() - jobs[0].created_on.getTime()) / 1000
    assert.closeTo(delay, DAY, 60)
  })

  test('T-NOT-005 a step that leaves nothing open queues no reminder: {case}')
    .with([
      { case: 'delivered after the cash was recorded', cash: 'before', outcome: 'collected' },
      { case: 'the cash recorded after the delivery', cash: 'after', outcome: 'collected' },
      { case: 'the cash recorded as not collected', cash: 'after', outcome: 'not_collected' },
    ] as const)
    .run(async ({ assert }, row) => {
      const { world, step, cash } = await codWorld()
      if (row.cash === 'before') {
        // Set directly, so the collection's own reminder is not there to hide this one.
        await ship(world.shipmentId)
        await collect(world.paymentId)
        await step({ event: 'delivered' })
      } else {
        await deliver(world.shipmentId)
        await cash(
          row.outcome === 'collected'
            ? { outcome: 'collected', amount_minor: DUE }
            : { outcome: 'not_collected' }
        )
      }
      assert.lengthOf(await reminders(world), 0)
    })

  test('T-NOT-005 while a reminder waits, another one for the same shop order is refused', async ({
    assert,
  }) => {
    const world = await courierWorld({ mode: 'manual' })
    const facts = {
      shopOrderStatus: 'accepted',
      shipmentStatus: 'delivered',
      codStatus: 'awaiting_collection',
      courierPath: false,
    }
    const [first, second] = await db.transaction(async (trx) => [
      await remindCodOutcome(trx, world.shopOrder.id, facts, null),
      await remindCodOutcome(trx, world.shopOrder.id, facts, null),
    ])
    assert.isTrue(first)
    assert.isFalse(second)
    assert.lengthOf(await reminders(world), 1)
  })

  test('T-NOT-005 the job asks the shop for the cash of a delivered parcel', async ({ assert }) => {
    const world = await courierWorld({ mode: 'manual' })
    await deliver(world.shipmentId)

    assert.equal(await sendCodOutcomeReminder(world.shopOrder.id, null), 'queued')
    const sent = await dispatchesOf(world)
    assert.lengthOf(sent, 1)
    assert.include(sent[0], { missing: 'collection', shop_order_id: world.shopOrder.id })
  })

  test('T-NOT-005 the job asks the shop for the delivery of a parcel whose cash is recorded', async ({
    assert,
  }) => {
    const world = await courierWorld({ mode: 'manual' })
    await ship(world.shipmentId)
    await collect(world.paymentId)

    assert.equal(await sendCodOutcomeReminder(world.shopOrder.id, null), 'queued')
    const sent = await dispatchesOf(world)
    assert.lengthOf(sent, 1)
    assert.include(sent[0], { missing: 'delivery' })
  })

  test('T-NOT-005 the job sends nothing once the shop recorded the step: {case}')
    .with([
      { case: 'the cash recorded after the delivery', state: 'both' },
      { case: 'the shop order cancelled', state: 'cancelled' },
    ] as const)
    .run(async ({ assert }, row) => {
      const world = await courierWorld({ mode: 'manual' })
      await deliver(world.shipmentId)
      if (row.state === 'both') await collect(world.paymentId)
      else await cancel(world)

      assert.equal(await sendCodOutcomeReminder(world.shopOrder.id, null), 'stale')
      assert.lengthOf(await dispatchesOf(world), 0)
    })

  test('T-NOT-005 the job of a shop order that does not exist sends nothing', async ({
    assert,
  }) => {
    assert.equal(await sendCodOutcomeReminder(randomUUID(), null), 'missing')
  })

  test('T-NOT-005 the cash reminder reaches the owner and the contact address once each, with the order, the cash, the date and its page, and nothing about the customer', async ({
    assert,
  }) => {
    const world = await courierWorld({ mode: 'manual' })
    await deliver(world.shipmentId)
    const shop = await db.from('shops').where('id', world.shopId).firstOrFail()
    const owner = await db.from('users').where('id', world.ownerId).firstOrFail()
    const parcel = await db.from('shipments').where('id', world.shipmentId).firstOrFail()
    const deliveredOn = formatDateTime(new Date(parcel.delivered_at).toISOString())
    const shopName = await shopNameOf(world)

    const { sends } = await dispatched(reminderEvent(world, 'collection'))
    const rows = await rowsOf(world)
    assert.deepEqual(
      rows.map((row) => [row.dedupe_key, row.template, row.recipient_user_id, row.shop_id]),
      [
        [
          `${world.shopOrder.id}:shop_order.record_cash_reminder.shop:${world.ownerId}`,
          'shop_order.record_cash_reminder.shop',
          world.ownerId,
          null,
        ],
        [
          `${world.shopOrder.id}:shop_order.record_cash_reminder.shop:shop-${world.shopId}`,
          'shop_order.record_cash_reminder.shop',
          null,
          world.shopId,
        ],
      ]
    )
    // A replay adds no row and no send.
    const replay = await dispatchNotification(reminderEvent(world, 'collection'))
    assert.equal(replay.kind, 'duplicate')
    assert.lengthOf(await rowsOf(world), 2)

    for (const job of sends) {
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
      assert.equal(message.subject, `Record the cash for order ${world.shopOrder.number}`)
      for (const part of [message.text, message.html]) {
        assert.include(part, world.shopOrder.number)
        assert.include(part, shopName)
        assert.include(part, formatNPR(DUE))
        assert.include(part, deliveredOn, 'the delivery date')
        assert.include(part, link)
        assert.notInclude(part, RECIPIENT.name)
        assert.notInclude(part, RECIPIENT.digits)
        assert.notInclude(part, RECIPIENT.area)
      }
    }
  })

  test('T-NOT-005 the delivery reminder asks the shop to mark the parcel delivered', async ({
    assert,
  }) => {
    const world = await courierWorld({ mode: 'manual' })
    await ship(world.shipmentId)
    await collect(world.paymentId)
    // Hours back, so the email's date is the collection's and not the send's.
    await db
      .from('payments')
      .where('id', world.paymentId)
      .update({ captured_at: db.raw("now() - interval '5 hours'") })
    const payment = await db.from('payments').where('id', world.paymentId).firstOrFail()
    const collectedOn = formatDateTime(new Date(payment.captured_at).toISOString())

    const { sends } = await dispatched(reminderEvent(world, 'delivery'))
    assert.lengthOf(sends, 2)
    const outcome = await sendEmail(sends[0])
    assert.equal(outcome.kind, 'sent')
    const [message] = emails.fake.sent
    assert.equal(message.template, 'shop_order.record_delivery_reminder.shop')
    assert.equal(message.subject, `Mark order ${world.shopOrder.number} as delivered`)
    for (const part of [message.text, message.html]) {
      assert.include(part, formatNPR(DUE))
      assert.include(part, collectedOn, 'the date the cash was recorded')
    }
  })

  test(
    'T-NOT-005 a reminder whose step moved on before the send fails its rows as superseded, and nothing is sent (05 §8.14): {case}'
  )
    .with([
      { case: 'the cash recorded', missing: 'collection', change: 'collect' },
      { case: 'the delivery recorded', missing: 'delivery', change: 'deliver' },
      { case: 'the shop order ended', missing: 'collection', change: 'cancel' },
    ] as const)
    .run(async ({ assert }, row) => {
      const world = await courierWorld({ mode: 'manual' })
      if (row.missing === 'collection') {
        await deliver(world.shipmentId)
      } else {
        await ship(world.shipmentId)
        await collect(world.paymentId)
      }
      const { deliveryIds, sends } = await dispatched(reminderEvent(world, row.missing))
      if (row.change === 'collect') await collect(world.paymentId)
      else if (row.change === 'deliver') await deliver(world.shipmentId)
      else await cancel(world)

      for (const job of sends) {
        assert.deepEqual(await sendEmail(job), { kind: 'failed', reason: 'superseded' })
      }
      assert.lengthOf(emails.fake.sent, 0)
      const rows = await db.from('notification_deliveries').whereIn('id', deliveryIds)
      assert.isTrue(rows.every((r) => r.status === 'failed' && r.last_error === 'superseded'))
    })

  test('T-NOT-005 a contact address changed before the send fails its row as address_changed', async ({
    assert,
  }) => {
    const world = await courierWorld({ mode: 'manual' })
    await deliver(world.shipmentId)
    const { sends } = await dispatched(reminderEvent(world, 'collection'))
    await db
      .from('shops')
      .where('id', world.shopId)
      .update({ contact_email: `moved-${randomUUID()}@example.com` })

    const rows = await rowsOf(world)
    const contactRow = rows.find((row) => row.shop_id !== null)!
    const job = sends.find((data) => data.delivery_id === contactRow.id)!
    assert.deepEqual(await sendEmail(job), { kind: 'failed', reason: 'address_changed' })
  })

  test('T-NOT-005 a reminder for a shop order that does not exist is dropped', async ({
    assert,
  }) => {
    const outcome = await dispatchNotification({
      event: 'shop_order.cod_outcome_reminder',
      shop_order_id: randomUUID(),
      missing: 'collection',
      request_id: null,
      causation_id: null,
    })
    assert.deepEqual(outcome, { kind: 'dropped', reason: 'order_missing' })
  })
})
