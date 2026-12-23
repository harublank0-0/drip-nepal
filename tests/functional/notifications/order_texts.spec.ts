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
import { encryptField } from '#modules/platform/crypto/field_encrypter'
import { keyedHash } from '#modules/platform/crypto/keyed_hash'
import type { JobEnvelope, JobPayloads } from '#modules/platform/jobs'
import { SmsSender } from '#modules/platform/ports/sms_sender'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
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
import { captureEmails } from '#tests/support/email'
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
 * - T-NOT-012: who is never texted. The email goes in each case.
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
  return jobs.map((job) => job.data).filter((data) => data.order_id === orderId)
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
      assert.isTrue(await emailsGo(order.id))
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
