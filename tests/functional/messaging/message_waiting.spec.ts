import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import { hmacKeys } from '#config/crypto'
import { UserFactory } from '#database/factories/user_factory'
import { DomainError } from '#exceptions/domain_error'
import { markConversationRead } from '#modules/messaging/actions/mark_read'
import { sendMessage } from '#modules/messaging/actions/send_message'
import { startConversation } from '#modules/messaging/actions/start_conversation'
import { verifyChatCode } from '#modules/messaging/actions/verify_chat_code'
import { chatCodeHash } from '#modules/messaging/domain/chat_code'
import {
  SHOP_EMAIL_CHATS_MAX,
  UNPROVED_EMAILS_MAX,
  WAITING_DELAY_SECONDS,
  WAITING_GAP_SECONDS,
} from '#modules/messaging/domain/waiting_email'
import { appendMessage } from '#modules/messaging/internal/messages'
import { checkMessageWaiting, type WaitingOutcome } from '#modules/messaging/jobs/message_waiting'
import { setJobBoss } from '#modules/platform/jobs'
import { withTx } from '#modules/platform/tx'
import {
  accountWrites,
  ageChat,
  checksOf,
  forgetChecks,
  guestWrites,
  replyEventsOf,
  shopEventsOf,
  shopWrites,
  takeCheck,
  waitingChecks,
  type Side,
} from '#tests/support/chat_emails'
import { callWith, chatGuest, forgetChatGuests } from '#tests/support/chat_guests'
import { call, customer, forgetMade, setSetting } from '#tests/support/checkout'
import { useJobBoss } from '#tests/support/jobs'
import { activeShop, listed, type Shop } from '#tests/support/listings'
import { chatSwitchedOn } from '#tests/support/live'
import { captureLogs, writtenAs } from '#tests/support/logs'
import {
  emailCodeValues,
  insertConversation,
  insertGuestConversation,
  insertUser,
  insertVisitor,
  type Row,
} from '#tests/support/schema_rows'
import { setShopStatus } from '#tests/support/shops'

/*
 * T-NOT-006, the check that finds what is still unread (`messaging.message_waiting`, docs/06 §13.8
 * "Reply emails"; 07 §4.6 "What proves a guest's address"; 04a §14.4 "Locks", §14.9; 03 §9; chat
 * part C4). The check is the job's handler, called directly with the payload that `appendMessage`
 * sent, after `takeCheck` has made the waiting job `active` as a worker does: the stately queue
 * (03 §9 "Queue policies") refuses a successor while one still waits. Messages are written by the
 * real actions, so that the check is sent as it is in production, and made old with `ageChat`,
 * since the wait is 10 minutes. What the check sends is read from the queue: its event for
 * `notifications.dispatch`. The races are tests/concurrency/messaging/message_waiting.spec.ts.
 *
 * - the send: a message of either side queues one check for the other, delayed by the wait, with
 *   IDs only; a second message, a repeat of a `client_message_id` and an item card queue none; a
 *   rolled-back start leaves none; while a check runs, the next message queues a new one.
 * - the check: read since, nothing; unread for the wait, one event and `emailed_at`; a younger
 *   message, postponed; a message just after an email, postponed to the end of the hour and then
 *   sent; none since the email, nothing; the shop's three chats, one event.
 * - the refusals: emails stopped, chat off, a shop that is not `active`, an account that may not
 *   sign in, a conversation that is gone; none of them claims anything.
 * - T-NOT-009 (chat part C6): a chat that either side has blocked is `blocked`, for both sides' emails
 *   and before anything else is asked; it claims nothing, makes no row of the shop and sends no
 *   check again; lifted, the next check sends the email.
 * - the limit and what proves an address, over the actions and over HTTP.
 * - no job, log line or source of the check holds an address, a name or a text.
 */

const START = '/api/v1/conversations'
const NAME = 'Sita Shrestha'
const CUSTOMER_TEXT = 'Is it still in stock?'
const SHOP_TEXT = 'Yes, M is in stock.'

const freshEmail = () => `sita-${randomUUID()}@example.com`

type Scene = {
  shop: Shop
  authorId: string
  chatId: string
  // A guest's browser, or null for an account's chat.
  visitorId: string | null
  userId: string | null
  email: string
}

// A guest's conversation with nobody having written yet, started by a browser of its own.
async function bareGuest(values: Row = {}, shop?: Shop): Promise<Scene> {
  const owner = shop ?? (await activeShop())
  const visitorId = (values.started_visitor_id as string | undefined) ?? (await insertVisitor())
  const email = (values.guest_email as string | undefined) ?? freshEmail()
  const chat = await insertGuestConversation(owner.id, {
    started_visitor_id: visitorId,
    guest_name: NAME,
    ...values,
    guest_email: email,
  })
  return {
    shop: owner,
    authorId: await insertUser(),
    chatId: chat.id,
    visitorId,
    userId: null,
    email,
  }
}

// A guest's chat in which the customer asked and the shop answered, the answer 11 minutes old and unread.
async function answeredGuest(values: Row = {}, shop?: Shop): Promise<Scene> {
  const scene = await bareGuest(values, shop)
  await guestWrites(scene.visitorId as string, scene.chatId)
  await shopWrites(scene.shop.id, scene.authorId, scene.chatId)
  await ageChat(scene.chatId, 11)
  return scene
}

// The same for an account's chat; `user` is the account, a new verified one unless a test makes it.
async function answeredAccount(user?: { id: string; email: string }, shop?: Shop): Promise<Scene> {
  const owner = shop ?? (await activeShop())
  const account = user ?? (await UserFactory.create())
  const chat = await insertConversation(owner.id, { customer_user_id: account.id })
  await accountWrites(account.id, chat.id)
  const authorId = await insertUser()
  await shopWrites(owner.id, authorId, chat.id)
  await ageChat(chat.id, 11)
  return {
    shop: owner,
    authorId,
    chatId: chat.id,
    visitorId: null,
    userId: account.id,
    email: account.email,
  }
}

// The customer asked and has not been read: a chat of the shop's side to tell, 11 minutes old.
async function askedGuest(shop: Shop): Promise<Scene> {
  const scene = await bareGuest({}, shop)
  await guestWrites(scene.visitorId as string, scene.chatId)
  await ageChat(scene.chatId, 11)
  return scene
}

