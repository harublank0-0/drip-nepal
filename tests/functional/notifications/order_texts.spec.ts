import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import { appUrl } from '#config/app'
import { hmacKeys } from '#config/crypto'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { dispatchNotification } from '#modules/notifications/jobs/dispatch'
import { sendEmail } from '#modules/notifications/jobs/send_email'
import { sendSms } from '#modules/notifications/jobs/send_sms'
import { orderText } from '#modules/orders/queries'
import { encryptField } from '#modules/platform/crypto/field_encrypter'
import { keyedHash } from '#modules/platform/crypto/keyed_hash'
import type { JobEnvelope, JobPayloads } from '#modules/platform/jobs'
import { SmsSender } from '#modules/platform/ports/sms_sender'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import { formatNPR } from '#shared/format/money'
import { MAX_DELIVERY_ATTEMPTS } from '#shared/orders/fulfillment_events'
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
  insertAccountOrder,
  orderLines,
  placeBody,
  placedAccountOrder,
  placedGuestOrder,
  savedAddress,
  setSetting,
  tee,
} from '#tests/support/checkout'
import { key } from '#tests/support/courier_http'
import { courierWorld, RECIPIENT, type CourierWorld } from '#tests/support/courier'
import { captureEmails } from '#tests/support/email'
import { shopStep } from '#tests/support/fulfilment'
import { queued, useJobBoss } from '#tests/support/jobs'
import { captureLogs, type LogLine } from '#tests/support/logs'
import { CIPHERTEXT } from '#tests/support/schema_rows'
import { fakeClock } from '#tests/support/settings'
import { captureTexts } from '#tests/support/sms'
import { publishedPlain } from '#tests/support/storefront_products'

/*
 * The "order placed" text (01 FR-NOT-004; docs/03 §9; docs/05 §8.14). The
 * handlers are called directly with the queued payloads and the `SmsSender`
 * port is the capturing fake, as for the emails (order_emails.spec.ts). Orders
 * are placed through the real `placeOrder`, or inserted row by row where a test
 * needs an order of a chosen age.
 *
 * - T-NOT-010: one text for each order, also with two shops; a guest without an
 *   email gets it; a replay of the event and of the job sends none; the
 *   payloads, rows and log lines hold no number.
 * - T-NOT-011: never twice. A send in doubt and a row left `sending` are never
 *   sent again; only what surely did not go out is tried again.
 * - T-NOT-012: who is never texted. The email goes in each case, but for an order that has
 *   ended, whose email is dropped as well (T-NOT-002).
 *
 * Then the texts of a parcel's steps, "on its way" and a failed delivery, under
 * the same three IDs. The shop's steps run through the action on a
 * `courierWorld({ mode: 'manual' })`; where a test needs a second shop, a step
 * of a chosen age or a repeated one, the parcel's rows are inserted. The courier
 * job's steps are in tests/functional/orders/courier_flow.spec.ts.
 */

type Dispatch = JobPayloads['notifications.dispatch'] & JobEnvelope
type Send = JobPayloads['notifications.send_sms'] & JobEnvelope

// The number of the recipient in the snapshot of `insertAccountOrder`.
const INSERTED_NUMBER = '+9779812344567'

const hashOf = (value: string) => keyedHash(hmacKeys.notifyAddress.release(), value)

const eventOf = (orderId: string): Dispatch => ({
  event: 'order.placed',
  order_id: orderId,
  request_id: null,
  causation_id: null,
})

const textRows = (orderId: string) =>
  db
    .from('notification_deliveries')
    .where('dedupe_key', 'like', `${orderId}:order.placed.sms:%`)
    .select('*')

const emailRows = (orderId: string) =>
  db
    .from('notification_deliveries')
    .where('dedupe_key', 'like', `${orderId}:order.placed.customer:%`)
    .select('*')

const rowOf = (id: string) => db.from('notification_deliveries').where('id', id).firstOrFail()

async function orderIdOf(number: string) {
  const order = await db.from('orders').where('number', number).firstOrFail()
  return order.id as string
}

async function textJobs(orderId: string) {
  const jobs = await queued<Send>('notifications.send_sms')
  return jobs
    .map((job) => job.data)
    .filter((data) => data.event === 'order.placed' && data.order_id === orderId)
}

async function emailsGo(orderId: string) {
  const jobs = await queued<JobPayloads['notifications.send_email'] & JobEnvelope>(
    'notifications.send_email'
  )
  const rows = await emailRows(orderId)
  const job = jobs.find((found) => found.data.delivery_id === rows[0]?.id)
  if (!job) return false
  const outcome = await sendEmail(job.data)
  return outcome.kind === 'sent'
}

// An order of a new account and shop, placed `hoursAgo`, with its recipient's sealed number.
async function insertedOrder(hoursAgo = 0) {
  const w = await world()
  const { user } = await customer()
  const order = await insertAccountOrder(user.id, [w.shop.shopId], {
    placedAt: new Date(Date.now() - hoursAgo * 3_600_000),
  })
  return { ...order, userId: user.id as string, shopOrderId: order.shopOrders[0].id }
}

// An inserted order with its text's row and send job, the switch on.
async function queuedText() {
  await setSetting('order_sms_enabled', true)
  const order = await insertedOrder()
  await dispatchNotification(eventOf(order.id))
  const [row] = await textRows(order.id)
  const [job] = await textJobs(order.id)
  return { order, rowId: row.id as string, job }
}

// A row of another text, as an earlier send would have left it.
async function earlierText(
  values: Record<string, unknown> & { status: string; number?: string; hoursAgo?: number }
) {
  const { number = INSERTED_NUMBER, hoursAgo = 1, ...columns } = values
  await db.table('notification_deliveries').insert({
    dedupe_key: `earlier:${randomUUID()}`,
    channel: 'sms',
    template: 'order.placed.sms',
    to_address_hash: hashOf(number),
    sent_at: columns.status === 'sent' ? new Date() : null,
    created_at: new Date(Date.now() - hoursAgo * 3_600_000),
    ...columns,
  })
}

const alerts = (lines: readonly LogLine[]) =>
  lines.filter((line) => line.fields.alert === 'notifications.sms_daily_limit')

