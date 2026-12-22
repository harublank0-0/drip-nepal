import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import { appUrl } from '#config/app'
import { hmacKeys } from '#config/crypto'
import { UserFactory } from '#database/factories/user_factory'
import { InvariantViolation } from '#exceptions/programming_errors'
import { adoptGuestConversations } from '#modules/messaging/actions/adopt_guest_conversations'
import {
  CHAT_LINK_DAYS,
  shopUnreadConversations,
  signChatLink,
  signStopLink,
  verifyChatLink,
  verifyStopLink,
} from '#modules/messaging/queries'
import { dispatchNotification } from '#modules/notifications/jobs/dispatch'
import { sendEmail } from '#modules/notifications/jobs/send_email'
import { keyedHash } from '#modules/platform/crypto/keyed_hash'
import type { JobEnvelope, JobPayloads } from '#modules/platform/jobs'
import { SHOP_EMAIL_CHATS_MAX } from '#modules/messaging/domain/waiting_email'
import { checkMessageWaiting } from '#modules/messaging/jobs/message_waiting'
import {
  accountWrites,
  ageChat,
  guestWrites,
  replyEventsOf,
  shopEventsOf,
  shopWrites,
  takeCheck,
  type Side,
} from '#tests/support/chat_emails'
import { setSetting } from '#tests/support/checkout'
import { captureEmails } from '#tests/support/email'
import { queued, useJobBoss } from '#tests/support/jobs'
import { activeShop, listed, type Shop } from '#tests/support/listings'
import { captureLogs, writtenAs } from '#tests/support/logs'
import {
  guestMessageValues,
  insertConversation,
  insertGuestConversation,
  insertShopOrder,
  insertUser,
  insertVisitor,
  messageValues,
  type Row,
} from '#tests/support/schema_rows'
import { setShopStatus } from '#tests/support/shops'

/*
 * T-NOT-007, chat's two reply emails (docs/06 §13.8 "Reply emails"; 07 §3.8 "Chat's emailed
 * links", §5.2 rule 6; 04a §14.3; chat part C4), and T-NOT-101 for them, from real messages and
 * the real check (`messaging.message_waiting`): the event it queues is dispatched and sent by the
 * handlers of `notifications`, called with the payloads they were queued with, and the
 * `EmailSender` port is the capturing fake. Only where a test needs an old or odd event is one made by
 * hand.
 *
 * - the customer's email, from the delivery row to the message: to the address a guest typed or to
 *   an account's, with the shop and what the latest card is about (a product's title, only "an
 *   order", or nothing), the button that opens that one chat and the days it works, the stop link,
 *   and, for a guest, the two lines on a link that opens the chat for whoever has it and on an
 *   address typed by somebody else; no message, no typed name, no order number and no other chat;
 * - the line that says no other email follows: in the third email of an address that nobody has
 *   proved, to a guest and to an account in their own words, never in the others, and not when the
 *   address is proved by the time of the send (a guest proved, an account confirmed, a chat moved
 *   into a verified account);
 * - the shop's email: to the owner and the contact address (one row when they are one), the count,
 *   the newest chats up to the number of A-73, "(guest)", "A guest" for a guest's name and "A
 *   customer" for an account's that looks like a link, an address or a number, initials with a
 *   space after their dots, markup escaped in the HTML part, a shop's name and a title cleaned of
 *   line breaks and direction marks, and the words of the catalog only;
 * - what is not sent: an event read, stopped, switched off, for a suspended shop or replaced by a
 *   newer claim, or whose chat either side has blocked since (T-NOT-009, chat part C6; the shop's
 *   email leaves such a chat out), at dispatch (no row, no warning) and at the send, also between
 *   two attempts (`failed` with `superseded`), and one whose open link has expired meanwhile
 *   (`superseded`); a conversation or a shop that is gone, and an account that may not sign in, at
 *   dispatch (no row, a warning of IDs) and at the send (`recipient_unreachable`); a row of another
 *   shop (`InvariantViolation`);
 * - a chat that moves into an account between the check and the dispatch, and between the dispatch
 *   and the send, gives one email to the same address; an account whose email changed gives
 *   `address_changed`; a replayed event and a job run twice send once (T-NOT-101);
 * - the stop page of each is the message's `listUnsubscribe`; no job and no log line holds an
 *   address, a name, a title or a token.
 */

const CUSTOMER_TEXT = 'Is it still in stock?'
const SHOP_TEXT = 'Yes, M is in stock.'
const TYPED_NAME = 'Quentin Quirk'

type Dispatch = JobPayloads['notifications.dispatch'] & JobEnvelope
type Send = JobPayloads['notifications.send_email'] & JobEnvelope
type ReplyEvent = Extract<Dispatch, { event: 'chat.reply_waiting' }>
type ShopEvent = Extract<Dispatch, { event: 'chat.messages_waiting' }>

const freshEmail = () => `sita-${randomUUID()}@example.com`
const hashOf = (email: string) => keyedHash(hmacKeys.notifyAddress.release(), email)

type Scene = {
  shop: Shop
  authorId: string
  chatId: string
  // A guest's browser, or null for an account's chat.
  visitorId: string | null
  userId: string | null
  email: string
}