// The check as a worker runs it.
async function runCheck(
  chatId: string,
  side: Side = 'customer',
  requestId: string | null = null
): Promise<WaitingOutcome> {
  await takeCheck(chatId, side)
  return checkMessageWaiting(chatId, side, requestId)
}

/*
 * The next email of a customer's chat: the gap since the last one is over, the shop answers once
 * more, and the answer is old enough.
 */
async function nextEmail(scene: Scene) {
  await ageChat(scene.chatId, 61)
  await shopWrites(scene.shop.id, scene.authorId, scene.chatId)
  await ageChat(scene.chatId, 11)
  return runCheck(scene.chatId)
}

const rowOf = (chatId: string) => db.from('conversations').where('id', chatId).firstOrFail()

const unprovedOf = (chatId: string) =>
  rowOf(chatId).then((row) => row.customer_unproved_emails as number)
const emailedAtOf = (chatId: string) =>
  rowOf(chatId).then((row) => row.customer_emailed_at as Date | null)
const provedAtOf = (chatId: string) =>
  rowOf(chatId).then((row) => row.guest_email_proved_at as Date | null)

// The `last` of each event of a conversation, oldest first; of its first and of its newest.
const lastsOf = (chatId: string) =>
  replyEventsOf(chatId).then((events) => events.map((event) => event.last))
const firstLast = (chatId: string) => replyEventsOf(chatId).then((events) => events[0].last)
const newestLast = (chatId: string) => replyEventsOf(chatId).then((events) => events.at(-1)?.last)

const shopRowOf = (shopId: string) => db.from('shop_chat_emails').where('shop_id', shopId).first()

// A check that claimed nothing: no time, no count and no event, for either side.
async function claimedNothing(assert: Assert, scene: Scene) {
  assert.isNull(await emailedAtOf(scene.chatId))
  assert.equal(await unprovedOf(scene.chatId), 0)
  assert.lengthOf(await replyEventsOf(scene.chatId), 0)
  assert.lengthOf(await shopEventsOf(scene.shop.id), 0)
}

// A browser that has verified `email` with a code, as its row says.
const verifiedBrowser = (email: string) =>
  insertVisitor({ verified_email: email, verified_at: db.raw('now()') })

// Whether the text is the stored `emailed_at` to the microsecond: compared as a time, never as a `Date`.
async function isStored(chatId: string, claimedAt: string) {
  const result = await db.rawQuery(
    'SELECT customer_emailed_at = ?::timestamptz AS same FROM conversations WHERE id = ?',
    [claimedAt, chatId]
  )
  return result.rows[0].same as boolean
}

const CLAIMED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/

test.group('T-NOT-006 the numbers of the check are in one file [Assumption A-73]', () => {
  test('T-NOT-006 the wait is 10 minutes, the gap an hour, 3 emails for an unproved address and 5 chats in the shop’s', ({
    assert,
  }) => {
    assert.equal(WAITING_DELAY_SECONDS, 600)
    assert.equal(WAITING_GAP_SECONDS, 3600)
    assert.equal(UNPROVED_EMAILS_MAX, 3)
    assert.equal(SHOP_EMAIL_CHATS_MAX, 5)
  })
})