function setUp(group: Parameters<Parameters<typeof test.group>[1]>[0]) {
  const fakes = {} as {
    texts: ReturnType<typeof captureTexts>
    emails: ReturnType<typeof captureEmails>
  }
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    resetDeliveryFeeCache()
    resetCheckoutStatusCache()
    fakes.texts = captureTexts()
    fakes.emails = captureEmails()
    return () => {
      fakes.texts.restore()
      fakes.emails.restore()
      resetDeliveryFeeCache()
      resetCheckoutStatusCache()
    }
  })
  group.each.teardown(forgetMade)
  return fakes
}

test.group('T-NOT-010 the order placed text', (group) => {
  const fakes = setUp(group)

  test("T-NOT-010 a signed-in order gives one text to the recipient's number beside its email, and a replay of the event or of the job sends none", async ({
    assert,
  }) => {
    await setSetting('order_sms_enabled', true)
    const placed = await placedAccountOrder()
    const orderId = await orderIdOf(placed.number)

    const lines = await captureLogs(async () => {
      const outcome = await dispatchNotification(eventOf(orderId))
      assert.equal(outcome.kind, 'queued')
      if (outcome.kind === 'queued') assert.lengthOf(outcome.deliveryIds, 2)
    })
    const rows = await textRows(orderId)
    assert.lengthOf(rows, 1)
    assert.deepInclude(rows[0], {
      dedupe_key: `${orderId}:order.placed.sms:${placed.user.id}`,
      channel: 'sms',
      template: 'order.placed.sms',
      recipient_user_id: placed.user.id,
      shop_id: null,
      status: 'queued',
      attempts: 0,
    })
    assert.deepEqual(rows[0].to_address_hash, hashOf(PHONE_E164))
    const jobs = await textJobs(orderId)
    assert.deepEqual(jobs, [
      {
        delivery_id: rows[0].id,
        event: 'order.placed',
        order_id: orderId,
        request_id: null,
        causation_id: orderId,
      },
    ])

    const sendLines = await captureLogs(async () => {
      assert.deepEqual(await sendSms(jobs[0]), { kind: 'sent', providerMessageId: 'fake-1' })
    })
    assert.deepEqual(fakes.texts.fake.sent, [
      {
        toE164: PHONE_E164,
        text: `DripNepal: we got your order ${placed.number}. Pay ${formatNPR(PLACED_TOTAL).replace(String.fromCharCode(0xa0), ' ')} in cash on delivery. Track it: ${new URL(`/track/${placed.number}`, appUrl)}`,
        template: 'order.placed.sms',
      },
    ])
    assert.equal(fakes.texts.fake.contexts[0].timeoutMs, 20_000)
    const sent = await rowOf(rows[0].id)
    assert.include(sent, { status: 'sent', attempts: 1, provider_message_id: 'fake-1' })
    assert.isNotNull(sent.sent_at)
    assert.isTrue(await emailsGo(orderId))

    assert.deepEqual(await dispatchNotification(eventOf(orderId)), { kind: 'duplicate' })
    assert.deepEqual(await sendSms(jobs[0]), { kind: 'not_queued' })
    assert.lengthOf(await textRows(orderId), 1)
    assert.lengthOf(await textJobs(orderId), 1)
    assert.lengthOf(fakes.texts.fake.sent, 1)

    const written = JSON.stringify([lines, sendLines, jobs, await textRows(orderId)])
    assert.notInclude(written, PHONE)
  })

  test('T-NOT-010 a guest without an email gets the text, and a replay sends none', async ({
    assert,
  }) => {
    await setSetting('order_sms_enabled', true)
    const placed = await placedGuestOrder({
      guest: { name: 'Sita Shrestha', phone: PHONE, email: null, age_confirmed: true },
    })
    const orderId = await orderIdOf(placed.number)

    const lines = await captureLogs(async () => {
      const outcome = await dispatchNotification(eventOf(orderId))
      assert.equal(outcome.kind, 'queued')
    })
    const rows = await textRows(orderId)
    assert.lengthOf(rows, 1)
    assert.deepInclude(rows[0], {
      dedupe_key: `${orderId}:order.placed.sms:guest`,
      recipient_user_id: null,
    })
    assert.lengthOf(await emailRows(orderId), 0)
    const [job] = await textJobs(orderId)
    await sendSms(job)
    assert.lengthOf(fakes.texts.fake.sent, 1)

    assert.deepEqual(await dispatchNotification(eventOf(orderId)), {
      kind: 'dropped',
      reason: 'no_address',
    })
    assert.lengthOf(await textRows(orderId), 1)
    assert.lengthOf(await textJobs(orderId), 1)
    assert.notInclude(JSON.stringify(lines), PHONE)
  })

  test('T-NOT-010 a replay that finds the email row still makes the text of an order that has none', async ({
    assert,
  }) => {
    const order = await insertedOrder()
    await dispatchNotification(eventOf(order.id))
    await setSetting('order_sms_enabled', true)
    const outcome = await dispatchNotification(eventOf(order.id))
    const rows = await textRows(order.id)
    assert.deepEqual(outcome, {
      kind: 'queued',
      deliveryId: rows[0].id,
      deliveryIds: [rows[0].id],
    })
    assert.lengthOf(await emailRows(order.id), 1)
  })

  test('T-NOT-010 a number that does not decrypt fails the job, and the email is safe', async ({
    assert,
  }) => {
    await setSetting('order_sms_enabled', true)
    const order = await insertedOrder()
    await db.rawQuery(
      `UPDATE orders SET shipping_address =
         jsonb_set(shipping_address, '{recipient_phone_enc}', to_jsonb(?::text)) WHERE id = ?`,
      [CIPHERTEXT, order.id]
    )
    for (let run = 0; run < 2; run++) {
      await assert.rejects(() => dispatchNotification(eventOf(order.id)))
    }
    assert.lengthOf(await textRows(order.id), 0)
    assert.lengthOf(await emailRows(order.id), 1)
    assert.isTrue(await emailsGo(order.id))
  })

  test('T-NOT-010 an order of two shops gets one text for the whole order', async ({ assert }) => {
    await setSetting('order_sms_enabled', true)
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
    const orderId = await orderIdOf(response.body.data.number)

    await dispatchNotification(eventOf(orderId))
    const jobs = await textJobs(orderId)
    assert.lengthOf(jobs, 1)
    await sendSms(jobs[0])
    assert.lengthOf(fakes.texts.fake.sent, 1)
    assert.include(fakes.texts.fake.sent[0].text, 'Rs 7,597')
  })
})