// A guest's conversation with nobody having written yet.
async function bareGuest(values: Row = {}, shop?: Shop): Promise<Scene> {
  const owner = shop ?? (await activeShop())
  const visitorId = await insertVisitor()
  const email = (values.guest_email as string | undefined) ?? freshEmail()
  const chat = await insertGuestConversation(owner.id, {
    started_visitor_id: visitorId,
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

// A guest asked and the shop answered, the answer 11 minutes old and unread.
async function answeredGuest(values: Row = {}, shop?: Shop): Promise<Scene> {
  const scene = await bareGuest(values, shop)
  await guestWrites(scene.visitorId as string, scene.chatId)
  await shopWrites(scene.shop.id, scene.authorId, scene.chatId)
  await ageChat(scene.chatId, 11)
  return scene
}

// The same for an account's chat; the account is a new verified one unless a test makes it.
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

// A guest asked and nobody answered: a chat of the shop's side to tell, 11 minutes old.
async function askedGuest(shop: Shop, values: Row = {}): Promise<Scene> {
  const scene = await bareGuest(values, shop)
  await guestWrites(scene.visitorId as string, scene.chatId)
  await ageChat(scene.chatId, 11)
  return scene
}

// An account asked and nobody answered.
async function askedAccount(shop: Shop, userId: string): Promise<Scene> {
  const chat = await insertConversation(shop.id, { customer_user_id: userId })
  await accountWrites(userId, chat.id)
  await ageChat(chat.id, 11)
  return {
    shop,
    authorId: await insertUser(),
    chatId: chat.id,
    visitorId: null,
    userId,
    email: '',
  }
}

// The check as a worker runs it.
async function runCheck(chatId: string, side: Side = 'customer') {
  await takeCheck(chatId, side)
  return checkMessageWaiting(chatId, side, null)
}

// The next email of a customer's chat: the gap since the last one is over, and the shop answers again.
async function nextEmail(scene: Scene) {
  await ageChat(scene.chatId, 61)
  await shopWrites(scene.shop.id, scene.authorId, scene.chatId)
  await ageChat(scene.chatId, 11)
  return runCheck(scene.chatId)
}

// A card of the chat's latest `item` row: a product's or a shop order's.
async function addCard(scene: Scene, card: { productId: string } | { shopOrderId: string }) {
  const references =
    'productId' in card ? { product_id: card.productId } : { shop_order_id: card.shopOrderId }
  const values = { kind: 'item', body: null, client_message_id: null, ...references }
  const chat = { id: scene.chatId, shopId: scene.shop.id }
  await db
    .table('conversation_messages')
    .insert(
      scene.userId === null
        ? guestMessageValues(chat, values)
        : messageValues({ ...chat, customerUserId: scene.userId }, values)
    )
}

// The events the real check queued, the oldest claim first (`tests/support/chat_emails.ts`).
const replyEvents = async (chatId: string) => (await replyEventsOf(chatId)) as ReplyEvent[]

async function replyEvent(chatId: string) {
  const events = await replyEvents(chatId)
  if (events.length !== 1) throw new Error(`${events.length} reply events for the chat`)
  return events[0]
}

const shopEvents = async (shopId: string) => (await shopEventsOf(shopId)) as ShopEvent[]

async function shopEvent(shopId: string) {
  const events = await shopEvents(shopId)
  if (events.length !== 1) throw new Error(`${events.length} shop events for the shop`)
  return events[0]
}

async function sendJobsOf(deliveryIds: string[]) {
  const jobs = await queued<Send>('notifications.send_email')
  return deliveryIds.map((id) => {
    const found = jobs.filter((job) => job.data.delivery_id === id)
    if (found.length !== 1) throw new Error(`dispatch queued ${found.length} send jobs for a row`)
    return found[0].data
  })
}

// Dispatches an event; returns its rows and their send jobs.
async function dispatched(event: Dispatch) {
  const outcome = await dispatchNotification(event)
  if (outcome.kind !== 'queued') {
    throw new Error(`dispatch gave ${outcome.kind === 'dropped' ? outcome.reason : outcome.kind}`)
  }
  return { deliveryIds: outcome.deliveryIds, sends: await sendJobsOf(outcome.deliveryIds) }
}

// The delivery rows of an event, by the event ID its keys start with.
const rowsOf = (eventId: string) =>
  db
    .from('notification_deliveries')
    .where('dedupe_key', 'like', `${eventId}:%`)
    .orderBy('created_at')
    .orderBy('id')

// What a send job's row says after the job ran.
const deliveryOf = (id: string) => db.from('notification_deliveries').where('id', id).firstOrFail()

// How a send job or a dispatch ended.
async function sendKind(send: Send) {
  const outcome = await sendEmail(send)
  return outcome.kind
}

async function dispatchKind(event: Dispatch) {
  const outcome = await dispatchNotification(event)
  return outcome.kind
}

async function lastErrorOf(id: string) {
  const row = await deliveryOf(id)
  return row.last_error as string | null
}

async function statusOf(id: string) {
  const row = await deliveryOf(id)
  return row.status as string
}

async function userOfRow(id: string) {
  const row = await deliveryOf(id)
  return row.recipient_user_id as string | null
}

// The warnings that an event was not dispatched or sent, from the lines captured.
const warningsOf = (lines: Awaited<ReturnType<typeof captureLogs>>) =>
  lines.filter((line) => line.fields.event === 'notifications.email_not_sent')

// The lines of the chats in a shop's email, as the text part prints them, newest first.
const chatLinesOf = (text: string) => text.split('\n').filter((line) => line.startsWith('- '))

const OPEN_LINK = /\/messages\/open\/([\w.-]+)/
const STOP_LINK = /\/messages\/emails\/([\w.-]+)/

function tokenIn(text: string, pattern: RegExp) {
  const match = pattern.exec(text)
  if (!match) throw new Error(`no link of ${pattern} in the email`)
  return match[1]
}

const chatLinkKey = () => hmacKeys.chatLink.release()

// The expiry of the link of the email just claimed, from the database's own time: the second after 7 days.
async function expectedExpiryMs(chatId: string) {
  const result = await db.rawQuery(
    `SELECT (floor(extract(epoch FROM customer_emailed_at)) + ${CHAT_LINK_DAYS * 86400})::bigint AS exp
       FROM conversations WHERE id = ?`,
    [chatId]
  )
  return Number(result.rows[0].exp) * 1000
}

// The addresses of a shop's email: its owner's account, and the contact address.
async function shopAddresses(shopId: string) {
  const shop = await db.from('shops').where('id', shopId).firstOrFail()
  const owner = await db.from('users').where('id', shop.owner_user_id).firstOrFail()
  return {
    ownerId: owner.id as string,
    ownerEmail: owner.email as string,
    contactEmail: shop.contact_email as string,
  }
}

const sentTo = (emails: ReturnType<typeof captureEmails>, address: string) =>
  emails.fake.sent.filter((message) => message.to === address)

const CLAIMED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/

const GUEST_LAST = "We won't email you again about this chat until you open it from an email."
// What neither part of an email that does not say it holds: the HTML part spells the apostrophe as a character reference.
const LAST_IN_TEXT = "won't email you again"
const LAST_IN_HTML = 'won&#x27;t email you again'
const ACCOUNT_LAST =
  "We won't email you again about your chats until you confirm your email address."
const ONLY_LINE = "It opens this chat for whoever has it, so don't forward this email."
const NOT_YOURS = 'somebody typed your address by mistake'

test.group('T-NOT-007 a guest’s email', (group) => {
  let emails: ReturnType<typeof captureEmails>
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
    emails = captureEmails()
    return () => emails.restore()
  })

  test('T-NOT-007 a guest’s answer gives one row and one email to the typed address: the shop, the product, 7 days and the two guest lines, and nothing that was written', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const product = await listed(shop, { title: 'Linen kurta' })
    const scene = await answeredGuest({ guest_name: TYPED_NAME }, shop)
    await addCard(scene, { productId: product.productId })
    // Another chat under the same address, with another shop: nothing of it is in this email.
    const otherShop = await activeShop()
    const otherProduct = await listed(otherShop, { title: 'Other shop jacket' })
    const other = await answeredGuest(
      { guest_email: scene.email, guest_name: 'Other Typed' },
      otherShop
    )
    await addCard(other, { productId: otherProduct.productId })

    assert.equal(await runCheck(scene.chatId), 'emailed')
    const event = await replyEvent(scene.chatId)
    assert.match(event.claimed_at, CLAIMED_AT)
    assert.isFalse(event.last)
    const { deliveryIds, sends } = await dispatched(event)

    // One row: the key's last part is the word `customer`, a guest's row names no user and no shop.
    assert.lengthOf(deliveryIds, 1)
    const row = await deliveryOf(deliveryIds[0])
    assert.equal(row.dedupe_key, `${event.event_id}:chat.reply_waiting.customer:customer`)
    assert.include(row, {
      channel: 'email',
      template: 'chat.reply_waiting.customer',
      status: 'queued',
    })
    assert.isNull(row.recipient_user_id)
    assert.isNull(row.shop_id)
    assert.deepEqual(row.to_address_hash, hashOf(scene.email))
    // `last` travels in the job and not in the row; neither holds an address, a name or a title.
    assert.include(sends[0], {
      event: 'chat.reply_waiting',
      event_id: event.event_id,
      conversation_id: scene.chatId,
      claimed_at: event.claimed_at,
      last: false,
      causation_id: event.event_id,
    })
    assert.notInclude(JSON.stringify(sends[0]), scene.email)

    assert.deepEqual(await sendEmail(sends[0]), { kind: 'sent', providerMessageId: 'fake-1' })
    assert.lengthOf(emails.fake.sent, 1)
    const [message] = emails.fake.sent
    assert.equal(message.to, scene.email)
    assert.equal(message.template, 'chat.reply_waiting.customer')
    assert.equal(message.idempotencyKey, deliveryIds[0])
    assert.equal(message.subject, `${shop.name} answered you on DripNepal`)
    assert.include(await deliveryOf(deliveryIds[0]), { status: 'sent', attempts: 1 })

    for (const part of [message.text, message.html]) {
      assert.include(part, `${shop.name} answered you about Linen kurta.`)
      assert.include(part, 'put messages in emails.')
      assert.include(part, 'The link works for 7 days.')
    }
    assert.include(message.text, "We don't put messages in emails.")
    assert.include(message.text, ONLY_LINE)
    assert.include(message.text, `If you didn't ask ${shop.name} anything, ${NOT_YOURS}.`)
    assert.include(message.html, 'whoever has it')
    assert.include(message.html, NOT_YOURS)
    assert.notInclude(message.text, GUEST_LAST)
    assert.include(message.text, 'Stop emails about this chat:')

    // The button opens this one chat, until 7 days after the claim, to the second.
    const open = verifyChatLink(chatLinkKey(), tokenIn(message.text, OPEN_LINK), new Date())
    assert.isNotNull(open)
    assert.equal(open?.conversationId, scene.chatId)
    assert.equal(open?.expiresAt.getTime(), await expectedExpiryMs(scene.chatId))
    assert.include(message.text, `${new URL(appUrl).origin}/messages/open/`)
    assert.include(message.html, tokenIn(message.text, OPEN_LINK))
    // The stop link is this chat's, and the message names it as its List-Unsubscribe.
    const stopToken = tokenIn(message.text, STOP_LINK)
    assert.deepEqual(verifyStopLink(chatLinkKey(), stopToken), {
      side: 'customer',
      conversationId: scene.chatId,
    })
    assert.equal(
      message.listUnsubscribe,
      new URL(`/messages/emails/${stopToken}`, appUrl).toString()
    )
    assert.include(message.html, stopToken)

    // Nothing of what was written, no typed name, and nothing of the other chat.
    const hidden = [
      CUSTOMER_TEXT,
      SHOP_TEXT,
      TYPED_NAME,
      'Quentin',
      scene.email,
      otherShop.name,
      'Other shop jacket',
      'Other Typed',
      other.chatId,
    ]
    for (const secret of hidden) {
      for (const part of [message.subject, message.text, message.html]) {
        assert.notInclude(part, secret)
      }
    }
  })

  test('T-NOT-007 a shop’s name and a product’s title with line breaks and direction marks are cleaned in both emails, subject and text part', async ({
    assert,
  }) => {
    const shop = await activeShop()
    await db.from('shops').where('id', shop.id).update({ name: 'Thulo\nPasal\u202E' })
    const product = await listed(shop, { title: 'Linen\n\nSTOP emails\u202E kurta\u200B' })
    const answered = await answeredGuest({}, shop)
    await addCard(answered, { productId: product.productId })
    const asked = await askedGuest(shop)
    await addCard(asked, { productId: product.productId })

    assert.equal(await runCheck(answered.chatId), 'emailed')
    const reply = await dispatched(await replyEvent(answered.chatId))
    await sendEmail(reply.sends[0])
    assert.equal(await runCheck(asked.chatId, 'shop'), 'emailed')
    const toShop = await dispatched(await shopEvent(shop.id))
    await sendEmail(toShop.sends[0])

    const [customerMail, shopMail] = emails.fake.sent
    assert.equal(customerMail.subject, 'Thulo Pasal answered you on DripNepal')
    assert.include(
      customerMail.text.split('\n'),
      'Thulo Pasal answered you about Linen STOP emails kurta.'
    )
    assert.equal(shopMail.subject, '1 unread chat in your shop')
    assert.deepEqual(chatLinesOf(shopMail.text), [
      '- Sita Shrestha (guest) about Linen STOP emails kurta',
    ])
    assert.include(shopMail.text.split('\n'), 'Stop chat emails for Thulo Pasal:')
    assert.include(
      shopMail.text.split('\n'),
      'This email was sent by DripNepal about the chats of Thulo Pasal.'
    )
    // No direction mark or invisible character in a subject or a part, and no line of the seller's choosing.
    for (const message of [customerMail, shopMail]) {
      for (const part of [message.subject, message.text, message.html]) {
        assert.notMatch(part, /[\u202E\u200B]/)
      }
      assert.notInclude(message.text.split('\n'), 'STOP emails kurta.')
      assert.notInclude(message.text.split('\n'), 'Pasal')
    }
  })

  test('T-NOT-007 the latest card says what the chat is about: a product’s title, "an order" without its number, or nothing', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const product = await listed(shop, { title: 'Linen kurta' })

    const bare = await answeredGuest({}, shop)
    const withProduct = await answeredGuest({}, shop)
    await addCard(withProduct, { productId: product.productId })
    const withOrder = await answeredGuest({}, shop)
    const shopOrder = await insertShopOrder(shop.id)
    await addCard(withOrder, { shopOrderId: shopOrder.id })
    // The newest card counts: a product, then an order.
    const newest = await answeredGuest({}, shop)
    await addCard(newest, { productId: product.productId })
    await addCard(newest, { shopOrderId: shopOrder.id })

    const texts: Record<string, string> = {}
    for (const [label, scene] of [
      ['bare', bare],
      ['product', withProduct],
      ['order', withOrder],
      ['newest', newest],
    ] as const) {
      assert.equal(await runCheck(scene.chatId), 'emailed', label)
      const { sends } = await dispatched(await replyEvent(scene.chatId))
      await sendEmail(sends[0])
      texts[label] = emails.fake.sent.at(-1)?.text ?? ''
    }
    assert.include(texts.bare, `${shop.name} answered you.`)
    assert.notInclude(texts.bare, 'answered you about')
    assert.include(texts.product, `${shop.name} answered you about Linen kurta.`)
    assert.include(texts.order, `${shop.name} answered you about an order.`)
    assert.include(texts.newest, `${shop.name} answered you about an order.`)
    // Never the order's number, neither the shop order's nor its parent's, and no title with it.
    const orderNumber = shopOrder.number.slice(0, -2)
    for (const label of ['order', 'newest']) {
      assert.notInclude(texts[label], shopOrder.number, label)
      assert.notInclude(texts[label], orderNumber, label)
    }
    assert.notInclude(texts.newest, 'Linen kurta')
  })

  test('T-NOT-007 an account’s email goes to its address without the two guest lines, and none for a verified address says no other follows', async ({
    assert,
  }) => {
    const user = await UserFactory.create()
    const scene = await answeredAccount(user)
    assert.equal(await runCheck(scene.chatId), 'emailed')
    const event = await replyEvent(scene.chatId)
    const { deliveryIds, sends } = await dispatched(event)

    // The account's row names the user, under the same key as a guest's.
    const row = await deliveryOf(deliveryIds[0])
    assert.equal(row.dedupe_key, `${event.event_id}:chat.reply_waiting.customer:customer`)
    assert.equal(row.recipient_user_id, user.id)
    assert.isNull(row.shop_id)
    assert.deepEqual(row.to_address_hash, hashOf(user.email))

    await sendEmail(sends[0])
    const [message] = emails.fake.sent
    assert.equal(message.to, user.email)
    assert.equal(message.subject, `${scene.shop.name} answered you on DripNepal`)
    assert.include(message.text, 'The link works for 7 days.')
    for (const part of [message.text, message.html]) {
      assert.notInclude(part, 'whoever has it')
      assert.notInclude(part, NOT_YOURS)
    }
    assert.notInclude(message.text, LAST_IN_TEXT)
    assert.notInclude(message.html, LAST_IN_HTML)
    assert.equal(
      verifyChatLink(chatLinkKey(), tokenIn(message.text, OPEN_LINK), new Date())?.conversationId,
      scene.chatId
    )
    assert.isString(message.listUnsubscribe)
  })

  test('T-NOT-007 a retry renders the same links as the first attempt, from the event alone', async ({
    assert,
  }) => {
    const scene = await answeredGuest()
    await runCheck(scene.chatId)
    const event = await replyEvent(scene.chatId)
    const { deliveryIds, sends } = await dispatched(event)

    emails.fake.failNext('retryable')
    await assert.rejects(() => sendEmail(sends[0]))
    assert.include(await deliveryOf(deliveryIds[0]), { status: 'queued', attempts: 1 })
    assert.deepEqual(await sendEmail(sends[0]), { kind: 'sent', providerMessageId: 'fake-1' })

    // The tokens are what the key signs for the conversation and the claim: no clock, no random part.
    const [message] = emails.fake.sent
    const expiry = new Date(await expectedExpiryMs(scene.chatId))
    assert.equal(
      tokenIn(message.text, OPEN_LINK),
      signChatLink(chatLinkKey(), scene.chatId, expiry)
    )
    assert.equal(
      tokenIn(message.text, STOP_LINK),
      signStopLink(chatLinkKey(), { side: 'customer', conversationId: scene.chatId })
    )
  })
})