test.group('T-NOT-006 the send of the check', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })

  test('T-NOT-006 a message of either side queues one check for the other side, 10 minutes later, with IDs only', async ({
    assert,
  }) => {
    const scene = await bareGuest()
    const visitorId = scene.visitorId as string
    assert.lengthOf(await checksOf(scene.chatId), 0)

    await guestWrites(visitorId, scene.chatId, 'request-customer')
    const [toShop, ...rest] = await checksOf(scene.chatId)
    assert.lengthOf(rest, 0)
    assert.equal(toShop.side, 'shop')
    assert.equal(toShop.state, 'created')
    assert.equal(toShop.key, `${scene.chatId}:shop`)
    assert.equal(toShop.delay, WAITING_DELAY_SECONDS)
    assert.deepEqual(toShop.data, {
      conversation_id: scene.chatId,
      side: 'shop',
      request_id: 'request-customer',
      causation_id: null,
    })

    await shopWrites(scene.shop.id, scene.authorId, scene.chatId, 'request-shop')
    const checks = await checksOf(scene.chatId)
    const toCustomer = checks.filter((check) => check.side === 'customer')
    assert.lengthOf(toCustomer, 1)
    assert.equal(toCustomer[0].key, `${scene.chatId}:customer`)
    assert.equal(toCustomer[0].delay, WAITING_DELAY_SECONDS)
    assert.deepEqual(toCustomer[0].data, {
      conversation_id: scene.chatId,
      side: 'customer',
      request_id: 'request-shop',
      causation_id: null,
    })
    // The shop's side still has its own, which the shop's answer did not touch.
    assert.lengthOf(await waitingChecks(scene.chatId, 'shop'), 1)
  })

  test('T-NOT-006 a second message while a check waits queues none: the waiting one covers it', async ({
    assert,
  }) => {
    const scene = await bareGuest()
    const visitorId = scene.visitorId as string
    await guestWrites(visitorId, scene.chatId)
    await guestWrites(visitorId, scene.chatId)
    await guestWrites(visitorId, scene.chatId)
    assert.lengthOf(await checksOf(scene.chatId), 1)
  })

  test('T-NOT-006 a repeat of a client_message_id queues none, though no check waits for it', async ({
    assert,
  }) => {
    const scene = await bareGuest()
    const visitorId = scene.visitorId as string
    const clientMessageId = randomUUID()
    const write = () =>
      withTx((trx) =>
        appendMessage(
          trx,
          { id: scene.chatId, shopId: scene.shop.id },
          { side: 'customer', authorUserId: null, clientMessageId, body: CUSTOMER_TEXT }
        )
      )
    const first = await write()
    assert.isTrue(first.created)
    assert.lengthOf(await checksOf(scene.chatId), 1)

    // The key is free again, so a send by the repeat would be accepted: it must not be made.
    await forgetChecks([scene.chatId])
    const repeat = await write()
    assert.isFalse(repeat.created)
    assert.equal(repeat.messageId, first.messageId)
    assert.lengthOf(await checksOf(scene.chatId), 0)

    // The action finds the repeat before it writes anything, and sends none either.
    const again = await sendMessage({
      customer: { kind: 'guest', visitorId, verifiedEmail: null, openedIds: [] },
      conversationId: scene.chatId,
      clientMessageId,
      body: CUSTOMER_TEXT,
    })
    assert.isFalse(again.created)
    assert.lengthOf(await checksOf(scene.chatId), 0)
  })

  test('T-NOT-006 a start with an item card queues one check, that of its message, and the card none', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const product = await listed(shop, { title: 'Linen kurta' })
    const user = await UserFactory.create()
    const started = await startConversation({
      customer: { kind: 'user', userId: user.id },
      guest: null,
      guestOrderNumbers: [],
      origin: null,
      shopSlug: shop.slug,
      entryPoint: 'product',
      item: { type: 'product', productPublicId: product.publicId },
      clientMessageId: randomUUID(),
      body: CUSTOMER_TEXT,
      requestId: 'request-start',
    })
    assert.isTrue(started.created)
    const kinds = await db
      .from('conversation_messages')
      .where('conversation_id', started.conversationId)
      .orderBy([
        { column: 'created_at', order: 'asc' },
        { column: 'id', order: 'asc' },
      ])
      .select('kind')
    assert.deepEqual(
      kinds.map((row) => row.kind),
      ['item', 'message']
    )
    // The card comes first: a send from it would carry no request, and win the key.
    const checks = await checksOf(started.conversationId)
    assert.lengthOf(checks, 1)
    assert.equal(checks[0].side, 'shop')
    assert.equal(checks[0].data.request_id, 'request-start')
  })

  test('T-NOT-006 a write that rolls back leaves no check, since it is sent in the message’s own transaction', async ({
    assert,
  }) => {
    const scene = await bareGuest()
    const error = await withTx(async (trx) => {
      await appendMessage(
        trx,
        { id: scene.chatId, shopId: scene.shop.id },
        {
          side: 'customer',
          authorUserId: null,
          clientMessageId: randomUUID(),
          body: CUSTOMER_TEXT,
        }
      )
      throw new Error('the transaction rolls back')
    }).then(
      () => null,
      (reason: unknown) => reason
    )
    assert.instanceOf(error, Error)
    assert.lengthOf(await checksOf(scene.chatId), 0)
    const messages = await db.from('conversation_messages').where('conversation_id', scene.chatId)
    assert.lengthOf(messages, 0)
  })

  test('T-NOT-006 a start whose check cannot be sent writes nothing, for a new chat and for a reused one: the message and its check are one transaction', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const user = await UserFactory.create()
    const start = () =>
      startConversation({
        customer: { kind: 'user', userId: user.id },
        guest: null,
        guestOrderNumbers: [],
        origin: null,
        shopSlug: shop.slug,
        entryPoint: 'cart',
        item: null,
        clientMessageId: randomUUID(),
        body: CUSTOMER_TEXT,
      })
    // With no queue to send to, the send inside the start fails, after the message was inserted.
    const failing = async () => {
      setJobBoss(null)
      try {
        return await start().then(
          () => null,
          (reason: unknown) => reason
        )
      } finally {
        await useJobBoss()
      }
    }

    const refusedNew = await failing()
    assert.instanceOf(refusedNew, Error)
    assert.match((refusedNew as Error).message, /No pg-boss instance/)
    const none = await db.from('conversations').where('customer_user_id', user.id)
    assert.lengthOf(none, 0, 'no conversation, so no message and no check')

    // A start that reuses the chat: its message is not written either, and no check is left.
    const first = await start()
    assert.isTrue(first.created)
    await forgetChecks([first.conversationId])
    const refusedReuse = await failing()
    assert.instanceOf(refusedReuse, Error)
    const messages = await db
      .from('conversation_messages')
      .where('conversation_id', first.conversationId)
    assert.lengthOf(messages, 1, 'only the first start’s message')
    assert.lengthOf(await checksOf(first.conversationId), 0)
  })

  test('T-NOT-006 while a check runs, the next message queues a new one: the queue allows one job of a key in each state', async ({
    assert,
  }) => {
    const scene = await bareGuest()
    const visitorId = scene.visitorId as string
    await guestWrites(visitorId, scene.chatId)
    await takeCheck(scene.chatId, 'shop')
    const running = await checksOf(scene.chatId)
    assert.deepEqual(
      running.map((check) => check.state),
      ['active']
    )

    await guestWrites(visitorId, scene.chatId)
    const both = await checksOf(scene.chatId)
    assert.deepEqual(both.map((check) => check.state).sort(), ['active', 'created'])
  })
})