test.group('T-NOT-011 a text is never sent twice', (group) => {
  const fakes = setUp(group)

  test('T-NOT-011 {label} fails the row as in doubt, and no later run sends it')
    .with([
      { label: 'a send in doubt', fail: 'in_doubt', lastError: 'timeout; in_doubt' },
      { label: 'any other error', fail: 'bug', lastError: 'TypeError; in_doubt' },
    ])
    .run(async ({ assert }, { fail, lastError }) => {
      const { rowId, job } = await queuedText()
      if (fail === 'bug') fakes.texts.fake.throwNext(new TypeError('to 9812344567'))
      else fakes.texts.fake.failNext('in_doubt')

      const outcome = await sendSms(job)
      assert.deepEqual(outcome, { kind: 'failed', reason: lastError })
      assert.include(await rowOf(rowId), {
        status: 'failed',
        attempts: 1,
        last_error: lastError,
      })
      assert.deepEqual(await sendSms(job), { kind: 'not_queued' })
      assert.equal(fakes.texts.fake.calls, 1)
    })

  test('T-NOT-011 a refused text is failed with its reason and not tried again', async ({
    assert,
  }) => {
    const { rowId, job } = await queuedText()
    fakes.texts.fake.failNext('refused', { reason: 'number_refused' })
    assert.deepEqual(await sendSms(job), { kind: 'failed', reason: 'number_refused' })
    assert.include(await rowOf(rowId), { status: 'failed', last_error: 'number_refused' })
    assert.deepEqual(await sendSms(job), { kind: 'not_queued' })
    assert.equal(fakes.texts.fake.calls, 1)
  })

  test('T-NOT-011 a row left sending by a run that never ended it is failed as in doubt and never sent', async ({
    assert,
  }) => {
    const { rowId, job } = await queuedText()
    await db
      .from('notification_deliveries')
      .where('id', rowId)
      .update({ status: 'sending', attempts: 1, last_error: 'rate_limited' })
    assert.deepEqual(await sendSms(job), { kind: 'failed', reason: 'in_doubt' })
    assert.include(await rowOf(rowId), {
      status: 'failed',
      attempts: 1,
      last_error: 'rate_limited; in_doubt',
    })
    assert.equal(fakes.texts.fake.calls, 0)
  })

  test('T-NOT-011 when the result cannot be recorded the row stays sending, and the retry does not send', async ({
    assert,
  }) => {
    const { rowId, job } = await queuedText()
    // PostgreSQL refuses a NUL in text, so the update that records the send fails.
    fakes.texts.fake.providerMessageId = 'bad\u0000id'
    await assert.rejects(() => sendSms(job))
    assert.include(await rowOf(rowId), { status: 'sending', attempts: 1 })

    assert.deepEqual(await sendSms(job), { kind: 'failed', reason: 'in_doubt' })
    assert.include(await rowOf(rowId), { status: 'failed', last_error: 'in_doubt' })
    assert.equal(fakes.texts.fake.calls, 1)
  })

  test('T-NOT-011 a result for a row that is no longer sending is said once and changes nothing', async ({
    assert,
  }) => {
    const { rowId, job } = await queuedText()
    fakes.texts.fake.during = () =>
      db
        .from('notification_deliveries')
        .where('id', rowId)
        .update({ status: 'failed', last_error: 'in_doubt' })
    fakes.texts.fake.failNext('retryable')
    const lines = await captureLogs(async () => {
      assert.deepEqual(await sendSms(job), { kind: 'not_queued' })
    })
    assert.include(await rowOf(rowId), { status: 'failed', last_error: 'in_doubt' })
    assert.isDefined(lines.find((line) => line.fields.event === 'notifications.text_not_recorded'))
  })

  test('T-NOT-011 a text that surely did not go out returns to the queue, the job fails, and the retry sends it once', async ({
    assert,
  }) => {
    const { rowId, job } = await queuedText()
    fakes.texts.fake.failNext('retryable', { reason: 'account_invalid_api_key' })
    await assert.rejects(() => sendSms(job), 'Text not sent (retryable): account_invalid_api_key')
    assert.include(await rowOf(rowId), {
      status: 'queued',
      attempts: 1,
      last_error: 'account_invalid_api_key',
    })
    const outcome = await sendSms(job)
    assert.equal(outcome.kind, 'sent')
    assert.include(await rowOf(rowId), { status: 'sent', attempts: 2 })
    assert.lengthOf(fakes.texts.fake.sent, 1)
  })

  test('T-NOT-011 a failure of our own before the provider is called is not in doubt, and the retry sends the text once', async ({
    assert,
  }) => {
    const { rowId, job } = await queuedText()
    const { fake } = fakes.texts
    app.container.swap(SmsSender, () => {
      throw new Error('no sender')
    })
    try {
      await assert.rejects(() => sendSms(job), 'no sender')
    } finally {
      app.container.swap(SmsSender, () => fake)
    }
    assert.include(await rowOf(rowId), {
      status: 'queued',
      attempts: 1,
      last_error: 'not_prepared',
    })
    const outcome = await sendSms(job)
    assert.equal(outcome.kind, 'sent')
    assert.lengthOf(fake.sent, 1)
  })

  test('T-NOT-011 a job whose row does not exist completes with a warning', async ({ assert }) => {
    const { job } = await queuedText()
    const outcome = await sendSms({ ...job, delivery_id: randomUUID() })
    assert.deepEqual(outcome, { kind: 'missing' })
    assert.equal(fakes.texts.fake.calls, 0)
  })
})