test.group('T-NOT-007 the email that says no other follows', (group) => {
  let emails: ReturnType<typeof captureEmails>
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
    emails = captureEmails()
    return () => emails.restore()
  })

  // Dispatches and sends the newest event of a chat; returns the message that went.
  async function deliver(assert: Assert, chatId: string) {
    const events = await replyEvents(chatId)
    const event = events.at(-1) as ReplyEvent
    const { sends } = await dispatched(event)
    const outcome = await sendEmail(sends[0])
    assert.equal(outcome.kind, 'sent')
    return { event, message: emails.fake.sent.at(-1)! }
  }

  test('T-NOT-007 the third email of an unproved guest says it, in the guest’s words, and the first two do not', async ({
    assert,
  }) => {
    const scene = await answeredGuest()
    assert.equal(await runCheck(scene.chatId), 'emailed')
    const first = await deliver(assert, scene.chatId)
    assert.equal(await nextEmail(scene), 'emailed')
    const second = await deliver(assert, scene.chatId)
    assert.equal(await nextEmail(scene), 'emailed')
    const third = await deliver(assert, scene.chatId)

    assert.deepEqual([first.event.last, second.event.last, third.event.last], [false, false, true])
    for (const sent of [first, second]) {
      assert.notInclude(sent.message.text, LAST_IN_TEXT)
      assert.notInclude(sent.message.html, LAST_IN_HTML)
    }
    assert.include(third.message.text, GUEST_LAST)
    assert.include(third.message.html, GUEST_LAST.replace("'", '&#x27;'))
    assert.include(third.message.html, LAST_IN_HTML)
    assert.notInclude(third.message.text, ACCOUNT_LAST)
    // It is still a guest's email, with the two guest lines.
    assert.include(third.message.text, ONLY_LINE)
  })

  test('T-NOT-007 the third email of an account that has not confirmed its address says it, in the account’s words', async ({
    assert,
  }) => {
    const user = await UserFactory.apply('pending_verification').create()
    const scene = await answeredAccount(user)
    assert.equal(await runCheck(scene.chatId), 'emailed')
    await deliver(assert, scene.chatId)
    assert.equal(await nextEmail(scene), 'emailed')
    await deliver(assert, scene.chatId)
    assert.equal(await nextEmail(scene), 'emailed')
    const third = await deliver(assert, scene.chatId)

    assert.isTrue(third.event.last)
    assert.include(third.message.text, ACCOUNT_LAST)
    assert.notInclude(third.message.text, GUEST_LAST)
    assert.notInclude(third.message.text, ONLY_LINE)
    assert.notInclude(third.message.text, NOT_YOURS)
    assert.equal(third.message.to, user.email)
  })

  // The chat that is at its third email, claimed, and not yet dispatched or sent.
  async function atTheLastEmail(assert: Assert, scene: Scene) {
    assert.equal(await runCheck(scene.chatId), 'emailed')
    await deliver(assert, scene.chatId)
    assert.equal(await nextEmail(scene), 'emailed')
    await deliver(assert, scene.chatId)
    assert.equal(await nextEmail(scene), 'emailed')
    const events = await replyEvents(scene.chatId)
    assert.lengthOf(events, 3)
    assert.isTrue(events[2].last)
    return events[2]
  }

  test('T-NOT-007 a guest who is proved by the time of the send gets the email without the line', async ({
    assert,
  }) => {
    const scene = await answeredGuest()
    const event = await atTheLastEmail(assert, scene)
    const { sends } = await dispatched(event)
    // The owner of the address presses an emailed link, or enters a code, after the claim.
    await db
      .from('conversations')
      .where('id', scene.chatId)
      .update({ guest_email_proved_at: db.raw('now()') })

    assert.equal(await sendKind(sends[0]), 'sent')
    const message = emails.fake.sent.at(-1)!
    assert.notInclude(message.text, LAST_IN_TEXT)
    assert.notInclude(message.html, LAST_IN_HTML)
    // Proved or not, it is a guest's chat still.
    assert.include(message.text, ONLY_LINE)
  })

  test('T-NOT-007 an account that has confirmed its address by the time of the send gets the email without the line', async ({
    assert,
  }) => {
    const user = await UserFactory.apply('pending_verification').create()
    const scene = await answeredAccount(user)
    const event = await atTheLastEmail(assert, scene)
    const { sends } = await dispatched(event)
    await db
      .from('users')
      .where('id', user.id)
      .update({ status: 'active', email_verified_at: db.raw('now()') })

    assert.equal(await sendKind(sends[0]), 'sent')
    const message = emails.fake.sent.at(-1)!
    assert.notInclude(message.text, LAST_IN_TEXT)
    assert.notInclude(message.html, LAST_IN_HTML)
    assert.equal(message.to, user.email)
  })

  test('T-NOT-007 a guest’s chat that moved into a verified account by the time of the send gets neither the line nor the guest lines, at the same address', async ({
    assert,
  }) => {
    const user = await UserFactory.create()
    const scene = await answeredGuest({ guest_email: user.email })
    const event = await atTheLastEmail(assert, scene)
    const { sends } = await dispatched(event)
    assert.deepEqual(await adoptGuestConversations(user.id), { moved: 1 })

    assert.equal(await sendKind(sends[0]), 'sent')
    const message = emails.fake.sent.at(-1)!
    assert.equal(message.to, user.email)
    for (const part of [message.text, message.html]) {
      assert.notInclude(part, 'whoever has it')
      assert.notInclude(part, NOT_YOURS)
    }
    assert.notInclude(message.text, LAST_IN_TEXT)
    assert.notInclude(message.html, LAST_IN_HTML)
  })
})