test.group('T-NOT-006 the check of a customer’s chat', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })

  test('T-NOT-006 a message read since gives nothing, and moves nothing', async ({ assert }) => {
    const scene = await answeredGuest()
    await db.rawQuery(
      'UPDATE conversations SET customer_read_at = last_shop_message_at WHERE id = ?',
      [scene.chatId]
    )

    assert.equal(await runCheck(scene.chatId), 'nothing_waiting')
    assert.lengthOf(await replyEventsOf(scene.chatId), 0)
    assert.isNull(await emailedAtOf(scene.chatId))
    assert.equal(await unprovedOf(scene.chatId), 0)
  })

  test('T-NOT-006 an answer unread for the wait gives one event, moves emailed_at and counts the email; the next run finds it claimed', async ({
    assert,
  }) => {
    const scene = await answeredGuest()

    assert.equal(await runCheck(scene.chatId, 'customer', 'request-check'), 'emailed')
    const [event, ...rest] = await replyEventsOf(scene.chatId)
    assert.lengthOf(rest, 0)
    assert.deepEqual(Object.keys(event).sort(), [
      'causation_id',
      'claimed_at',
      'conversation_id',
      'event',
      'event_id',
      'last',
      'request_id',
    ])
    assert.equal(event.request_id, 'request-check')
    assert.isNull(event.causation_id)
    assert.match(event.event_id, /^[0-9a-f-]{36}$/)
    assert.match(event.claimed_at, CLAIMED_AT)
    assert.isFalse(event.last)
    assert.isTrue(await isStored(scene.chatId, event.claimed_at))
    assert.equal(await unprovedOf(scene.chatId), 1)

    // The claim, not the mail server's answer, moved the time: a second run has nothing to claim.
    assert.equal(await checkMessageWaiting(scene.chatId, 'customer', null), 'nothing_waiting')
    assert.lengthOf(await replyEventsOf(scene.chatId), 1)
    assert.equal(await unprovedOf(scene.chatId), 1)
  })

  test('T-NOT-006 a first answer read and a second one 2 minutes old: the check is sent again for the moment the second is 10 minutes old', async ({
    assert,
  }) => {
    const scene = await answeredGuest()
    await db.rawQuery(
      'UPDATE conversations SET customer_read_at = last_shop_message_at WHERE id = ?',
      [scene.chatId]
    )
    await shopWrites(scene.shop.id, scene.authorId, scene.chatId)
    await ageChat(scene.chatId, 2)

    assert.equal(await runCheck(scene.chatId, 'customer', 'request-check'), 'postponed')
    const next = await waitingChecks(scene.chatId, 'customer')
    assert.lengthOf(next, 1)
    assert.closeTo(next[0].delay, 480, 30)
    assert.equal(next[0].key, `${scene.chatId}:customer`)
    assert.deepEqual(next[0].data, {
      conversation_id: scene.chatId,
      side: 'customer',
      request_id: 'request-check',
      causation_id: null,
    })
    assert.lengthOf(await replyEventsOf(scene.chatId), 0)
    assert.isNull(await emailedAtOf(scene.chatId))
    assert.equal(await unprovedOf(scene.chatId), 0)
  })

  test('T-NOT-006 an answer just after an email is not lost: the check waits for the end of the hour, and then the email goes', async ({
    assert,
  }) => {
    const scene = await answeredGuest()
    assert.equal(await runCheck(scene.chatId), 'emailed')

    // The shop answers again right after the email; both are then 20 minutes old.
    await shopWrites(scene.shop.id, scene.authorId, scene.chatId)
    await ageChat(scene.chatId, 20)
    assert.equal(await runCheck(scene.chatId), 'postponed')
    const next = await waitingChecks(scene.chatId, 'customer')
    assert.lengthOf(next, 1)
    assert.closeTo(next[0].delay, 40 * 60, 30)
    assert.lengthOf(await replyEventsOf(scene.chatId), 1)

    // The hour is over: the same answer, which the first email did not announce, goes now.
    await ageChat(scene.chatId, 41)
    assert.equal(await runCheck(scene.chatId), 'emailed')
    assert.lengthOf(await replyEventsOf(scene.chatId), 2)
    assert.equal(await unprovedOf(scene.chatId), 2)
  })

  test('T-NOT-006 a postponement that the queue refuses, since a younger check waits already, changes nothing: that check stays the only one waiting', async ({
    assert,
  }) => {
    const scene = await bareGuest()
    await guestWrites(scene.visitorId as string, scene.chatId)
    await shopWrites(scene.shop.id, scene.authorId, scene.chatId, 'request-first')
    // The check of that answer runs, and another answer comes meanwhile: its check waits.
    await takeCheck(scene.chatId, 'customer')
    await shopWrites(scene.shop.id, scene.authorId, scene.chatId, 'request-newer')

    // Neither answer is 10 minutes old, so the running check sends itself again, and is refused.
    assert.equal(
      await checkMessageWaiting(scene.chatId, 'customer', 'request-running'),
      'postponed'
    )
    const waiting = await waitingChecks(scene.chatId, 'customer')
    assert.lengthOf(waiting, 1)
    assert.equal(waiting[0].data.request_id, 'request-newer')
    assert.lengthOf(await replyEventsOf(scene.chatId), 0)
    assert.isNull(await emailedAtOf(scene.chatId))
  })

  test('T-NOT-006 an answer older than the last email was announced by it: nothing more goes, also for a guest whose browser row is gone', async ({
    assert,
  }) => {
    const scene = await answeredGuest()
    assert.equal(await runCheck(scene.chatId), 'emailed')

    // A sign-in deleted the browser's row, so nothing can ever mark this chat as read.
    await db
      .from('chat_visitors')
      .where('id', scene.visitorId as string)
      .delete()
    await ageChat(scene.chatId, 61)
    assert.equal(await runCheck(scene.chatId), 'nothing_waiting')
    assert.equal(await checkMessageWaiting(scene.chatId, 'customer', null), 'nothing_waiting')
    assert.lengthOf(await replyEventsOf(scene.chatId), 1)
    assert.equal(await unprovedOf(scene.chatId), 1)
  })

  test('T-NOT-006 a chat that is gone is missing, and claims nothing', async ({ assert }) => {
    const shop = await activeShop()
    const unknown = randomUUID()
    assert.equal(await checkMessageWaiting(unknown, 'customer', null), 'missing')
    assert.equal(await checkMessageWaiting(unknown, 'shop', null), 'missing')
    assert.isNull(await shopRowOf(shop.id).then((row) => row ?? null))
  })

  test('T-NOT-006 one info line for each check holds the conversation, the side, the outcome and the request, and nothing else', async ({
    assert,
  }) => {
    const scene = await answeredGuest()
    await takeCheck(scene.chatId, 'customer')
    const lines = await captureLogs(async () => {
      await checkMessageWaiting(scene.chatId, 'customer', 'request-log')
    })
    const mine = lines.filter((line) => line.message === 'messaging.message_waiting')
    assert.lengthOf(mine, 1)
    assert.equal(mine[0].level, 'info')
    assert.deepEqual(mine[0].fields, {
      conversation_id: scene.chatId,
      side: 'customer',
      outcome: 'emailed',
      request_id: 'request-log',
    })
  })
})