test.group('T-NOT-012 who is never texted', (group) => {
  const fakes = setUp(group)

  // Sends the job and expects the row `failed` for `reason`, with no call to the provider.
  async function refusedWith(assert: Assert, rowId: string, job: Send, reason: string) {
    assert.deepEqual(await sendSms(job), { kind: 'failed', reason })
    assert.include(await rowOf(rowId), { status: 'failed', attempts: 0, last_error: reason })
    assert.equal(fakes.texts.fake.calls, 0)
  }

  test('T-NOT-012 with the switch off dispatch makes the email alone, without a warning', async ({
    assert,
  }) => {
    const order = await insertedOrder()
    const lines = await captureLogs(async () => {
      await dispatchNotification(eventOf(order.id))
    })
    assert.lengthOf(await textRows(order.id), 0)
    assert.lengthOf(await textJobs(order.id), 0)
    assert.notInclude(JSON.stringify(lines), 'text_not')
    assert.isTrue(await emailsGo(order.id))
  })

  test('T-NOT-012 the switch turned off after dispatch stops the text, and the email goes', async ({
    assert,
  }) => {
    const { order, rowId, job } = await queuedText()
    await setSetting('order_sms_enabled', false)
    await refusedWith(assert, rowId, job, 'sms_off')
    assert.isTrue(await emailsGo(order.id))
  })

  test('T-NOT-012 an order older than 2 hours gets no text row, a warning, and its email', async ({
    assert,
  }) => {
    await setSetting('order_sms_enabled', true)
    const order = await insertedOrder(3)
    const lines = await captureLogs(async () => {
      await dispatchNotification(eventOf(order.id))
    })
    assert.lengthOf(await textRows(order.id), 0)
    const warning = lines.find((line) => line.fields.event === 'notifications.text_not_dispatched')
    assert.include(warning!.fields, { order_id: order.id, reason: 'too_late' })
    assert.isTrue(await emailsGo(order.id))
  })

  test('T-NOT-012 an order that grows older than 2 hours before the send is not texted', async ({
    assert,
  }) => {
    const { rowId, job } = await queuedText()
    const clock = fakeClock()
    try {
      clock.advance(2 * 3_600_000 + 60_000)
      await refusedWith(assert, rowId, job, 'too_late')
    } finally {
      clock.restore()
    }
  })

  test('T-NOT-012 an order whose shop orders are all {status} is not texted')
    .with([
      {
        status: 'cancelled',
        columns: { cancel_reason: 'customer_cancelled', cancelled_at: new Date() },
      },
      {
        status: 'rejected',
        columns: { rejection_reason: 'out_of_stock', rejected_at: new Date() },
      },
    ])
    .run(async ({ assert }, { status, columns }) => {
      const { order, rowId, job } = await queuedText()
      await db
        .from('shop_orders')
        .where('id', order.shopOrderId)
        .update({ status, ...columns })
      await refusedWith(assert, rowId, job, 'superseded')
      // Its email is dropped too (05 §8.14).
      assert.isFalse(await emailsGo(order.id))
    })

  test("T-NOT-012 a recipient's number that changed before the send is not texted", async ({
    assert,
  }) => {
    const { order, rowId, job } = await queuedText()
    const sealed = encryptField('+9779800000001', 'orders.shipping_address.recipient_phone_enc')
    await db.rawQuery(
      `UPDATE orders SET shipping_address =
         jsonb_set(shipping_address, '{recipient_phone_enc}', to_jsonb(?::text)) WHERE id = ?`,
      [sealed, order.id]
    )
    await refusedWith(assert, rowId, job, 'address_changed')
    assert.isTrue(await emailsGo(order.id))
  })

  test('T-NOT-012 a number erased before the send is not texted', async ({ assert }) => {
    const { order, rowId, job } = await queuedText()
    await db.rawQuery(
      `UPDATE orders SET customer_email_snapshot = NULL,
         shipping_address = jsonb_set(shipping_address, '{recipient_phone_enc}', 'null')
        WHERE id = ?`,
      [order.id]
    )
    await refusedWith(assert, rowId, job, 'recipient_unreachable')
  })

  test('T-NOT-012 a number erased before dispatch gives no row and a warning', async ({
    assert,
  }) => {
    await setSetting('order_sms_enabled', true)
    const order = await insertedOrder()
    await db.rawQuery(
      `UPDATE orders SET customer_email_snapshot = NULL,
         shipping_address = jsonb_set(shipping_address, '{recipient_phone_enc}', 'null')
        WHERE id = ?`,
      [order.id]
    )
    const lines = await captureLogs(async () => {
      await dispatchNotification(eventOf(order.id))
    })
    assert.lengthOf(await textRows(order.id), 0)
    const warning = lines.find((line) => line.fields.event === 'notifications.text_not_dispatched')
    assert.include(warning!.fields, { reason: 'no_address' })
  })

  test('T-NOT-012 the fourth text to a number in 24 hours is not sent', async ({ assert }) => {
    const { order, rowId, job } = await queuedText()
    await earlierText({ status: 'sent' })
    await earlierText({ status: 'sending' })
    await earlierText({ status: 'failed', last_error: 'timeout; in_doubt', hoursAgo: 23 })
    await refusedWith(assert, rowId, job, 'number_limit')
    assert.isTrue(await emailsGo(order.id))
  })

  test('T-NOT-012 texts that cost nothing, older ones and other numbers do not count against a number', async ({
    assert,
  }) => {
    const { job } = await queuedText()
    await earlierText({ status: 'sent' })
    await earlierText({ status: 'sent' })
    await earlierText({ status: 'failed', last_error: 'number_refused' })
    await earlierText({ status: 'queued' })
    await earlierText({ status: 'sent', hoursAgo: 25 })
    await earlierText({ status: 'sent', number: '+9779800000002' })
    await earlierText({ status: 'sent', channel: 'email' })
    const outcome = await sendSms(job)
    assert.equal(outcome.kind, 'sent')
  })

  test('T-NOT-012 the text past the daily limit is not sent and raises the alert', async ({
    assert,
  }) => {
    const { order, rowId, job } = await queuedText()
    await setSetting('order_sms_per_day', 1)
    await earlierText({ status: 'sent', number: '+9779800000002' })
    const lines = await captureLogs(async () => {
      await refusedWith(assert, rowId, job, 'daily_limit')
    })
    assert.lengthOf(alerts(lines), 1)
    assert.include(alerts(lines)[0].fields, { delivery_id: rowId, limit: 1 })
    assert.isTrue(await emailsGo(order.id))
  })

  test('T-NOT-012 the last text within the daily limit is sent without an alert', async ({
    assert,
  }) => {
    const { job } = await queuedText()
    await setSetting('order_sms_per_day', 2)
    await earlierText({ status: 'sent', number: '+9779800000002' })
    const lines = await captureLogs(async () => {
      const outcome = await sendSms(job)
      assert.equal(outcome.kind, 'sent')
    })
    assert.lengthOf(alerts(lines), 0)
  })
})