test.group('T-NOT-007 the shop’s email', (group) => {
  let emails: ReturnType<typeof captureEmails>
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
    emails = captureEmails()
    return () => emails.restore()
  })

  // Guests ask the shop one after the other, so the last is the newest; returns their scenes.
  async function askAll(shop: Shop, names: string[]) {
    const scenes: Scene[] = []
    for (const name of names) scenes.push(await askedGuest(shop, { guest_name: name }))
    return scenes
  }

  test('T-NOT-007 seven unread chats give one email to the owner and one to the contact address: the count, the newest five with "(guest)" and what each is about, and "2 more chats"', async ({
    assert,
  }) => {
    assert.equal(SHOP_EMAIL_CHATS_MAX, 5)
    const shop = await activeShop()
    const product = await listed(shop, { title: 'Linen kurta' })
    const names = [
      'Asha Rai',
      'Bina Rai',
      'Chandra Rai',
      'Dev Rai',
      'Esha Rai',
      'Farid Rai',
      'Gita Rai',
    ]
    const scenes = await askAll(shop, names)
    await addCard(scenes[6], { productId: product.productId })
    const shopOrder = await insertShopOrder(shop.id)
    await addCard(scenes[5], { shopOrderId: shopOrder.id })

    assert.equal(await runCheck(scenes[6].chatId, 'shop'), 'emailed')
    const event = await shopEvent(shop.id)
    assert.match(event.claimed_at, CLAIMED_AT)
    const { deliveryIds, sends } = await dispatched(event)

    // The owner's row and the contact address's, as the "new order" email has them.
    const addresses = await shopAddresses(shop.id)
    assert.notEqual(addresses.ownerEmail, addresses.contactEmail)
    const rows = await rowsOf(event.event_id)
    assert.sameMembers(
      rows.map((row) => row.dedupe_key as string),
      [
        `${event.event_id}:chat.messages_waiting.shop:${addresses.ownerId}`,
        `${event.event_id}:chat.messages_waiting.shop:shop-${shop.id}`,
      ]
    )
    assert.sameMembers(
      rows.map((row) => row.template as string),
      ['chat.messages_waiting.shop', 'chat.messages_waiting.shop']
    )
    const ownerRow = rows.find((row) => row.recipient_user_id === addresses.ownerId)!
    const contactRow = rows.find((row) => row.shop_id === shop.id)!
    assert.deepEqual(ownerRow.to_address_hash, hashOf(addresses.ownerEmail))
    assert.deepEqual(contactRow.to_address_hash, hashOf(addresses.contactEmail))
    assert.lengthOf(deliveryIds, 2)

    for (const send of sends) assert.equal(await sendKind(send), 'sent')
    assert.lengthOf(emails.fake.sent, 2)
    assert.lengthOf(sentTo(emails, addresses.ownerEmail), 1)
    assert.lengthOf(sentTo(emails, addresses.contactEmail), 1)

    for (const message of emails.fake.sent) {
      assert.equal(message.template, 'chat.messages_waiting.shop')
      assert.equal(message.subject, '7 unread chats in your shop')
      assert.include(message.text, `${shop.name} has 7 unread chats.`)
      // Five chats, the newest first, each by name and by what its latest card is about.
      assert.deepEqual(chatLinesOf(message.text), [
        '- Gita Rai (guest) about Linen kurta',
        `- Farid Rai (guest) about order ${shopOrder.number}`,
        '- Esha Rai (guest)',
        '- Dev Rai (guest)',
        '- Chandra Rai (guest)',
      ])
      // One block in the text part: no blank line between the chats, and the rest right under them.
      assert.include(message.text, '\n- Dev Rai (guest)\n- Chandra Rai (guest)\nand 2 more chats\n')
      for (const left of ['Asha Rai', 'Bina Rai']) {
        assert.notInclude(message.text, left)
        assert.notInclude(message.html, left)
      }
      assert.include(message.html, 'Gita Rai (guest) about Linen kurta')
      assert.include(message.html, 'and 2 more chats')
      assert.include(message.text, `/seller/${shop.slug}/messages?filter=unread`)
      assert.include(message.text, `Stop chat emails for ${shop.name}`)
      // The shop's stop link names the shop, and is the message's List-Unsubscribe.
      const stopToken = tokenIn(message.text, STOP_LINK)
      assert.deepEqual(verifyStopLink(chatLinkKey(), stopToken), { side: 'shop', shopId: shop.id })
      assert.equal(
        message.listUnsubscribe,
        new URL(`/messages/emails/${stopToken}`, appUrl).toString()
      )
      // No message, no customer address or other contact, no open link, and no typed name in the subject.
      for (const secret of [CUSTOMER_TEXT, ...scenes.map((scene) => scene.email)]) {
        for (const part of [message.subject, message.text, message.html]) {
          assert.notInclude(part, secret)
        }
      }
      assert.notMatch(message.text, /\/messages\/open\//)
      for (const name of names) assert.notInclude(message.subject, name)
    }
  })

  test('T-NOT-009 a chat that either side has blocked is neither counted nor listed, and the email goes for the others', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const scenes = await askAll(shop, ['Asha Rai', 'Bina Rai', 'Chandra Rai', 'Dev Rai'])
    assert.equal(await runCheck(scenes[3].chatId, 'shop'), 'emailed')
    const { sends } = await dispatched(await shopEvent(shop.id))
    // The chat of the check itself among them: one that waits in any other chat is enough.
    for (const [scene, column] of [
      [scenes[1], 'customer_blocked_at'],
      [scenes[3], 'shop_blocked_at'],
    ] as const) {
      await db
        .from('conversations')
        .where('id', scene.chatId)
        .update({ [column]: db.raw('clock_timestamp()') })
    }

    assert.equal(await sendKind(sends[0]), 'sent')
    const [message] = emails.fake.sent
    assert.equal(message.subject, '2 unread chats in your shop')
    assert.deepEqual(chatLinesOf(message.text), ['- Chandra Rai (guest)', '- Asha Rai (guest)'])
    for (const left of ['Bina Rai', 'Dev Rai']) {
      assert.notInclude(message.text, left)
      assert.notInclude(message.html, left)
    }
    // The seller's sidebar still counts all four: a block reads nothing.
    assert.equal(await shopUnreadConversations(shop.id), 4)
  })

  test('T-NOT-007 one unread chat says "1 unread chat" and no "more"; an account is listed by the name its page shows, with no "(guest)"', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const userId = await insertUser()
    const scene = await askedAccount(shop, userId)

    assert.equal(await runCheck(scene.chatId, 'shop'), 'emailed')
    const { sends } = await dispatched(await shopEvent(shop.id))
    await sendEmail(sends[0])
    const [message] = emails.fake.sent
    assert.equal(message.subject, '1 unread chat in your shop')
    assert.include(message.text, `${shop.name} has 1 unread chat.`)
    // "Sita Shrestha" is "Sita S." on the shop's page.
    assert.deepEqual(chatLinesOf(message.text), ['- Sita S.'])
    assert.notInclude(message.text, '(guest)')
    assert.notInclude(message.text, ' more chat')
    assert.notInclude(message.text, 'Shrestha')
  })

  test('T-NOT-007 a guest’s typed name that looks like a link, an address or a number is "A guest", and a Devanagari name stays', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const typed = ['evil.com', 'a@b.co', '9841234567', 'Dr. Sita Rai', 'सीता श्रेष्ठ']
    await askAll(shop, typed)
    const newest = await db
      .from('conversations')
      .where('shop_id', shop.id)
      .orderBy('last_message_at', 'desc')
      .firstOrFail()

    assert.equal(await runCheck(newest.id, 'shop'), 'emailed')
    const { sends } = await dispatched(await shopEvent(shop.id))
    await sendEmail(sends[0])
    const [message] = emails.fake.sent
    assert.deepEqual(chatLinesOf(message.text), [
      '- सीता श्रेष्ठ (guest)',
      '- Dr. Sita Rai (guest)',
      '- A guest',
      '- A guest',
      '- A guest',
    ])
    for (const hidden of ['evil.com', 'a@b.co', '9841234567']) {
      for (const part of [message.subject, message.text, message.html]) {
        assert.notInclude(part, hidden)
      }
    }
    assert.include(message.html, 'Dr. Sita Rai (guest)')
  })

  test('T-NOT-007 a guest’s initials with no space after their dots are printed with one, and a dot after anything else is a link and gives "A guest"', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const typed = ['सीता.com', 't.me/x', 'डा.राम', 'S.K.Rai', 'D.B.Thapa']
    const scenes = await askAll(shop, typed)

    assert.equal(await runCheck(scenes[4].chatId, 'shop'), 'emailed')
    const { sends } = await dispatched(await shopEvent(shop.id))
    await sendEmail(sends[0])
    const [message] = emails.fake.sent
    assert.deepEqual(chatLinesOf(message.text), [
      '- D. B. Thapa (guest)',
      '- S. K. Rai (guest)',
      '- डा. राम (guest)',
      '- A guest',
      '- A guest',
    ])
    assert.include(message.html, 'D. B. Thapa (guest)')
    for (const part of [message.subject, message.text, message.html]) {
      assert.notInclude(part, 't.me')
      assert.notInclude(part, 'सीता.com')
    }
  })

  test('T-NOT-007 an account’s name is cleaned and judged as a guest’s is, and a name that is refused is "A customer", with no "(guest)"', async ({
    assert,
  }) => {
    const shop = await activeShop()
    // What the page shows of each account: the first word, the last word's initial, "Customer" for none.
    const names = ['evil.com Rai', 'Ram\u200B Thapa', 'D.B.Thapa', 'Sita Shrestha']
    const scenes: Scene[] = []
    for (const name of names) {
      const userId = await insertUser()
      await db.from('users').where('id', userId).update({ full_name: name })
      scenes.push(await askedAccount(shop, userId))
    }

    assert.equal(await runCheck(scenes[3].chatId, 'shop'), 'emailed')
    const { sends } = await dispatched(await shopEvent(shop.id))
    await sendEmail(sends[0])
    const [message] = emails.fake.sent
    assert.deepEqual(chatLinesOf(message.text), [
      '- Sita S.',
      '- D. B. Thapa',
      '- Ram T.',
      '- A customer',
    ])
    assert.notInclude(message.text, '(guest)')
    assert.notInclude(message.html, 'evil.com')
    assert.notInclude(message.text, '\u200B')
    assert.include(message.html, 'A customer')
  })

  test('T-NOT-007 a typed name with markup is escaped in the HTML part and printed as typed in the text part, invisible characters and digits of other scripts are dealt with, and the subject holds no name', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const typed = [
      '९८४१२३४५६७',
      'http://evil.com',
      '<b>Bob</b> & Co',
      'Sita\u200BShrestha',
      '\u200B',
    ]
    const scenes = await askAll(shop, typed)

    assert.equal(await runCheck(scenes[4].chatId, 'shop'), 'emailed')
    const { sends } = await dispatched(await shopEvent(shop.id))
    await sendEmail(sends[0])
    const [message] = emails.fake.sent
    assert.deepEqual(chatLinesOf(message.text), [
      '- A guest',
      '- SitaShrestha (guest)',
      '- <b>Bob</b> & Co (guest)',
      '- A guest',
      '- A guest',
    ])
    assert.include(message.html, '&lt;b&gt;Bob&lt;/b&gt; &amp; Co (guest)')
    assert.notInclude(message.html, '<b>Bob</b>')
    assert.equal(message.subject, '5 unread chats in your shop')
    for (const hidden of ['९८४१२३४५६७', 'evil.com', 'Bob', 'Sita']) {
      assert.notInclude(message.subject, hidden)
    }
    // A zero-width space is not in the text part either.
    assert.notInclude(message.text, '\u200B')
  })

  test('T-NOT-007 a shop whose contact address is its owner’s gets one row and one email', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const scene = await askedGuest(shop)
    const addresses = await shopAddresses(shop.id)
    await db.from('shops').where('id', shop.id).update({ contact_email: addresses.ownerEmail })

    assert.equal(await runCheck(scene.chatId, 'shop'), 'emailed')
    const event = await shopEvent(shop.id)
    const { deliveryIds, sends } = await dispatched(event)
    assert.lengthOf(deliveryIds, 1)
    const [row] = await rowsOf(event.event_id)
    assert.equal(row.dedupe_key, `${event.event_id}:chat.messages_waiting.shop:shop-${shop.id}`)
    assert.deepEqual(row.to_address_hash, hashOf(addresses.ownerEmail))
    await sendEmail(sends[0])
    assert.lengthOf(emails.fake.sent, 1)
    assert.equal(emails.fake.sent[0].to, addresses.ownerEmail)
  })

  test('T-NOT-101 a replayed shop event gives the same rows, and a send job run twice sends once', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const scene = await askedGuest(shop)
    assert.equal(await runCheck(scene.chatId, 'shop'), 'emailed')
    const event = await shopEvent(shop.id)
    const { deliveryIds, sends } = await dispatched(event)

    assert.equal(await dispatchKind(event), 'duplicate')
    assert.equal(await dispatchKind(event), 'duplicate')
    assert.lengthOf(await rowsOf(event.event_id), 2)
    for (const send of sends) {
      assert.equal(await sendKind(send), 'sent')
      assert.equal(await sendKind(send), 'not_queued')
    }
    assert.lengthOf(emails.fake.sent, 2)
    // Even after a read, the replay is a quiet duplicate and sends nothing.
    await db
      .from('conversations')
      .where('id', scene.chatId)
      .update({ shop_read_at: db.raw('now()') })
    assert.equal(await dispatchKind(event), 'duplicate')
    assert.lengthOf(emails.fake.sent, 2)
    for (const id of deliveryIds) assert.equal(await statusOf(id), 'sent')
  })
})