test.group('T-NOT-006 the check of a shop’s chats', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })

  test('T-NOT-006 three chats with unread messages give one event, and the checks of the other two find nothing', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const first = await askedGuest(shop)
    const second = await askedGuest(shop)
    const third = await askedGuest(shop)

    assert.equal(await runCheck(first.chatId, 'shop', 'request-shop'), 'emailed')
    assert.equal(await runCheck(second.chatId, 'shop'), 'nothing_waiting')
    assert.equal(await runCheck(third.chatId, 'shop'), 'nothing_waiting')

    const [event, ...rest] = await shopEventsOf(shop.id)
    assert.lengthOf(rest, 0)
    assert.deepEqual(Object.keys(event).sort(), [
      'causation_id',
      'claimed_at',
      'event',
      'event_id',
      'request_id',
      'shop_id',
    ])
    assert.equal(event.request_id, 'request-shop')
    assert.match(event.claimed_at, CLAIMED_AT)
    const stored = await db.rawQuery(
      'SELECT emailed_at = ?::timestamptz AS same FROM shop_chat_emails WHERE shop_id = ?',
      [event.claimed_at, shop.id]
    )
    assert.isTrue(stored.rows[0].same)
    // The shop's side has its own claim; the customers' sides of these chats are untouched.
    for (const scene of [first, second, third]) {
      assert.isNull(await emailedAtOf(scene.chatId))
      assert.equal(await unprovedOf(scene.chatId), 0)
    }
  })

  test('T-NOT-006 a new message within the hour is postponed to its end, and then announced', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const first = await askedGuest(shop)
    const second = await askedGuest(shop)
    assert.equal(await runCheck(first.chatId, 'shop'), 'emailed')

    // A customer writes in the second chat after the email; both are then 20 minutes old.
    await guestWrites(second.visitorId as string, second.chatId)
    await ageChat(second.chatId, 20)
    assert.equal(await runCheck(second.chatId, 'shop'), 'postponed')
    const next = await waitingChecks(second.chatId, 'shop')
    assert.lengthOf(next, 1)
    assert.closeTo(next[0].delay, 40 * 60, 30)
    assert.lengthOf(await shopEventsOf(shop.id), 1)

    await ageChat(second.chatId, 41)
    assert.equal(await runCheck(second.chatId, 'shop'), 'emailed')
    assert.lengthOf(await shopEventsOf(shop.id), 2)
  })

  test('T-NOT-006 a customer’s message that the shop has answered since is read: nothing waits for the shop, and its row is made all the same', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const scene = await askedGuest(shop)
    // The shop's own answer moves its read time past the customer's message.
    await shopWrites(shop.id, scene.authorId, scene.chatId)
    await ageChat(scene.chatId, 11)
    assert.equal(await runCheck(scene.chatId, 'shop'), 'nothing_waiting')
    assert.lengthOf(await shopEventsOf(shop.id), 0)
    // The row of the shop is made by the check, under the conversation's lock, and nothing is claimed.
    const row = await shopRowOf(shop.id)
    assert.isNotNull(row)
    assert.isNull(row?.emailed_at)
  })
})

test.group('T-NOT-006 what stops the check, which then claims nothing', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })

  test('T-NOT-006 emails stopped for a chat give nothing, and a stop of the shop is the shop’s own', async ({
    assert,
  }) => {
    const scene = await answeredGuest()
    await db.rawQuery('UPDATE conversations SET customer_emails_stopped_at = now() WHERE id = ?', [
      scene.chatId,
    ])
    assert.equal(await runCheck(scene.chatId, 'customer'), 'stopped')
    await claimedNothing(assert, scene)
    // The chat's stop is no stop of the shop's emails about it.
    await guestWrites(scene.visitorId as string, scene.chatId)
    await ageChat(scene.chatId, 11)
    assert.equal(await runCheck(scene.chatId, 'shop'), 'emailed')

    const other = await askedGuest(await activeShop())
    await db.table('shop_chat_emails').insert({
      shop_id: other.shop.id,
      stopped_at: db.raw('now()'),
    })
    assert.equal(await runCheck(other.chatId, 'shop'), 'stopped')
    const row = await shopRowOf(other.shop.id)
    assert.isNull(row?.emailed_at)
    assert.lengthOf(await shopEventsOf(other.shop.id), 0)
  })

  test('T-NOT-006 with chat off the check gives nothing, for either side, and makes no row of the shop', async ({
    assert,
  }) => {
    const scene = await answeredGuest()
    await guestWrites(scene.visitorId as string, scene.chatId)
    await ageChat(scene.chatId, 11)
    await setSetting('chat_enabled', false)

    assert.equal(await runCheck(scene.chatId, 'customer'), 'chat_off')
    assert.equal(await runCheck(scene.chatId, 'shop'), 'chat_off')
    await claimedNothing(assert, scene)
    assert.isNull(await shopRowOf(scene.shop.id).then((row) => row ?? null))
  })

  test(
    'T-NOT-009 a chat that {by} has blocked gives no email in either direction: the outcome is blocked, nothing is claimed or sent again, and no row of the shop is made; lifted, the next check sends it'
  )
    .with([
      { by: 'the shop', column: 'shop_blocked_at' },
      { by: 'the customer', column: 'customer_blocked_at' },
    ])
    .run(async ({ assert }, { column }) => {
      const scene = await answeredGuest()
      await guestWrites(scene.visitorId as string, scene.chatId)
      await ageChat(scene.chatId, 11)
      const chat = () => db.from('conversations').where('id', scene.chatId)
      await chat().update({ [column]: db.raw('clock_timestamp()') })

      for (const side of ['customer', 'shop'] as const) {
        const lines = await captureLogs(async () => {
          assert.equal(await runCheck(scene.chatId, side), 'blocked', side)
        })
        const said = lines.filter((line) => line.fields.outcome === 'blocked')
        assert.lengthOf(said, 1)
        assert.include(said[0].fields, { conversation_id: scene.chatId, side })
        assert.lengthOf(await waitingChecks(scene.chatId, side), 0, 'the check sends no other')
      }
      await claimedNothing(assert, scene)
      assert.isNull(await shopRowOf(scene.shop.id).then((row) => row ?? null))
      // The block is said before a stop of the emails and before the switch.
      await chat().update({ customer_emails_stopped_at: db.raw('now()') })
      await setSetting('chat_enabled', false)
      assert.equal(await checkMessageWaiting(scene.chatId, 'customer', null), 'blocked')
      await setSetting('chat_enabled', true)

      // The control: the same chat without the block has an email due for the shop.
      await chat().update({ [column]: null })
      assert.equal(await checkMessageWaiting(scene.chatId, 'shop', null), 'emailed')
    })

  for (const status of ['suspended', 'closed'] as const) {
    test(`T-NOT-006 a ${status} shop gives no email in either direction`, async ({ assert }) => {
      const scene = await answeredGuest()
      await guestWrites(scene.visitorId as string, scene.chatId)
      await ageChat(scene.chatId, 11)
      await setShopStatus(scene.shop.id, status)

      assert.equal(await runCheck(scene.chatId, 'customer'), 'shop_not_active')
      assert.equal(await runCheck(scene.chatId, 'shop'), 'shop_not_active')
      await claimedNothing(assert, scene)
      assert.isNull(await shopRowOf(scene.shop.id).then((row) => row ?? null))
    })
  }

  test('T-NOT-006 an account that may not sign in is written to by nobody: no recipient, no claim', async ({
    assert,
  }) => {
    for (const status of ['suspended', 'deactivated', 'anonymized'] as const) {
      const user = await UserFactory.create()
      const scene = await answeredAccount(user)
      if (status === 'anonymized') {
        await db
          .from('users')
          .where('id', user.id)
          .update({
            status,
            anonymized_at: db.raw('now()'),
            email: `deleted-${user.id}@anonymized.invalid`,
            full_name: null,
            password_hash: null,
            phone_enc: null,
            phone_hash: null,
            phone_last4: null,
            age_confirmed_at: null,
          })
      } else {
        await db
          .from('users')
          .where('id', user.id)
          .update({
            status,
            deletion_requested_at: status === 'deactivated' ? db.raw('now()') : null,
          })
      }
      assert.equal(await runCheck(scene.chatId, 'customer'), 'no_recipient', status)
      await claimedNothing(assert, scene)
    }
  })

  test('T-NOT-006 an account that is still pending its email confirmation may be written to', async ({
    assert,
  }) => {
    const user = await UserFactory.apply('pending_verification').create()
    const scene = await answeredAccount(user)
    assert.equal(await runCheck(scene.chatId, 'customer'), 'emailed')
    assert.equal(await unprovedOf(scene.chatId), 1)
  })
})