type ParcelDispatch = Extract<Dispatch, { event: 'shipment.updated' }>

const COURIER = { courierName: 'Sajilo Courier' }

const trackUrl = (number: string) => new URL(`/track/${number}`, appUrl).toString()

const parcelRows = () =>
  db
    .from('notification_deliveries')
    .where('channel', 'sms')
    .where('template', 'like', 'shipment.%')
    .select('*')

const emailsOf = (shipmentEventId: string) =>
  db
    .from('notification_deliveries')
    .where('channel', 'email')
    .where('dedupe_key', 'like', `${shipmentEventId}:%`)
    .select('*')

async function textJobOf(shipmentEventId: string) {
  const jobs = await queued<Send>('notifications.send_sms')
  const found = jobs
    .map((job) => job.data)
    .filter((data) => 'shipment_event_id' in data && data.shipment_event_id === shipmentEventId)
  if (found.length !== 1) throw new Error(`${found.length} text jobs for a step`)
  return found[0]
}

// The shop's dispatch job of the step `event` recorded last on the parcel.
async function stepEvent(parcel: CourierWorld, event: string): Promise<ParcelDispatch> {
  const step = await db
    .from('shipment_events')
    .where({ shipment_id: parcel.shipmentId, event })
    .orderBy('id', 'desc')
    .firstOrFail()
  const jobs = await queued<ParcelDispatch>('notifications.dispatch')
  const found = jobs.find((job) => job.data.shipment_event_id === step.id)
  if (!found) throw new Error(`no dispatch for ${event}`)
  return found.data
}

// A step of the shop's parcel, recorded and dispatched; answers its dispatch job.
async function dispatched(
  parcel: CourierWorld,
  event: string,
  extra: Record<string, unknown> = {}
) {
  await shopStep(parcel, event, extra)
  const job = await stepEvent(parcel, event)
  await dispatchNotification(job)
  return job
}

// A parcel with its text queued, the switch on: the shop's step `shipped`, or a failed attempt.
async function queuedParcelText(kind: 'shipped' | 'delivery_failed') {
  await setSetting('order_sms_enabled', true)
  const parcel = await courierWorld({ mode: 'manual' })
  let job = await dispatched(parcel, 'shipped', COURIER)
  if (kind === 'delivery_failed') {
    job = await dispatched(parcel, 'delivery_failed', { failureReason: 'customer_unreachable' })
  }
  const send = await textJobOf(job.shipment_event_id)
  return { parcel, event: job, send, rowId: send.delivery_id }
}

// A parcel of an inserted shop order as it stands once it has left.
async function insertedParcel(shopOrderId: string) {
  const shopOrder = await db.from('shop_orders').where('id', shopOrderId).firstOrFail()
  const [row] = await db
    .table('shipments')
    .insert({
      shop_order_id: shopOrderId,
      shop_id: shopOrder.shop_id,
      status: 'shipped',
      shipped_at: new Date(),
      courier_name: 'Sajilo Courier',
      attempt_count: 1,
    })
    .returning('id')
  return { shipmentId: row.id as string, shopOrderId, shopId: shopOrder.shop_id as string }
}

// A step row on an inserted parcel, and the dispatch job that names it.
async function insertedStep(
  parcel: Awaited<ReturnType<typeof insertedParcel>>,
  event: string,
  columns: Record<string, unknown> = {}
): Promise<ParcelDispatch> {
  const [row] = await db
    .table('shipment_events')
    .insert({
      shipment_id: parcel.shipmentId,
      shop_id: parcel.shopId,
      event,
      status: event === 'picked_up' || event === 'in_transit' ? 'shipped' : event,
      actor_type: 'system',
      ...columns,
    })
    .returning('id')
  return {
    event: 'shipment.updated',
    shop_order_id: parcel.shopOrderId,
    shipment_event_id: row.id,
    request_id: null,
    causation_id: null,
  }
}