// What stops an email that is waiting, for the customer's side and the shop's, and how a test does it.
type Stop = { label: string; stop: (scene: Scene) => Promise<unknown> }

// A block of either side stops the emails of both (chat part C6).
const BLOCKS: Stop[] = [
  { by: 'the shop', column: 'shop_blocked_at' },
  { by: 'the customer', column: 'customer_blocked_at' },
].map(({ by, column }) => ({
  label: `${by} blocks the chat [T-NOT-009]`,
  stop: (scene: Scene) =>
    db
      .from('conversations')
      .where('id', scene.chatId)
      .update({ [column]: db.raw('clock_timestamp()') }),
}))

const CUSTOMER_STOPS: Stop[] = [
  {
    label: 'the customer reads the answer',
    stop: (scene) =>
      db
        .from('conversations')
        .where('id', scene.chatId)
        .update({ customer_read_at: db.raw('last_shop_message_at') }),
  },
  {
    label: 'the customer stops the emails',
    stop: (scene) =>
      db
        .from('conversations')
        .where('id', scene.chatId)
        .update({ customer_emails_stopped_at: db.raw('now()') }),
  },
  ...BLOCKS,
  { label: 'chat is switched off', stop: () => setSetting('chat_enabled', false) },
  { label: 'the shop is suspended', stop: (scene) => setShopStatus(scene.shop.id, 'suspended') },
  {
    label: 'a newer claim has replaced it, by one microsecond',
    stop: (scene) =>
      db
        .from('conversations')
        .where('id', scene.chatId)
        .update({ customer_emailed_at: db.raw(`customer_emailed_at + interval '1 microsecond'`) }),
  },
]