test.group('T-NOT-006 an address that nobody has proved gets three emails', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })

  test('T-NOT-006 the third claim’s event has last true, the first two last false, and the fourth email is refused', async ({
    assert,
  }) => {
    const scene = await answeredGuest()
    assert.equal(await runCheck(scene.chatId), 'emailed')
    assert.equal(await nextEmail(scene), 'emailed')
    assert.equal(await nextEmail(scene), 'emailed')
    assert.deepEqual(await lastsOf(scene.chatId), [false, false, true])
    assert.equal(await unprovedOf(scene.chatId), 3)

    // The fourth is refused, and claims nothing: no event, the count stays and so does the time.
    assert.equal(await nextEmail(scene), 'address_limit')
    assert.lengthOf(await replyEventsOf(scene.chatId), 3)
    assert.equal(await unprovedOf(scene.chatId), 3)
    const emailedAt = (await emailedAtOf(scene.chatId)) as Date
    assert.isAbove(Date.now() - emailedAt.getTime(), WAITING_GAP_SECONDS * 1000)
  })

  test('T-NOT-006 the fourth email to the address is refused also when the three were for three chats', async ({
    assert,
  }) => {
    const email = freshEmail()
    const chats = [
      await answeredGuest({ guest_email: email }),
      await answeredGuest({ guest_email: email }),
      await answeredGuest({ guest_email: email }),
    ]
    const outcomes: WaitingOutcome[] = []
    for (const chat of chats) outcomes.push(await runCheck(chat.chatId))
    assert.deepEqual(outcomes, ['emailed', 'emailed', 'emailed'])
    assert.isTrue(await firstLast(chats[2].chatId))
    assert.isFalse(await firstLast(chats[0].chatId))

    // A fourth chat under the address, and a second email of the first, both find the limit.
    const fourth = await answeredGuest({ guest_email: email })
    assert.equal(await runCheck(fourth.chatId), 'address_limit')
    assert.equal(await nextEmail(chats[0]), 'address_limit')
    assert.equal(await unprovedOf(fourth.chatId), 0)
    assert.lengthOf(await replyEventsOf(fourth.chatId), 0)
  })

  test('T-NOT-006 an address that is proved has no limit and no count, and its event has last false', async ({
    assert,
  }) => {
    const scene = await answeredGuest({ guest_email_proved_at: db.raw('now()') })
    const outcomes: WaitingOutcome[] = [await runCheck(scene.chatId)]
    for (let again = 0; again < 3; again++) outcomes.push(await nextEmail(scene))
    assert.deepEqual(outcomes, ['emailed', 'emailed', 'emailed', 'emailed'])
    assert.deepEqual(await lastsOf(scene.chatId), [false, false, false, false])
    assert.equal(await unprovedOf(scene.chatId), 0)
  })

  test('T-NOT-006 an account whose email is verified is proved: no limit, no count', async ({
    assert,
  }) => {
    const scene = await answeredAccount()
    assert.equal(await runCheck(scene.chatId), 'emailed')
    for (let again = 0; again < 3; again++) assert.equal(await nextEmail(scene), 'emailed')
    assert.deepEqual(await lastsOf(scene.chatId), [false, false, false, false])
    assert.equal(await unprovedOf(scene.chatId), 0)
  })

  test('T-NOT-006 an account whose email is not verified has the limit, shared with the guest chats under its address', async ({
    assert,
  }) => {
    const user = await UserFactory.apply('pending_verification').create()
    const guestOne = await answeredGuest({ guest_email: user.email })
    const account = await answeredAccount(user)
    const guestTwo = await answeredGuest({ guest_email: user.email })

    // One limit of three for the address, whoever holds the chats.
    assert.equal(await runCheck(guestOne.chatId), 'emailed')
    assert.equal(await runCheck(account.chatId), 'emailed')
    assert.equal(await runCheck(guestTwo.chatId), 'emailed')
    assert.isFalse(await firstLast(guestOne.chatId))
    assert.isFalse(await firstLast(account.chatId))
    assert.isTrue(await firstLast(guestTwo.chatId))
    assert.equal(await nextEmail(account), 'address_limit')
    assert.equal(await nextEmail(guestOne), 'address_limit')
    assert.equal(await unprovedOf(account.chatId), 1)
  })

  test('T-NOT-006 a verified account’s address is no part of the guest chats’ limit', async ({
    assert,
  }) => {
    const user = await UserFactory.create()
    const account = await answeredAccount(user)
    assert.equal(await runCheck(account.chatId), 'emailed')
    assert.equal(await nextEmail(account), 'emailed')
    // A guest's chat under the same address still counts only its own kind: three emails, then none.
    const guest = await answeredGuest({ guest_email: user.email })
    assert.equal(await runCheck(guest.chatId), 'emailed')
    assert.equal(await nextEmail(guest), 'emailed')
    assert.equal(await nextEmail(guest), 'emailed')
    assert.equal(await nextEmail(guest), 'address_limit')
  })

  test('T-NOT-006 a right code ends the limit, and a chat started later under the address counts from 0', async ({
    assert,
  }) => {
    const email = freshEmail()
    const scene = await answeredGuest({ guest_email: email })
    assert.equal(await runCheck(scene.chatId), 'emailed')
    assert.equal(await nextEmail(scene), 'emailed')
    assert.equal(await nextEmail(scene), 'emailed')
    assert.equal(await nextEmail(scene), 'address_limit')

    // The owner of the address enters the code that came to it.
    const ownerId = await insertVisitor()
    await db.table('chat_email_codes').insert(
      emailCodeValues(ownerId, {
        email,
        code_hash: chatCodeHash(hmacKeys.chatCode.release(), '246810'),
      })
    )
    await verifyChatCode({ visitorId: ownerId, email, code: '246810' })
    assert.isNotNull(await provedAtOf(scene.chatId))

    assert.equal(await nextEmail(scene), 'emailed')
    assert.equal(await unprovedOf(scene.chatId), 3)
    assert.isFalse(await newestLast(scene.chatId))

    // A chat that somebody starts later under it counts from 0: its first email is the first.
    const later = await answeredGuest({ guest_email: email })
    assert.equal(await runCheck(later.chatId), 'emailed')
    assert.equal(await unprovedOf(later.chatId), 1)
    assert.isFalse(await firstLast(later.chatId))
  })
})

