import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import encryption from '@adonisjs/core/services/encryption'
import db from '@adonisjs/lucid/services/db'
import { hmacKeys } from '#config/crypto'
import { requestChatCode } from '#modules/messaging/actions/request_chat_code'
import { verifyChatCode } from '#modules/messaging/actions/verify_chat_code'
import { dispatchNotification } from '#modules/notifications/jobs/dispatch'
import { sendEmail } from '#modules/notifications/jobs/send_email'
import { keyedHash } from '#modules/platform/crypto/keyed_hash'
import type { JobEnvelope, JobPayloads } from '#modules/platform/jobs'
import { clientNetwork } from '#modules/platform/rate_limits'
import { EmailNotSent } from '#modules/platform/ports/email_sender'
import {
  chatVisitor,
  codeInJob,
  forgetChatCodes,
  guestChat,
  liveCodeOf,
} from '#tests/support/chat_guests'
import { captureEmails } from '#tests/support/email'
import { forgetKeys, randomIPv4 } from '#tests/support/identity'
import { queued, useJobBoss } from '#tests/support/jobs'
import { activeShop } from '#tests/support/listings'
import { captureLogs, writtenAs } from '#tests/support/logs'
import { insertConversation, insertUser } from '#tests/support/schema_rows'

/*
 * The email of chat's code (docs/07 §3.8 "Chat's email code"; 04a §14.3; 09 §2.3 item 7; chat
 * part C3): `chat_code.issued`, queued by the real `requestChatCode`, goes through the two jobs of
 * `notifications` (`dispatchNotification`, `sendEmail`), called with the payloads they were
 * queued with, and the `EmailSender` port is the capturing fake.
 *
 * - T-SEC-047, what is sent: to an address that a guest conversation has, one delivery row of the
 *   template `chat.code` with no user and no shop, the keyed hash of the address and the key
 *   `<code>:chat.code:guest`, and one email: the code, how long it works and that whoever did not
 *   ask for it can ignore it, with no link, and no shop, guest name or message; the subject does
 *   not hold the code.
 * - T-SEC-047, what is not: for an address no guest conversation has, an account's included, and for
 *   a code used, replaced, expired, out of tries, or gone with its browser's row, no row and no
 *   job, with a warning of IDs only; an event dispatched again, also after its code was used or
 *   went with its browser's row, adds nothing and logs nothing, and a job run twice sends once
 *   (T-NOT-101).
 * - T-SEC-050 (chat part C6): an address whose only guest chat the shop has blocked, with a block that
 *   does not follow the customer, counts as one without: the code would open nothing (07 §3.8).
 * - T-SEC-047, the second look of `sendEmail` (07 §3.8 "Retries"): a row whose code stopped working
 *   after dispatch fails with `token_not_usable` and sends nothing, a `token_enc` that does not
 *   decrypt for its purpose with `token_undecryptable`, an address that is no longer the one
 *   hashed with `address_changed`; a retryable failure keeps the row queued and the later retry,
 *   within the code's life, sends it.
 * - T-SEC-047, no secret in a log line: neither the code nor the address.
 */

type DispatchPayload = Extract<
  JobPayloads['notifications.dispatch'],
  { event: 'chat_code.issued' }
> &
  JobEnvelope
type SendPayload = Extract<JobPayloads['notifications.send_email'], { event: 'chat_code.issued' }> &
  JobEnvelope

const networks: string[] = []
const addresses: string[] = []

async function forgetLimits() {
  for (const network of networks.splice(0)) await forgetKeys('chat_code_ip', network)
  await forgetChatCodes(...addresses.splice(0))
}

const freshEmail = () => {
  const email = `sita-${randomUUID()}@example.com`
  addresses.push(email)
  return email
}

// A browser that asks for a code for `email`, by the real action, and the event it queued.
async function asked(email: string, visitorId?: string) {
  const browser = visitorId ? { id: visitorId } : await chatVisitor()
  const id = browser.id
  const ip = randomIPv4()
  networks.push(clientNetwork(ip))
  await requestChatCode({ browser: { kind: 'guest', visitorId: id }, email, ip, requestId: null })
  const live = await liveCodeOf(id)
  const jobs = await queued<DispatchPayload>('notifications.dispatch')
  const job = jobs.find((queuedJob) => queuedJob.data.chat_email_code_id === live.id)
  if (!job) throw new Error('requestChatCode queued no event')
  return { visitorId: id, codeId: live.id as string, email, event: job.data }
}