const SHOP_STOPS: Stop[] = [
  {
    label: 'the shop reads the chat',
    stop: (scene) =>
      db
        .from('conversations')
        .where('id', scene.chatId)
        .update({ shop_read_at: db.raw('last_customer_message_at') }),
  },
  {
    label: 'the shop stops its chat emails',
    stop: (scene) =>
      db
        .from('shop_chat_emails')
        .where('shop_id', scene.shop.id)
        .update({ stopped_at: db.raw('now()') }),
  },
  ...BLOCKS,
  { label: 'chat is switched off', stop: () => setSetting('chat_enabled', false) },
  { label: 'the shop is suspended', stop: (scene) => setShopStatus(scene.shop.id, 'suspended') },
  {
    label: 'a newer claim has replaced it, by one microsecond',
    stop: (scene) =>
      db
        .from('shop_chat_emails')
        .where('shop_id', scene.shop.id)
        .update({ emailed_at: db.raw(`emailed_at + interval '1 microsecond'`) }),
  },
]

test.group('T-NOT-007 an email that no longer waits is not sent', (group) => {
  let emails: ReturnType<typeof captureEmails>
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
    emails = captureEmails()
    return () => emails.restore()
  })

  // A claimed customer email, and a claimed shop email, with the scene that made each.
  async function claimedReply(assert: Assert) {
    const scene = await answeredGuest()
    assert.equal(await runCheck(scene.chatId), 'emailed')
    return { scene, event: await replyEvent(scene.chatId) }
  }

  async function claimedShop(assert: Assert) {
    const shop = await activeShop()
    const scene = await askedGuest(shop)
    assert.equal(await runCheck(scene.chatId, 'shop'), 'emailed')
    return { scene, event: await shopEvent(shop.id) }
  }

  test('T-NOT-007 {side}: {label} before the dispatch gives no row, no job and no warning')
    .with([
      ...CUSTOMER_STOPS.map((stop) => ({ side: 'customer', ...stop })),
      ...SHOP_STOPS.map((stop) => ({ side: 'shop', ...stop })),
    ])
    .run(async ({ assert }, { side, stop }) => {
      const { scene, event } =
        side === 'customer' ? await claimedReply(assert) : await claimedShop(assert)
      await stop(scene)

      const outcomes: unknown[] = []
      const lines = await captureLogs(async () => {
        outcomes.push(await dispatchNotification(event))
      })
      assert.deepEqual(outcomes, [{ kind: 'dropped', reason: 'not_waiting' }])
      assert.lengthOf(warningsOf(lines), 0)
      assert.lengthOf(await rowsOf(event.event_id), 0)
      const sendJobs = await queued<Send>('notifications.send_email')
      assert.lengthOf(sendJobs, 0)
      assert.lengthOf(emails.fake.sent, 0)
    })

  test('T-NOT-007 {side}: {label} before the send fails the row as superseded and sends nothing')
    .with([
      ...CUSTOMER_STOPS.map((stop) => ({ side: 'customer', ...stop })),
      ...SHOP_STOPS.map((stop) => ({ side: 'shop', ...stop })),
    ])
    .run(async ({ assert }, { side, stop }) => {
      const { scene, event } =
        side === 'customer' ? await claimedReply(assert) : await claimedShop(assert)
      const { deliveryIds, sends } = await dispatched(event)
      await stop(scene)

      for (const [index, send] of sends.entries()) {
        assert.deepEqual(await sendEmail(send), { kind: 'failed', reason: 'superseded' })
        const row = await deliveryOf(deliveryIds[index])
        assert.include(row, { status: 'failed', attempts: 1, last_error: 'superseded' })
        // Nothing sends a failed row again.
        assert.equal(await sendKind(send), 'not_queued')
      }
      assert.lengthOf(emails.fake.sent, 0)
    })

  test(
    'T-NOT-007 {side}: {label} between two attempts fails the second as superseded, and keeps the transport error'
  )
    .with([
      ...CUSTOMER_STOPS.map((stop) => ({ side: 'customer', ...stop })),
      ...SHOP_STOPS.map((stop) => ({ side: 'shop', ...stop })),
    ])
    .run(async ({ assert }, { side, stop }) => {
      const { scene, event } =
        side === 'customer' ? await claimedReply(assert) : await claimedShop(assert)
      const { deliveryIds, sends } = await dispatched(event)
      // The first attempt of the first row finds the mail server down and is to be retried.
      emails.fake.failNext('retryable')
      await assert.rejects(() => sendEmail(sends[0]))
      assert.include(await deliveryOf(deliveryIds[0]), { status: 'queued', attempts: 1 })
      await stop(scene)

      assert.deepEqual(await sendEmail(sends[0]), { kind: 'failed', reason: 'superseded' })
      const row = await deliveryOf(deliveryIds[0])
      assert.include(row, { status: 'failed', attempts: 2, last_error: 'timeout; superseded' })
      assert.lengthOf(emails.fake.sent, 0)
    })

  test('T-NOT-007 a newer claim leaves only its own email: the older one fails as superseded', async ({
    assert,
  }) => {
    const scene = await answeredGuest()
    assert.equal(await runCheck(scene.chatId), 'emailed')
    const older = await replyEvent(scene.chatId)
    const { sends: olderSends } = await dispatched(older)
    // An outage: the older email waits in the queue while the next claim is made and dispatched.
    assert.equal(await nextEmail(scene), 'emailed')
    const events = await replyEvents(scene.chatId)
    const newer = events[1]
    assert.notEqual(newer.claimed_at, older.claimed_at)
    const { sends: newerSends } = await dispatched(newer)

    assert.deepEqual(await sendEmail(olderSends[0]), { kind: 'failed', reason: 'superseded' })
    assert.equal(await sendKind(newerSends[0]), 'sent')
    assert.lengthOf(emails.fake.sent, 1)
  })

  test('T-NOT-007 an email whose open link has expired by the time of the send fails as superseded, and one whose link still has a day goes', async ({
    assert,
  }) => {
    // The claim is moved back in time and the event is made to carry the stored time, as a redrive
    // of the dead-letter queue would send it after days: 8 days is past the link's 7, 6 is not.
    for (const [days, expired] of [
      [8, true],
      [6, false],
    ] as const) {
      const scene = await answeredGuest()
      assert.equal(await runCheck(scene.chatId), 'emailed')
      const event = await replyEvent(scene.chatId)
      const moved = await db.rawQuery(
        `UPDATE conversations SET customer_emailed_at = customer_emailed_at - make_interval(days => ?)
          WHERE id = ?
      RETURNING to_char(customer_emailed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS claimed_at`,
        [days, scene.chatId]
      )
      const old: ReplyEvent = { ...event, claimed_at: moved.rows[0].claimed_at as string }
      const { deliveryIds, sends } = await dispatched(old)

      if (expired) {
        assert.deepEqual(await sendEmail(sends[0]), { kind: 'failed', reason: 'superseded' })
        assert.equal(await lastErrorOf(deliveryIds[0]), 'superseded')
        assert.lengthOf(emails.fake.sent, 0)
      } else {
        assert.equal(await sendKind(sends[0]), 'sent')
        assert.lengthOf(emails.fake.sent, 1)
        // The link is alive, for the day that is left.
        const open = verifyChatLink(
          chatLinkKey(),
          tokenIn(emails.fake.sent[0].text, OPEN_LINK),
          new Date()
        )
        assert.equal(open?.conversationId, scene.chatId)
      }
    }
  })

  test('T-NOT-007 a delivery row of the shop’s email that names another shop is a bug: InvariantViolation and nothing sent', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const other = await activeShop()
    const scene = await askedGuest(shop)
    assert.equal(await runCheck(scene.chatId, 'shop'), 'emailed')
    const event = await shopEvent(shop.id)
    const { deliveryIds, sends } = await dispatched(event)
    const rows = await rowsOf(event.event_id)
    const contactRow = rows.find((row) => row.shop_id === shop.id)!
    await db
      .from('notification_deliveries')
      .where('id', contactRow.id)
      .update({ shop_id: other.id })

    await assert.rejects(
      () => sendEmail(sends[deliveryIds.indexOf(contactRow.id as string)]),
      InvariantViolation
    )
    assert.lengthOf(emails.fake.sent, 0)
  })

  test('T-NOT-007 a conversation that is gone between the dispatch and the send gives recipient_unreachable and sends nothing', async ({
    assert,
  }) => {
    const scene = await answeredGuest()
    assert.equal(await runCheck(scene.chatId), 'emailed')
    const { deliveryIds, sends } = await dispatched(await replyEvent(scene.chatId))
    await db.from('conversations').where('id', scene.chatId).delete()

    assert.deepEqual(await sendEmail(sends[0]), { kind: 'failed', reason: 'recipient_unreachable' })
    assert.equal(await lastErrorOf(deliveryIds[0]), 'recipient_unreachable')
    assert.lengthOf(emails.fake.sent, 0)
  })

  test('T-NOT-007 a shop that is gone between the dispatch and the send gives recipient_unreachable and sends nothing', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const scene = await askedGuest(shop)
    assert.equal(await runCheck(scene.chatId, 'shop'), 'emailed')
    const { deliveryIds, sends } = await dispatched(await shopEvent(shop.id))
    // A shop row cannot be deleted, so the job names a shop that has no row: what a gone shop reads as.
    const send = sends[0]
    if (send.event !== 'chat.messages_waiting') throw new Error('not the shop email')

    assert.deepEqual(await sendEmail({ ...send, shop_id: randomUUID() }), {
      kind: 'failed',
      reason: 'recipient_unreachable',
    })
    assert.equal(await lastErrorOf(deliveryIds[0]), 'recipient_unreachable')
    assert.lengthOf(emails.fake.sent, 0)
  })

  test('T-NOT-007 a conversation that is gone gives no row and a warning of IDs only, and so does a shop', async ({
    assert,
  }) => {
    const unknownChat: ReplyEvent = {
      event: 'chat.reply_waiting',
      event_id: randomUUID(),
      conversation_id: randomUUID(),
      claimed_at: '2026-12-20T10:00:00.123456Z',
      last: false,
      request_id: 'request-gone',
      causation_id: null,
    }
    const unknownShop: ShopEvent = {
      event: 'chat.messages_waiting',
      event_id: randomUUID(),
      shop_id: randomUUID(),
      claimed_at: '2026-12-20T10:00:00.123456Z',
      request_id: 'request-gone',
      causation_id: null,
    }
    const outcomes: unknown[] = []
    const lines = await captureLogs(async () => {
      outcomes.push(await dispatchNotification(unknownChat))
      outcomes.push(await dispatchNotification(unknownShop))
    })
    assert.deepEqual(outcomes, [
      { kind: 'dropped', reason: 'chat_missing' },
      { kind: 'dropped', reason: 'chat_missing' },
    ])
    const warnings = warningsOf(lines)
    assert.lengthOf(warnings, 2)
    assert.include(warnings[0].fields, {
      queue: 'notifications.dispatch',
      conversation_id: unknownChat.conversation_id,
      event_id: unknownChat.event_id,
      reason: 'chat_missing',
      request_id: 'request-gone',
    })
    assert.include(warnings[1].fields, {
      queue: 'notifications.dispatch',
      shop_id: unknownShop.shop_id,
      event_id: unknownShop.event_id,
      reason: 'chat_missing',
    })
    assert.lengthOf(await rowsOf(unknownChat.event_id), 0)
    assert.lengthOf(await rowsOf(unknownShop.event_id), 0)
    assert.lengthOf(await queued<Send>('notifications.send_email'), 0)
  })

  test('T-NOT-007 an account that may not sign in has nobody to write to: at the send the row fails as recipient_unreachable, and at dispatch no row and a warning of IDs only', async ({
    assert,
  }) => {
    // Suspended after the dispatch: the row exists, and the send finds nobody to write to.
    const early = await UserFactory.create()
    const earlyScene = await answeredAccount(early)
    assert.equal(await runCheck(earlyScene.chatId), 'emailed')
    const { deliveryIds, sends } = await dispatched(await replyEvent(earlyScene.chatId))
    await db.from('users').where('id', early.id).update({ status: 'suspended' })
    assert.deepEqual(await sendEmail(sends[0]), { kind: 'failed', reason: 'recipient_unreachable' })
    assert.equal(await lastErrorOf(deliveryIds[0]), 'recipient_unreachable')
    assert.lengthOf(emails.fake.sent, 0)

    // Suspended after the claim and before the dispatch: no row, one warning.
    const late = await UserFactory.create()
    const lateScene = await answeredAccount(late)
    assert.equal(await runCheck(lateScene.chatId), 'emailed')
    const event = await replyEvent(lateScene.chatId)
    await db.from('users').where('id', late.id).update({ status: 'suspended' })
    const outcomes: unknown[] = []
    const lines = await captureLogs(async () => {
      outcomes.push(await dispatchNotification(event))
    })
    assert.deepEqual(outcomes, [{ kind: 'dropped', reason: 'recipient_unreachable' }])
    const warnings = warningsOf(lines)
    assert.lengthOf(warnings, 1)
    assert.include(warnings[0].fields, {
      conversation_id: lateScene.chatId,
      event_id: event.event_id,
      reason: 'recipient_unreachable',
    })
    assert.notInclude(writtenAs(lines), late.email)
    assert.lengthOf(await rowsOf(event.event_id), 0)
  })
})