test.group('T-NOT-006 what proves an address, over the actions', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })

  // A chat under `email` whose three emails are used already: the next one is the fourth.
  const spent = (email: string, values: Row = {}, shop?: Shop) =>
    answeredGuest(
      { guest_email: email, customer_unproved_emails: UNPROVED_EMAILS_MAX, ...values },
      shop
    )

  test('T-NOT-006 writing, starting and reading in the browser that started the chat prove nothing: the fourth email is still refused', async ({
    assert,
  }) => {
    const email = freshEmail()
    const scene = await spent(email)
    const visitorId = scene.visitorId as string
    const guest = { kind: 'guest', visitorId, verifiedEmail: null, openedIds: [] } as const

    // It writes, reads and starts again, as a stranger's browser does.
    const written = await guestWrites(visitorId, scene.chatId)
    await markConversationRead({
      scope: { customer: guest },
      conversationId: scene.chatId,
      lastMessageId: written.message.id,
    })
    await startConversation({
      customer: guest,
      guest: null,
      guestOrderNumbers: [],
      origin: null,
      shopSlug: scene.shop.slug,
      entryPoint: 'cart',
      item: null,
      clientMessageId: randomUUID(),
      body: CUSTOMER_TEXT,
    })
    assert.isNull(await provedAtOf(scene.chatId))
    const started = await db.from('conversations').where('shop_id', scene.shop.id)
    assert.lengthOf(started, 1, 'the start reused the conversation')

    assert.equal(await nextEmail(scene), 'address_limit')
    assert.lengthOf(await replyEventsOf(scene.chatId), 0)
  })

  test('T-NOT-006 a stranger whose browser has verified an address of its own proves nobody else’s: its send and its reusing start in the chat it started leave Sita’s address unproved', async ({
    assert,
  }) => {
    const email = freshEmail()
    const strangerEmail = freshEmail()
    const strangerId = await verifiedBrowser(strangerEmail)
    const scene = await spent(email, { started_visitor_id: strangerId })
    const stranger = {
      kind: 'guest',
      visitorId: strangerId,
      verifiedEmail: strangerEmail,
      openedIds: [],
    } as const

    const sent = await sendMessage({
      customer: stranger,
      conversationId: scene.chatId,
      clientMessageId: randomUUID(),
      body: CUSTOMER_TEXT,
    })
    assert.isTrue(sent.created)
    assert.isNull(await provedAtOf(scene.chatId))

    const started = await startConversation({
      customer: stranger,
      guest: null,
      guestOrderNumbers: [],
      origin: null,
      shopSlug: scene.shop.slug,
      entryPoint: 'cart',
      item: null,
      clientMessageId: randomUUID(),
      body: CUSTOMER_TEXT,
    })
    assert.isFalse(started.created)
    assert.equal(started.conversationId, scene.chatId)
    assert.isNull(await provedAtOf(scene.chatId))

    // Three emails were used, and nothing proved the address: the fourth is refused.
    assert.equal(await nextEmail(scene), 'address_limit')
    assert.lengthOf(await replyEventsOf(scene.chatId), 0)
  })

  test('T-NOT-006 a send that takes the conversation over proves the address, and its emails are no longer limited', async ({
    assert,
  }) => {
    const email = freshEmail()
    const scene = await spent(email)
    // The owner of the address, whose browser has verified it, writes in the stranger's chat.
    const ownerId = await verifiedBrowser(email)
    const sent = await sendMessage({
      customer: { kind: 'guest', visitorId: ownerId, verifiedEmail: email, openedIds: [] },
      conversationId: scene.chatId,
      clientMessageId: randomUUID(),
      body: CUSTOMER_TEXT,
    })
    assert.isTrue(sent.created)
    assert.isNotNull(await provedAtOf(scene.chatId))
    const row = await rowOf(scene.chatId)
    assert.equal(row.started_visitor_id, ownerId)

    assert.equal(await nextEmail(scene), 'emailed')
    assert.equal(await unprovedOf(scene.chatId), UNPROVED_EMAILS_MAX)
    assert.isFalse(await firstLast(scene.chatId))
  })

  test('T-NOT-006 a start that takes the conversation over proves the address', async ({
    assert,
  }) => {
    const email = freshEmail()
    const scene = await spent(email)
    const ownerId = await verifiedBrowser(email)
    const started = await startConversation({
      customer: { kind: 'guest', visitorId: ownerId, verifiedEmail: email, openedIds: [] },
      guest: null,
      guestOrderNumbers: [],
      origin: null,
      shopSlug: scene.shop.slug,
      entryPoint: 'cart',
      item: null,
      clientMessageId: randomUUID(),
      body: CUSTOMER_TEXT,
    })
    assert.isFalse(started.created)
    assert.equal(started.conversationId, scene.chatId)
    assert.isNotNull(await provedAtOf(scene.chatId))
    assert.equal(await nextEmail(scene), 'emailed')
  })

  test('T-NOT-006 a send from a browser that verified another address takes nothing over and proves nothing', async ({
    assert,
  }) => {
    const scene = await spent(freshEmail())
    const otherEmail = freshEmail()
    const otherId = await verifiedBrowser(otherEmail)
    const error = await sendMessage({
      customer: { kind: 'guest', visitorId: otherId, verifiedEmail: otherEmail, openedIds: [] },
      conversationId: scene.chatId,
      clientMessageId: randomUUID(),
      body: CUSTOMER_TEXT,
    }).then(
      () => null,
      (reason: unknown) => reason
    )
    assert.instanceOf(error, DomainError)
    assert.equal((error as DomainError).problemCode, 'NOT_FOUND')
    assert.isNull(await provedAtOf(scene.chatId))
  })
})