const deliveriesOf = (codeId: string) =>
  db.from('notification_deliveries').where('dedupe_key', `${codeId}:chat.code:guest`)

const delivery = (id: string) => db.from('notification_deliveries').where('id', id).firstOrFail()

async function sendJobsOf(deliveryId: string) {
  const jobs = await queued<SendPayload>('notifications.send_email')
  return jobs.filter((job) => job.data.delivery_id === deliveryId).map((job) => job.data)
}

// Dispatches an event and returns the one send_email payload it queued.
async function dispatched(event: DispatchPayload) {
  const outcome = await dispatchNotification(event)
  if (outcome.kind !== 'queued') throw new Error(`dispatch gave ${outcome.kind}`)
  const jobs = await sendJobsOf(outcome.deliveryId)
  if (jobs.length !== 1) throw new Error(`dispatch queued ${jobs.length} send jobs`)
  return { deliveryId: outcome.deliveryId, job: jobs[0] }
}

// An address some guest has chatted under, with the shop, the name and the first message.
async function chattedUnder(email: string, values: Record<string, unknown> = {}) {
  const shop = await activeShop()
  const browser = await chatVisitor()
  const chat = await guestChat(shop.id, {
    ...values,
    started_visitor_id: browser.id,
    guest_email: email,
    guest_name: 'Quentin Quirk',
  })
  const message = await db
    .from('conversation_messages')
    .where('id', chat.messageId)
    .select('body')
    .firstOrFail()
  return { shop, name: 'Quentin Quirk', text: message.body as string }
}