test.group('T-NOT-007 a chat that moves into an account, and an address that changes', (group) => {
  let emails: ReturnType<typeof captureEmails>
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
    emails = captureEmails()
    return () => emails.restore()
  })

  test('T-NOT-007 a chat that moves into an account between the check and the dispatch gives one email, to the same address, to the account', async ({
    assert,
  }) => {
    const user = await UserFactory.create()
    const scene = await answeredGuest({ guest_email: user.email })
    assert.equal(await runCheck(scene.chatId), 'emailed')
    const event = await replyEvent(scene.chatId)
    assert.deepEqual(await adoptGuestConversations(user.id), { moved: 1 })

    const { deliveryIds, sends } = await dispatched(event)
    const row = await deliveryOf(deliveryIds[0])
    assert.equal(row.recipient_user_id, user.id)
    assert.deepEqual(row.to_address_hash, hashOf(user.email))
    assert.equal(await sendKind(sends[0]), 'sent')
    assert.lengthOf(emails.fake.sent, 1)
    const [message] = emails.fake.sent
    assert.equal(message.to, user.email)
    for (const part of [message.text, message.html]) {
      assert.notInclude(part, 'whoever has it')
      assert.notInclude(part, NOT_YOURS)
    }
  })

  test('T-NOT-007 a chat that moves into an account between the dispatch and the send gives one email, to the same address, and a replay adds no second row', async ({
    assert,
  }) => {
    const user = await UserFactory.create()
    const scene = await answeredGuest({ guest_email: user.email })
    assert.equal(await runCheck(scene.chatId), 'emailed')
    const event = await replyEvent(scene.chatId)
    const { deliveryIds, sends } = await dispatched(event)
    // The row was made for a guest: it names no user.
    assert.isNull(await userOfRow(deliveryIds[0]))
    assert.deepEqual(await adoptGuestConversations(user.id), { moved: 1 })

    assert.equal(await sendKind(sends[0]), 'sent')
    assert.lengthOf(emails.fake.sent, 1)
    assert.equal(emails.fake.sent[0].to, user.email)
    for (const part of [emails.fake.sent[0].text, emails.fake.sent[0].html]) {
      assert.notInclude(part, 'whoever has it')
    }
    // The key says `customer` whoever it is, so the replay finds the row and adds none.
    assert.equal(await dispatchKind(event), 'duplicate')
    assert.lengthOf(await rowsOf(event.event_id), 1)
    assert.lengthOf(emails.fake.sent, 1)
  })

  test('T-NOT-007 an account whose email changed after the dispatch gives address_changed and sends nothing', async ({
    assert,
  }) => {
    const user = await UserFactory.create()
    const scene = await answeredAccount(user)
    assert.equal(await runCheck(scene.chatId), 'emailed')
    const { deliveryIds, sends } = await dispatched(await replyEvent(scene.chatId))
    await db
      .from('users')
      .where('id', user.id)
      .update({ email: `moved-${randomUUID()}@example.com` })

    assert.deepEqual(await sendEmail(sends[0]), { kind: 'failed', reason: 'address_changed' })
    assert.equal(await lastErrorOf(deliveryIds[0]), 'address_changed')
    assert.lengthOf(emails.fake.sent, 0)
  })

  test('T-NOT-007 a row whose hashed address is not the chat’s fails as address_changed', async ({
    assert,
  }) => {
    const scene = await answeredGuest()
    assert.equal(await runCheck(scene.chatId), 'emailed')
    const { deliveryIds, sends } = await dispatched(await replyEvent(scene.chatId))
    await db
      .from('notification_deliveries')
      .where('id', deliveryIds[0])
      .update({ to_address_hash: hashOf('another@example.com') })

    assert.deepEqual(await sendEmail(sends[0]), { kind: 'failed', reason: 'address_changed' })
    assert.lengthOf(emails.fake.sent, 0)
  })
})