test.group('T-NOT-010 the texts of a parcel', (group) => {
  const fakes = setUp(group)

  test('T-NOT-010 a shipped parcel gives one text beside its email, with the cash still to pay, and a replay sends none', async ({
    assert,
  }) => {
    await setSetting('order_sms_enabled', true)
    const parcel = await courierWorld({ mode: 'manual' })
    await shopStep(parcel, 'shipped', COURIER)
    const event = await stepEvent(parcel, 'shipped')

    const lines = await captureLogs(async () => {
      const outcome = await dispatchNotification(event)
      assert.equal(outcome.kind, 'queued')
      if (outcome.kind === 'queued') assert.lengthOf(outcome.deliveryIds, 2)
    })
    const rows = await parcelRows()
    assert.lengthOf(rows, 1)
    assert.deepInclude(rows[0], {
      dedupe_key: `${parcel.shipmentId}:shipment.shipped.sms:${parcel.shopOrder.customerUserId}`,
      template: 'shipment.shipped.sms',
      recipient_user_id: parcel.shopOrder.customerUserId,
      status: 'queued',
    })
    assert.deepEqual(rows[0].to_address_hash, hashOf(RECIPIENT.phone))
    const send = await textJobOf(event.shipment_event_id)
    assert.deepEqual(send, {
      delivery_id: rows[0].id,
      event: 'shipment.updated',
      shipment_event_id: event.shipment_event_id,
      request_id: null,
      causation_id: event.shipment_event_id,
    })

    const outcome = await sendSms(send)
    assert.equal(outcome.kind, 'sent')
    assert.deepEqual(fakes.texts.fake.sent, [
      {
        toE164: RECIPIENT.phone,
        text: `DripNepal: your parcel is on its way (order ${parcel.orderNumber}). Keep Rs 1,100 ready in cash. Track it: ${trackUrl(parcel.orderNumber)}`,
        template: 'shipment.shipped.sms',
      },
    ])

    assert.deepEqual(await dispatchNotification(event), { kind: 'duplicate' })
    assert.deepEqual(await sendSms(send), { kind: 'not_queued' })
    assert.lengthOf(await parcelRows(), 1)
    assert.lengthOf(fakes.texts.fake.sent, 1)
    assert.notInclude(JSON.stringify([lines, send, await parcelRows()]), RECIPIENT.digits)
  })

  test('T-NOT-010 each failed attempt has its own text; a reattempt and the way back have none', async ({
    assert,
  }) => {
    await setSetting('order_sms_enabled', true)
    const parcel = await courierWorld({ mode: 'manual' })
    await dispatched(parcel, 'shipped', COURIER)
    const first = await dispatched(parcel, 'delivery_failed', { failureReason: 'refused' })
    const firstText = await sendSms(await textJobOf(first.shipment_event_id))
    assert.equal(firstText.kind, 'sent')
    await dispatched(parcel, 'reattempt')
    const second = await dispatched(parcel, 'delivery_failed', { failureReason: 'refused' })
    const secondText = await sendSms(await textJobOf(second.shipment_event_id))
    assert.equal(secondText.kind, 'sent')
    await dispatched(parcel, 'returning')

    const rows = await parcelRows()
    assert.sameMembers(
      rows.map((row) => row.dedupe_key),
      [
        `${parcel.shipmentId}:shipment.shipped.sms:${parcel.shopOrder.customerUserId}`,
        `${first.shipment_event_id}:shipment.delivery_failed.sms:${parcel.shopOrder.customerUserId}`,
        `${second.shipment_event_id}:shipment.delivery_failed.sms:${parcel.shopOrder.customerUserId}`,
      ]
    )
    assert.equal(
      fakes.texts.fake.sent[0].text,
      `DripNepal: the courier could not deliver your parcel (order ${parcel.orderNumber}). To arrange another try, open ${trackUrl(parcel.orderNumber)}`
    )
  })

  test('T-NOT-010 a tracking correction and a delivery give no text', async ({ assert }) => {
    const parcel = await courierWorld({ mode: 'manual' })
    await shopStep(parcel, 'shipped', COURIER)
    await setSetting('order_sms_enabled', true)
    // The first step's text is never dispatched, so only the steps below could make one.
    await shopStep(parcel, 'shipped', { ...COURIER, trackingNumber: 'SJ-100299' })
    const corrected = await db
      .from('shipment_events')
      .where({ shipment_id: parcel.shipmentId, event: 'shipped' })
      .whereRaw(`metadata ->> 'tracking_corrected' = 'true'`)
      .firstOrFail()
    const jobs = await queued<ParcelDispatch>('notifications.dispatch')
    await dispatchNotification(
      jobs.find((job) => job.data.shipment_event_id === corrected.id)!.data
    )
    await dispatched(parcel, 'delivered')
    assert.lengthOf(await parcelRows(), 0)
  })

  test('T-NOT-010 a guest without an email gets the text', async ({ assert }) => {
    await setSetting('order_sms_enabled', true)
    const parcel = await courierWorld({ mode: 'manual', guest: true })
    await db.from('orders').where('id', parcel.orderId).update({ customer_email_snapshot: null })
    await shopStep(parcel, 'shipped', COURIER)
    const event = await stepEvent(parcel, 'shipped')

    const outcome = await dispatchNotification(event)
    assert.equal(outcome.kind, 'queued')
    const rows = await parcelRows()
    assert.deepInclude(rows[0], {
      dedupe_key: `${parcel.shipmentId}:shipment.shipped.sms:guest`,
      recipient_user_id: null,
    })
    assert.lengthOf(await emailsOf(event.shipment_event_id), 0)
    await sendSms(await textJobOf(event.shipment_event_id))
    assert.lengthOf(fakes.texts.fake.sent, 1)
    assert.deepEqual(await dispatchNotification(event), { kind: 'dropped', reason: 'no_address' })
    assert.lengthOf(await parcelRows(), 1)
  })

  test('T-NOT-010 an order of two shops gets one text for each parcel', async ({ assert }) => {
    await setSetting('order_sms_enabled', true)
    const first = await world()
    const second = await world()
    const { user } = await customer()
    const order = await insertAccountOrder(user.id, [first.shop.shopId, second.shop.shopId], {
      placedAt: new Date(),
    })
    for (const shopOrder of order.shopOrders) {
      const event = await insertedStep(await insertedParcel(shopOrder.id), 'shipped')
      await dispatchNotification(event)
      await sendSms(await textJobOf(event.shipment_event_id))
    }
    assert.lengthOf(await parcelRows(), 2)
    assert.lengthOf(fakes.texts.fake.sent, 2)
    // Each parcel's own cash, not the order's total of both.
    for (const { text } of fakes.texts.fake.sent) assert.include(text, 'Keep Rs 1,100 ready')
  })

  test('T-NOT-010 a parcel whose cash is collected is not asked to keep cash ready', async ({
    assert,
  }) => {
    const { send, parcel } = await queuedParcelText('shipped')
    await db
      .from('payments')
      .where('id', parcel.paymentId)
      .update({ status: 'collected', captured_minor: 110000, captured_at: new Date() })
    await db
      .from('payment_allocations')
      .where('payment_id', parcel.paymentId)
      .update({ captured_minor: 110000 })
    await sendSms(send)
    assert.equal(
      fakes.texts.fake.sent[0].text,
      `DripNepal: your parcel is on its way (order ${parcel.orderNumber}). Track it: ${trackUrl(parcel.orderNumber)}`
    )
  })

  test('T-NOT-010 a replay that finds the email row still makes the text of a step that has none', async ({
    assert,
  }) => {
    const parcel = await courierWorld({ mode: 'manual' })
    const event = await dispatched(parcel, 'shipped', COURIER)
    await setSetting('order_sms_enabled', true)
    const outcome = await dispatchNotification(event)
    const rows = await parcelRows()
    assert.deepEqual(outcome, {
      kind: 'queued',
      deliveryId: rows[0].id,
      deliveryIds: [rows[0].id],
    })
    assert.lengthOf(await emailsOf(event.shipment_event_id), 1)
  })

  test('T-NOT-010 a number that does not decrypt fails the job of a step, and its email is safe', async ({
    assert,
  }) => {
    await setSetting('order_sms_enabled', true)
    const parcel = await courierWorld({ mode: 'manual' })
    await db.rawQuery(
      `UPDATE orders SET shipping_address =
         jsonb_set(shipping_address, '{recipient_phone_enc}', to_jsonb(?::text)) WHERE id = ?`,
      [CIPHERTEXT, parcel.orderId]
    )
    await shopStep(parcel, 'shipped', COURIER)
    const event = await stepEvent(parcel, 'shipped')
    for (let run = 0; run < 2; run++) {
      await assert.rejects(() => dispatchNotification(event))
    }
    assert.lengthOf(await parcelRows(), 0)
    assert.lengthOf(await emailsOf(event.shipment_event_id), 1)
  })
})