test.group('T-SEC-047 the email of a chat code', (group) => {
  let emails: ReturnType<typeof captureEmails>
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    emails = captureEmails()
    return async () => {
      emails.restore()
      await forgetLimits()
    }
  })

  test('T-SEC-047 an address that a guest conversation has gets one delivery row, one job and one email: the code and its life, no link, and no shop, name or message', async ({
    assert,
  }) => {
    const email = freshEmail()
    const chat = await chattedUnder(email)
    const { codeId, event } = await asked(email)
    const code = await codeInJob(codeId)

    const first = await dispatchNotification(event)
    const second = await dispatchNotification(event)
    const third = await dispatchNotification(event)
    assert.equal(first.kind, 'queued')
    assert.deepEqual([second.kind, third.kind], ['duplicate', 'duplicate'])

    const rows = await deliveriesOf(codeId)
    assert.lengthOf(rows, 1)
    const [row] = rows
    assert.equal(row.dedupe_key, `${codeId}:chat.code:guest`)
    assert.include(row, { channel: 'email', template: 'chat.code', status: 'queued', attempts: 0 })
    // No user and no shop; only the keyed hash of the address is stored (docs/04a §14.3).
    assert.isNull(row.recipient_user_id)
    assert.isNull(row.shop_id)
    assert.deepEqual(row.to_address_hash, keyedHash(hmacKeys.notifyAddress.release(), email))

    const jobs = await sendJobsOf(row.id)
    assert.lengthOf(jobs, 1)
    assert.include(jobs[0], {
      event: 'chat_code.issued',
      chat_email_code_id: codeId,
      token_enc: event.token_enc,
      causation_id: codeId,
    })

    // The job delivered twice, then the event replayed once more: still one email.
    const sent = await sendEmail(jobs[0])
    const resent = await sendEmail(jobs[0])
    const late = await dispatchNotification(event)
    assert.equal(sent.kind, 'sent')
    assert.equal(resent.kind, 'not_queued')
    assert.equal(late.kind, 'duplicate')
    assert.lengthOf(emails.fake.sent, 1)
    const after = await delivery(row.id)
    assert.include(after, { status: 'sent', attempts: 1, provider_message_id: 'fake-1' })

    const [message] = emails.fake.sent
    assert.equal(message.to, email)
    assert.equal(message.template, 'chat.code')
    assert.equal(message.idempotencyKey, row.id)
    // Only chat's reply emails name a stop page (T-NOT-007): no List-Unsubscribe here.
    assert.isUndefined(message.listUnsubscribe)
    // The code, how long it works, and what to do with it.
    assert.include(message.text, code)
    assert.include(message.html, code)
    assert.match(message.text, /only for 10 minutes after it was asked for/)
    assert.match(message.text, /didn't ask/)
    assert.match(message.text, /Enter it only on DripNepal's chat page/)
    assert.match(message.text, /Nobody from DripNepal or a shop will ever ask you for it/)
    // No link of any kind, and nothing of the chat: no shop, guest name or message.
    assert.notMatch(message.text, /https?:\/\//)
    assert.notMatch(message.html, /href=/)
    for (const hidden of [chat.shop.name, chat.name, chat.text, chat.shop.slug]) {
      for (const part of [message.subject, message.text, message.html]) {
        assert.notInclude(part, hidden)
      }
    }
    // A lock screen shows the subject: it holds no code.
    assert.equal(message.subject, 'Your DripNepal chat code')
    assert.notInclude(message.subject, code)
  })

  test('T-SEC-047 an address that no guest conversation has, an account’s included, gets no row, no job and no email, with a warning of IDs only', async ({
    assert,
  }) => {
    // An address that was never used in a chat here, and the address of an account whose own chat has no guest column.
    const never = freshEmail()
    const accountId = await insertUser()
    const account = await db.from('users').where('id', accountId).firstOrFail()
    const shop = await activeShop()
    await insertConversation(shop.id, { customer_user_id: accountId })

    for (const email of [never, account.email as string]) {
      addresses.push(email)
      const { codeId, event } = await asked(email)
      const code = await codeInJob(codeId)
      const outcomes: string[] = []
      const lines = await captureLogs(async () => {
        const outcome = await dispatchNotification(event)
        outcomes.push(outcome.kind === 'dropped' ? outcome.reason : outcome.kind)
      })
      assert.deepEqual(outcomes, ['no_guest_chat'])
      assert.lengthOf(await deliveriesOf(codeId), 0)
      const sendJobs = await queued<SendPayload>('notifications.send_email')
      assert.lengthOf(
        sendJobs.filter((job) => job.data.chat_email_code_id === codeId),
        0
      )
      assert.lengthOf(emails.fake.sent, 0)

      const warnings = lines.filter((line) => line.fields.event === 'notifications.email_not_sent')
      assert.lengthOf(warnings, 1)
      assert.include(warnings[0].fields, { chat_email_code_id: codeId, reason: 'no_guest_chat' })
      const output = writtenAs(lines)
      for (const secret of [code, email]) assert.notInclude(output, secret)
    }
  })

  test('T-SEC-050 an address whose only guest chat is blocked by the shop, with a block that does not follow the customer, gets no row, no job and no email, as one without a chat; with a block that follows, or an open chat beside it, the code goes', async ({
    assert,
  }) => {
    const shopBlocked = { shop_blocked_at: db.raw('clock_timestamp()') }
    const email = freshEmail()
    await chattedUnder(email, shopBlocked)
    const { codeId, event } = await asked(email)
    const code = await codeInJob(codeId)
    const outcomes: string[] = []
    const lines = await captureLogs(async () => {
      const outcome = await dispatchNotification(event)
      outcomes.push(outcome.kind === 'dropped' ? outcome.reason : outcome.kind)
    })
    assert.deepEqual(outcomes, ['no_guest_chat'])
    assert.lengthOf(await deliveriesOf(codeId), 0)
    const sendJobs = await queued<SendPayload>('notifications.send_email')
    assert.lengthOf(
      sendJobs.filter((job) => job.data.chat_email_code_id === codeId),
      0
    )
    assert.lengthOf(emails.fake.sent, 0)
    const warnings = lines.filter((line) => line.fields.event === 'notifications.email_not_sent')
    assert.lengthOf(warnings, 1)
    assert.include(warnings[0].fields, { chat_email_code_id: codeId, reason: 'no_guest_chat' })
    const output = writtenAs(lines)
    for (const secret of [code, email]) assert.notInclude(output, secret)

    // The controls: a block that follows, and an open chat under the same address.
    const followed = freshEmail()
    await chattedUnder(followed, { ...shopBlocked, shop_block_follows_customer: true })
    const toFollowed = await asked(followed)
    await dispatched(toFollowed.event)
    await chattedUnder(email)
    const second = await asked(email)
    await dispatched(second.event)
  })

  test('T-SEC-047 a code used, replaced, expired, out of tries or gone with its browser’s row since gets no row and no email', async ({
    assert,
  }) => {
    const cases: {
      label: string
      reason: string
      change: (made: Awaited<ReturnType<typeof asked>>) => Promise<unknown>
    }[] = [
      {
        label: 'used',
        reason: 'token_not_usable',
        change: async (made) =>
          verifyChatCode({
            visitorId: made.visitorId,
            email: made.email,
            code: await codeInJob(made.codeId),
          }),
      },
      {
        label: 'replaced',
        reason: 'token_not_usable',
        change: (made) => asked(made.email, made.visitorId),
      },
      {
        label: 'expired',
        reason: 'token_not_usable',
        change: (made) =>
          db
            .from('chat_email_codes')
            .where('id', made.codeId)
            .update({ expires_at: db.raw(`now() - interval '1 second'`) }),
      },
      {
        label: 'out of tries',
        reason: 'token_not_usable',
        change: (made) =>
          db.from('chat_email_codes').where('id', made.codeId).update({ attempts: 5 }),
      },
      {
        label: 'gone with its browser',
        reason: 'token_missing',
        change: (made) => db.from('chat_visitors').where('id', made.visitorId).delete(),
      },
    ]
    for (const { label, reason, change } of cases) {
      const email = freshEmail()
      await chattedUnder(email)
      const made = await asked(email)
      await change(made)

      const outcome = await dispatchNotification(made.event)
      assert.equal(outcome.kind, 'dropped', label)
      assert.equal(outcome.kind === 'dropped' ? outcome.reason : null, reason, label)
      assert.lengthOf(await deliveriesOf(made.codeId), 0, label)
      assert.lengthOf(emails.fake.sent, 0, label)
    }
  })

  test('T-SEC-047 an event replayed after its code was used is a quiet duplicate', async ({
    assert,
  }) => {
    const email = freshEmail()
    await chattedUnder(email)
    const { codeId, event, visitorId } = await asked(email)
    const { job } = await dispatched(event)
    await sendEmail(job)
    // The guest enters the code: the code is used up.
    const entered = await verifyChatCode({ visitorId, email, code: await codeInJob(codeId) })
    assert.isUndefined(entered)

    const outcomes: string[] = []
    const lines = await captureLogs(async () => {
      const outcome = await dispatchNotification(event)
      outcomes.push(outcome.kind)
    })
    assert.deepEqual(outcomes, ['duplicate'])
    assert.isUndefined(lines.find((line) => line.fields.event === 'notifications.email_not_sent'))
    assert.lengthOf(await deliveriesOf(codeId), 1)
    assert.lengthOf(emails.fake.sent, 1)
  })

  test('T-SEC-047 an event replayed after its code is gone with its browser’s row is a quiet duplicate', async ({
    assert,
  }) => {
    const email = freshEmail()
    await chattedUnder(email)
    const { codeId, event, visitorId } = await asked(email)
    const { job } = await dispatched(event)
    await sendEmail(job)
    // A sign-in deletes the browser's row, and the code with it.
    await db.from('chat_visitors').where('id', visitorId).delete()
    assert.isNull(await db.from('chat_email_codes').where('id', codeId).first())

    const outcomes: string[] = []
    const lines = await captureLogs(async () => {
      const outcome = await dispatchNotification(event)
      outcomes.push(outcome.kind)
    })
    assert.deepEqual(outcomes, ['duplicate'])
    assert.isUndefined(lines.find((line) => line.fields.event === 'notifications.email_not_sent'))
    assert.lengthOf(await deliveriesOf(codeId), 1)
    assert.lengthOf(emails.fake.sent, 1)
  })

  test('T-SEC-047 a row whose code stopped working after dispatch fails with token_not_usable and sends nothing, and an address that changed fails with address_changed', async ({
    assert,
  }) => {
    const stops: {
      label: string
      change: (codeId: string, visitorId: string) => Promise<unknown>
    }[] = [
      {
        label: 'expired',
        change: (codeId) =>
          db
            .from('chat_email_codes')
            .where('id', codeId)
            .update({ expires_at: db.raw(`now() - interval '1 second'`) }),
      },
      {
        label: 'replaced',
        change: (codeId) =>
          db
            .from('chat_email_codes')
            .where('id', codeId)
            .update({ consumed_at: db.raw('now()') }),
      },
      {
        label: 'out of tries',
        change: (codeId) => db.from('chat_email_codes').where('id', codeId).update({ attempts: 5 }),
      },
    ]
    for (const { label, change } of stops) {
      const email = freshEmail()
      await chattedUnder(email)
      const { codeId, event, visitorId } = await asked(email)
      const { deliveryId, job } = await dispatched(event)
      await change(codeId, visitorId)

      const outcome = await sendEmail(job)
      assert.deepEqual(outcome, { kind: 'failed', reason: 'token_not_usable' }, label)
      assert.lengthOf(emails.fake.sent, 0, label)
      const row = await delivery(deliveryId)
      assert.include(row, { status: 'failed', attempts: 1 }, label)
      assert.equal(row.last_error, 'token_not_usable', label)
      // Nothing sends a failed row again.
      const again = await sendEmail(job)
      assert.equal(again.kind, 'not_queued', label)
    }

    // The hash dispatch made is not that of the address on the code.
    const email = freshEmail()
    await chattedUnder(email)
    const { event } = await asked(email)
    const { deliveryId, job } = await dispatched(event)
    await db
      .from('notification_deliveries')
      .where('id', deliveryId)
      .update({
        to_address_hash: keyedHash(hmacKeys.notifyAddress.release(), 'another@example.com'),
      })
    assert.deepEqual(await sendEmail(job), { kind: 'failed', reason: 'address_changed' })
    assert.lengthOf(emails.fake.sent, 0)
  })

  test('T-SEC-047 a token_enc that does not decrypt for its purpose fails with token_undecryptable and sends nothing', async ({
    assert,
  }) => {
    const email = freshEmail()
    await chattedUnder(email)
    const { event } = await asked(email)
    const { deliveryId, job } = await dispatched(event)

    // The code encrypted for another purpose, as a changed key or a replayed ciphertext would leave it.
    const foreign = encryption.encrypt('123456', {
      expiresIn: '10 minutes',
      purpose: 'email_token:password_reset',
    })
    const outcome = await sendEmail({ ...job, token_enc: foreign })
    assert.deepEqual(outcome, { kind: 'failed', reason: 'token_undecryptable' })
    assert.lengthOf(emails.fake.sent, 0)
    const failed = await delivery(deliveryId)
    assert.equal(failed.status, 'failed')
  })

  test('T-SEC-047 a retryable failure keeps the row queued and a retry within the code’s life sends it; a retry after it found the code expired fails and keeps the transport error', async ({
    assert,
  }) => {
    const email = freshEmail()
    await chattedUnder(email)
    const { codeId, event } = await asked(email)
    const { deliveryId, job } = await dispatched(event)

    emails.fake.failNext('retryable')
    await assert.rejects(() => sendEmail(job), EmailNotSent)
    const kept = await delivery(deliveryId)
    assert.include(kept, { status: 'queued', attempts: 1, last_error: 'timeout' })
    assert.lengthOf(emails.fake.sent, 0)

    // The first retry, within the ten minutes, sends the code that was asked for.
    const retried = await sendEmail(job)
    assert.equal(retried.kind, 'sent')
    assert.include(emails.fake.sent[0].text, await codeInJob(codeId))

    // Another guest whose retry comes too late: the code has expired meanwhile.
    const lateEmail = freshEmail()
    await chattedUnder(lateEmail)
    const late = await asked(lateEmail)
    const lateRow = await dispatched(late.event)
    emails.fake.failNext('retryable')
    await assert.rejects(() => sendEmail(lateRow.job), EmailNotSent)
    await db
      .from('chat_email_codes')
      .where('id', late.codeId)
      .update({ expires_at: db.raw(`now() - interval '1 second'`) })
    const outcome = await sendEmail(lateRow.job)
    assert.deepEqual(outcome, { kind: 'failed', reason: 'token_not_usable' })
    const lateDelivery = await delivery(lateRow.deliveryId)
    assert.equal(lateDelivery.last_error, 'timeout; token_not_usable')
    assert.lengthOf(emails.fake.sent, 1)
  })

  test('T-SEC-047 neither the code nor the address is in a log line of either job, the send included', async ({
    assert,
  }) => {
    const email = freshEmail()
    await chattedUnder(email)
    const { codeId, event } = await asked(email)
    const code = await codeInJob(codeId)

    const lines = await captureLogs(async () => {
      const { job } = await dispatched(event)
      emails.fake.failNext('retryable')
      await sendEmail(job).catch(() => undefined)
      await sendEmail(job)
    })
    assert.lengthOf(emails.fake.sent, 1)
    const output = writtenAs(lines)
    for (const secret of [code, email, event.token_enc]) assert.notInclude(output, secret)
  })
})