test.group('T-NOT-101 a replayed event and a job run twice send once', (group) => {
  let emails: ReturnType<typeof captureEmails>
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
    emails = captureEmails()
    return () => emails.restore()
  })

  test('T-NOT-101 the customer’s event dispatched three times gives one row, and its send job run three times sends one email', async ({
    assert,
  }) => {
    const scene = await answeredGuest()
    assert.equal(await runCheck(scene.chatId), 'emailed')
    const event = await replyEvent(scene.chatId)
    const first = await dispatchNotification(event)
    const second = await dispatchNotification(event)
    const third = await dispatchNotification(event)
    assert.equal(first.kind, 'queued')
    assert.deepEqual([second.kind, third.kind], ['duplicate', 'duplicate'])
    assert.lengthOf(await rowsOf(event.event_id), 1)

    const [send] = await sendJobsOf(first.kind === 'queued' ? first.deliveryIds : [])
    assert.equal(await sendKind(send), 'sent')
    assert.equal(await sendKind(send), 'not_queued')
    assert.equal(await sendKind(send), 'not_queued')
    assert.equal(await dispatchKind(event), 'duplicate')
    assert.lengthOf(emails.fake.sent, 1)
  })
})

test.group(
  'T-NOT-007 no job and no log line holds an address, a name, a title or a token',
  (group) => {
    let emails: ReturnType<typeof captureEmails>
    group.setup(async () => {
      await useJobBoss()
    })
    group.each.setup(async () => {
      await setSetting('chat_enabled', true)
      emails = captureEmails()
      return () => emails.restore()
    })

    test('T-NOT-007 the two emails, their dispatch, a retry and their send leave no secret in a log line, a job or a row', async ({
      assert,
    }) => {
      const shop = await activeShop()
      const product = await listed(shop, { title: 'Linen kurta' })
      const scene = await answeredGuest({ guest_name: TYPED_NAME }, shop)
      await addCard(scene, { productId: product.productId })
      const asker = await askedGuest(shop, { guest_name: 'Zed Typed' })
      const addresses = await shopAddresses(shop.id)

      const lines = await captureLogs(async () => {
        assert.equal(await runCheck(scene.chatId, 'customer'), 'emailed')
        assert.equal(await runCheck(asker.chatId, 'shop'), 'emailed')
        const reply = await dispatched(await replyEvent(scene.chatId))
        const toShop = await dispatched(await shopEvent(shop.id))
        emails.fake.failNext('retryable')
        await sendEmail(reply.sends[0]).catch(() => undefined)
        await sendEmail(reply.sends[0])
        for (const send of toShop.sends) await sendEmail(send)
      })
      assert.lengthOf(emails.fake.sent, 3)
      const tokens = emails.fake.sent.flatMap((message) =>
        [message.text.match(OPEN_LINK)?.[1], message.text.match(STOP_LINK)?.[1]].filter(
          (token): token is string => token !== undefined
        )
      )
      assert.lengthOf(tokens, 4)

      const secrets = [
        scene.email,
        asker.email,
        addresses.ownerEmail,
        addresses.contactEmail,
        TYPED_NAME,
        'Zed Typed',
        'Linen kurta',
        CUSTOMER_TEXT,
        SHOP_TEXT,
        ...tokens,
        ...emails.fake.sent.map((message) => message.listUnsubscribe ?? ''),
      ].filter((secret) => secret !== '')
      const output = writtenAs(lines)
      const jobs = JSON.stringify([
        await queued('notifications.dispatch'),
        await queued('notifications.send_email'),
        await db.from('notification_deliveries').select('last_error', 'dedupe_key', 'template'),
      ])
      for (const secret of secrets) {
        assert.notInclude(output, secret)
        assert.notInclude(JSON.stringify(lines), secret)
        assert.notInclude(jobs, secret)
      }
    })
  }
)