test.group("T-NOT-011 a parcel's text is never sent twice", (group) => {
  const fakes = setUp(group)

  test('T-NOT-011 a parcel reported as picked up again gets no second text', async ({ assert }) => {
    await setSetting('order_sms_enabled', true)
    const order = await insertedOrder()
    const parcel = await insertedParcel(order.shopOrderId)
    const first = await insertedStep(parcel, 'picked_up')
    await dispatchNotification(first)
    await sendSms(await textJobOf(first.shipment_event_id))
    const again = await insertedStep(parcel, 'picked_up')
    await dispatchNotification(again)

    assert.lengthOf(await parcelRows(), 1)
    assert.lengthOf(await emailsOf(again.shipment_event_id), 1)
    assert.lengthOf(fakes.texts.fake.sent, 1)
  })

  test("T-NOT-011 a parcel's text in doubt is not sent again", async ({ assert }) => {
    const { send, rowId } = await queuedParcelText('delivery_failed')
    fakes.texts.fake.failNext('in_doubt')
    assert.deepEqual(await sendSms(send), { kind: 'failed', reason: 'timeout; in_doubt' })
    assert.deepEqual(await sendSms(send), { kind: 'not_queued' })
    assert.include(await rowOf(rowId), { status: 'failed', attempts: 1 })
    assert.equal(fakes.texts.fake.calls, 1)
  })
})