test.group('T-NOT-006 what proves an address, over HTTP', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.teardown(async () => {
    await forgetMade()
    await forgetChatGuests()
  })

  const startBody = (shop: Shop, email: string) => ({
    shop_slug: shop.slug,
    entry_point: 'cart',
    item: null,
    client_message_id: randomUUID(),
    body: CUSTOMER_TEXT,
    guest: { name: NAME, email, age_confirmed: true },
  })

  test('T-NOT-006 a new chat from a browser that has already verified the typed address starts proved; one that typed another address, or whose browser has verified none, starts unproved', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const otherShop = await activeShop()
    const thirdShop = await activeShop()
    const email = freshEmail()
    const verified = await chatGuest({ verified_email: email, verified_at: db.raw('now()') })
    const typedOther = await chatGuest({ verified_email: email, verified_at: db.raw('now()') })
    const unverified = await chatGuest()

    const proved = await callWith(
      verified.client,
      verified.token,
      'POST',
      START,
      startBody(shop, email)
    )
    assert.equal(proved.status, 201, proved.text)
    assert.isNotNull(await provedAtOf(proved.body.data.conversation_id))

    // The same address in another case is the same address.
    const upper = await callWith(
      verified.client,
      verified.token,
      'POST',
      START,
      startBody(otherShop, email.toUpperCase())
    )
    assert.equal(upper.status, 201, upper.text)
    assert.isNotNull(await provedAtOf(upper.body.data.conversation_id))

    const another = await callWith(
      typedOther.client,
      typedOther.token,
      'POST',
      START,
      startBody(thirdShop, freshEmail())
    )
    assert.equal(another.status, 201, another.text)
    assert.isNull(await provedAtOf(another.body.data.conversation_id))

    const strangers = await callWith(
      unverified.client,
      unverified.token,
      'POST',
      START,
      startBody(shop, email)
    )
    assert.equal(strangers.status, 201, strangers.text)
    assert.isNull(await provedAtOf(strangers.body.data.conversation_id))
  })

  test('T-NOT-006 the request that wrote a message is the request of its check: a start and a send over HTTP', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const { client } = await customer()
    const started = await call(client, 'POST', START, {
      shop_slug: shop.slug,
      entry_point: 'cart',
      item: null,
      client_message_id: randomUUID(),
      body: CUSTOMER_TEXT,
    })
    assert.equal(started.status, 201, started.text)
    const chatId = started.body.data.conversation_id as string
    const startRequest = started.headers.get('x-request-id')
    assert.isNotNull(startRequest)
    const [first] = await checksOf(chatId)
    assert.equal(first.data.request_id, startRequest)

    // A send in the same chat while that check waits queues none; make room for the next.
    await forgetChecks([chatId])
    const sent = await call(client, 'POST', `${START}/${chatId}/messages`, {
      client_message_id: randomUUID(),
      body: CUSTOMER_TEXT,
    })
    assert.equal(sent.status, 201, sent.text)
    const [second] = await checksOf(chatId)
    assert.equal(second.data.request_id, sent.headers.get('x-request-id'))
    assert.notEqual(second.data.request_id, startRequest)
  })
})

test.group('T-NOT-006 nothing of a message, a name or an address is written', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })

  test('T-NOT-006 no job and no log line of the check holds an address, a name or a text', async ({
    assert,
  }) => {
    const scene = await answeredGuest()
    const askedShop = await askedGuest(scene.shop)
    const secrets = [scene.email, askedShop.email, NAME, CUSTOMER_TEXT, SHOP_TEXT]

    const lines = await captureLogs(async () => {
      await runCheck(scene.chatId, 'customer', 'request-leak')
      await runCheck(scene.chatId, 'customer')
      await runCheck(askedShop.chatId, 'shop', 'request-leak')
    })
    const checks = [...(await checksOf(scene.chatId)), ...(await checksOf(askedShop.chatId))]
    assert.isAbove(checks.length, 0)
    const jobs = JSON.stringify([
      checks.map((check) => check.data),
      await replyEventsOf(scene.chatId),
      await shopEventsOf(scene.shop.id),
    ])
    const output = writtenAs(lines)
    for (const secret of secrets) {
      assert.notInclude(jobs, secret)
      assert.notInclude(output, secret)
      assert.notInclude(JSON.stringify(lines), secret)
    }
  })

  test('T-NOT-006 the files of the check name no text of a message: no body and no preview', async ({
    assert,
  }) => {
    const files = [
      'app/modules/messaging/jobs/message_waiting.ts',
      'app/modules/messaging/internal/chat_emails.ts',
      'app/modules/messaging/internal/conversation_sql.ts',
    ]
    for (const file of files) {
      const source = await readFile(join(process.cwd(), file), 'utf8')
      assert.notMatch(source, /\bbody\b|preview/i, file)
    }
  })
})