test.group('T-NOT-012 who is never texted about a parcel', (group) => {
  const fakes = setUp(group)

  async function refusedWith(assert: Assert, rowId: string, job: Send, reason: string) {
    assert.deepEqual(await sendSms(job), { kind: 'failed', reason })
    assert.include(await rowOf(rowId), { status: 'failed', attempts: 0, last_error: reason })
    assert.equal(fakes.texts.fake.calls, 0)
  }

  test('T-NOT-012 with the switch off a step makes the email alone, without a warning', async ({
    assert,
  }) => {
    const parcel = await courierWorld({ mode: 'manual' })
    await shopStep(parcel, 'shipped', COURIER)
    const event = await stepEvent(parcel, 'shipped')
    const lines = await captureLogs(async () => {
      await dispatchNotification(event)
    })
    assert.lengthOf(await parcelRows(), 0)
    assert.lengthOf(await emailsOf(event.shipment_event_id), 1)
    assert.notInclude(JSON.stringify(lines), 'text_not')
  })

  test("T-NOT-012 the switch turned off after dispatch stops a parcel's text", async ({
    assert,
  }) => {
    const { rowId, send } = await queuedParcelText('shipped')
    await setSetting('order_sms_enabled', false)
    await refusedWith(assert, rowId, send, 'sms_off')
  })

  test('T-NOT-012 the {kind} text of a shop order that was {status} meanwhile is not sent')
    .with([
      {
        kind: 'shipped' as const,
        status: 'cancelled',
        columns: { cancel_reason: 'admin_cancelled', cancelled_at: new Date() },
      },
      {
        kind: 'delivery_failed' as const,
        status: 'rejected',
        columns: { rejection_reason: 'out_of_stock', rejected_at: new Date() },
      },
    ])
    .run(async ({ assert }, { kind, status, columns }) => {
      const { parcel, rowId, send } = await queuedParcelText(kind)
      await db
        .from('shop_orders')
        .where('id', parcel.shopOrder.id)
        .update({ status, ...columns })
      await refusedWith(assert, rowId, send, 'superseded')
    })

  test('T-NOT-012 the shipped text of a parcel that has since {label} is not sent')
    .with([
      { label: 'had a failed attempt', steps: ['delivery_failed'] },
      { label: 'been delivered', steps: ['delivered'] },
      { label: 'turned back', steps: ['delivery_failed', 'returning'] },
    ])
    .run(async ({ assert }, { steps }) => {
      const { parcel, rowId, send } = await queuedParcelText('shipped')
      for (const event of steps) {
        await shopStep(parcel, event, {
          failureReason: event === 'delivery_failed' ? 'refused' : null,
        })
      }
      await refusedWith(assert, rowId, send, 'superseded')
    })

  test('T-NOT-012 the failed delivery text of a parcel that has since {label} is not sent')
    .with([
      { label: 'gone out again', step: 'reattempt' },
      { label: 'turned back', step: 'returning' },
    ])
    .run(async ({ assert }, { step }) => {
      const { parcel, rowId, send } = await queuedParcelText('delivery_failed')
      await shopStep(parcel, step)
      await refusedWith(assert, rowId, send, 'superseded')
    })

  test('T-NOT-012 the last failed attempt allowed is not offered another try', async ({
    assert,
  }) => {
    const { parcel } = await queuedParcelText('delivery_failed')
    for (let attempt = 2; attempt < MAX_DELIVERY_ATTEMPTS; attempt++) {
      await shopStep(parcel, 'reattempt')
      await shopStep(parcel, 'delivery_failed', { failureReason: 'refused' })
    }
    await shopStep(parcel, 'reattempt')
    const last = await dispatched(parcel, 'delivery_failed', { failureReason: 'refused' })
    const send = await textJobOf(last.shipment_event_id)
    await refusedWith(assert, send.delivery_id, send, 'superseded')
  })

  test('T-NOT-012 the text of a parcel cancelled and booked again is not sent', async ({
    assert,
  }) => {
    const { parcel, rowId, send } = await queuedParcelText('shipped')
    // Only a courier's booking can be cancelled, so the row is made one as it is cancelled.
    await db
      .from('shipments')
      .where('id', parcel.shipmentId)
      .update({
        status: 'cancelled',
        cancelled_at: new Date(),
        shipped_at: null,
        logistics_account_id: parcel.accountId,
        pickup_address_id: parcel.addressId,
        merchant_reference: `${parcel.shopOrder.number}-S1`,
        cod_amount_minor: 110000,
      })
    // The new parcel has left too: only the event's own shipment tells the two apart.
    await insertedParcel(parcel.shopOrder.id)
    await refusedWith(assert, rowId, send, 'superseded')
  })

  test('T-NOT-012 a step recorded more than 2 hours ago gets no text, whenever it happened', async ({
    assert,
  }) => {
    await setSetting('order_sms_enabled', true)
    const order = await insertedOrder()
    const parcel = await insertedParcel(order.shopOrderId)
    const old = await insertedStep(parcel, 'picked_up', {
      created_at: new Date(Date.now() - 3 * 3_600_000),
      occurred_at: new Date(),
    })
    const lines = await captureLogs(async () => {
      await dispatchNotification(old)
    })
    assert.lengthOf(await parcelRows(), 0)
    assert.lengthOf(await emailsOf(old.shipment_event_id), 1)
    const warning = lines.find((line) => line.fields.event === 'notifications.text_not_dispatched')
    assert.include(warning!.fields, {
      shipment_event_id: old.shipment_event_id,
      reason: 'too_late',
    })
  })

  test('T-NOT-012 a step that happened days ago but was recorded just now is texted', async ({
    assert,
  }) => {
    await setSetting('order_sms_enabled', true)
    const order = await insertedOrder(72)
    const parcel = await insertedParcel(order.shopOrderId)
    const event = await insertedStep(parcel, 'picked_up', {
      occurred_at: new Date(Date.now() - 72 * 3_600_000),
    })
    await dispatchNotification(event)
    const outcome = await sendSms(await textJobOf(event.shipment_event_id))
    assert.equal(outcome.kind, 'sent')
  })

  test("T-NOT-012 a parcel's text that waits more than 2 hours is not sent", async ({ assert }) => {
    const { rowId, send } = await queuedParcelText('shipped')
    const clock = fakeClock()
    try {
      clock.advance(2 * 3_600_000 + 60_000)
      await refusedWith(assert, rowId, send, 'too_late')
    } finally {
      clock.restore()
    }
  })

  test("T-NOT-012 a parcel's text is not sent to a number that changed or was erased", async ({
    assert,
  }) => {
    const changed = await queuedParcelText('shipped')
    const sealed = encryptField('+9779800000009', 'orders.shipping_address.recipient_phone_enc')
    await db.rawQuery(
      `UPDATE orders SET shipping_address =
         jsonb_set(shipping_address, '{recipient_phone_enc}', to_jsonb(?::text)) WHERE id = ?`,
      [sealed, changed.parcel.orderId]
    )
    await refusedWith(assert, changed.rowId, changed.send, 'address_changed')

    const erased = await queuedParcelText('shipped')
    await db.rawQuery(
      `UPDATE orders SET customer_email_snapshot = NULL,
         shipping_address = jsonb_set(shipping_address, '{recipient_phone_enc}', 'null')
        WHERE id = ?`,
      [erased.parcel.orderId]
    )
    await refusedWith(assert, erased.rowId, erased.send, 'recipient_unreachable')
  })

  test("T-NOT-012 a parcel's text goes after 4 texts to the number in 24 hours", async ({
    assert,
  }) => {
    const { send } = await queuedParcelText('delivery_failed')
    for (let n = 0; n < 4; n++) {
      await earlierText({ status: 'sent', number: RECIPIENT.phone })
    }
    const outcome = await sendSms(send)
    assert.equal(outcome.kind, 'sent')
  })

  test("T-NOT-012 a parcel's sixth text to a number in 24 hours is not sent", async ({
    assert,
  }) => {
    const { rowId, send } = await queuedParcelText('delivery_failed')
    for (const template of [
      'order.placed.sms',
      'order.placed.sms',
      'order.placed.sms',
      'shipment.shipped.sms',
      'shipment.delivery_failed.sms',
    ]) {
      await earlierText({ status: 'sent', number: RECIPIENT.phone, template })
    }
    await refusedWith(assert, rowId, send, 'number_limit')
  })

  test("T-NOT-012 parcel texts count against the limit of the order's text", async ({ assert }) => {
    const { rowId, job } = await queuedText()
    for (let n = 0; n < 3; n++) {
      await earlierText({ status: 'sent', template: 'shipment.shipped.sms' })
    }
    await refusedWith(assert, rowId, job, 'number_limit')
  })

  test("T-NOT-011 a parcel's job names no order, so a worker that knows only the order's text fails instead of sending it", async ({
    assert,
  }) => {
    const { send } = await queuedParcelText('shipped')
    assert.notProperty(send, 'order_id')
    // What that worker reads first: no order, not another one.
    await assert.rejects(() => orderText((send as { order_id?: string }).order_id as string))
  })

  test('T-NOT-012 a row whose template does not fit its step is a bug, and nothing is sent', async ({
    assert,
  }) => {
    const { rowId, send } = await queuedParcelText('shipped')
    await db
      .from('notification_deliveries')
      .where('id', rowId)
      .update({ template: 'shipment.delivery_failed.sms' })
    await assert.rejects(() => sendSms(send), /another event's template/)
    assert.include(await rowOf(rowId), { status: 'queued', attempts: 0 })
    assert.equal(fakes.texts.fake.calls, 0)
  })
})
