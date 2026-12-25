import logger from '@adonisjs/core/services/logger'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { hmacKeys } from '#config/crypto'
import { InvariantViolation } from '#exceptions/programming_errors'
import { accountEmail, tokenEmail, type UserTokenPurpose } from '#modules/identity/queries'
import { chatCodeEmail, messagesWaitingEmail, replyWaitingEmail } from '#modules/messaging/queries'
import {
  orderRecipient,
  shipmentEventEmail,
  orderText,
  parcelText,
  shopOrderCustomer,
  shopOrderRecipient,
} from '#modules/orders/queries'
import { keyedHash } from '#modules/platform/crypto/keyed_hash'
import { sendJob, type JobEnvelope, type JobPayloads } from '#modules/platform/jobs'
import { orderSmsEnabled } from '#modules/platform/settings'
import { jobTx } from '#modules/platform/tx'
import { shopContact, type ShopContact } from '#modules/shops/queries'
import {
  shipmentTemplateOf,
  type EmailTemplate,
} from '#modules/notifications/domain/email_templates'
import {
  ORDER_PLACED_TEXT_TEMPLATE,
  SHIPPED_TEXT_TEMPLATE,
  shipmentTextOf,
  tooOldToText,
} from '#modules/notifications/domain/order_text_rules'
import type {
  AccountNotice,
  ChatCodeIssued,
  ChatMessagesWaiting,
  ChatReplyWaiting,
  CodCollected,
  OrderNotice,
  OrderPlaced,
  ShipmentUpdated,
  ShopOrderAccepted,
  ShopOrderCancelled,
  ShopOrderCodReminder,
  ShopOrderCustomerCancelled,
  ShopOrderCancellationRequested,
  ShopOrderParcelNotice,
  ShopOrderCancellationDeclined,
  ShopOrderPlaced,
  ShopOrderItemsRejected,
  ShopOrderRejected,
  TextEvent,
  UserTokenIssued,
} from '#modules/notifications/events'

/*
 * `notifications.dispatch` (docs/03 §9, docs/04a §14.3; M1 part 1b): turns
 * one event into one `notification_deliveries` row per recipient and one
 * `notifications.send_email` job per new row, in one `jobTx`, so the job
 * exists only if its row does (ADR-0010). The row's `dedupe_key` is
 * `<event id>:<template>:<recipient id>` and unique: a replayed event
 * inserts nothing (`ON CONFLICT DO NOTHING`), so it queues no second job
 * and sends no second email (T-NOT-101).
 *
 * `user_token.issued`: the event ID is the token's row ID, the recipient
 * the token's user, and the template follows the token's purpose. The row
 * keeps only the keyed hash of the address (`HMAC_KEY_NOTIFY_ADDRESS`). An
 * event whose row exists is a replay and completes quietly, even after its
 * token was used. Otherwise a token that can no longer be redeemed
 * (replaced by a newer one, consumed, expired, or its user suspended) gets
 * no row: there is nothing to send, so the job completes with a warning,
 * as a permanent outcome does (docs/03 §10.4).
 *
 * `chat_code.issued` (chat part C3, template `chat.code`): the event ID is the `chat_email_codes`
 * row's ID and the one recipient the address the code was asked for, a guest's, with no user and
 * no shop in the row, so the key's recipient part is the word `guest`. The decision to send is
 * made here and not by the request, whose answer must not depend on it (docs/07 §3.8 "One
 * answer"): no row, and so no email, when no conversation without an account has that address,
 * which keeps codes from going to addresses that were never used in a chat here (a stranger who
 * first starts a chat under an address can still have up to 10 codes a day sent to it, docs/07
 * §3.8 "Residuals"), and none when the code no longer works (used, replaced, expired, out of
 * tries); each completes the job with a warning, as a token that can no longer be redeemed does.
 * A replay of an event whose row exists is quiet, whatever has happened to the code since.
 *
 * Chat's two reply emails (06 §13.8 "Reply emails"; 07 §3.8 "Chat's emailed links"; chat part
 * C4), sent by `messaging.message_waiting` in the transaction that claimed them. Each is asked
 * again here whether it is still waiting (`replyWaitingEmail`, `messagesWaitingEmail`: a message
 * newer than the side's read time alone, the emails not stopped, chat on, the shop `active` and
 * the event's `claimed_at` still the stored one), and one that is not is dropped as `not_waiting`
 * with no row and no warning:
 * - `chat.reply_waiting`, template `chat.reply_waiting.customer`: the event ID is the event's own
 *   and the one recipient the conversation's customer, an account (the row names the user) or a
 *   guest at the address they typed (the row names no user and no shop). The key's recipient part
 *   is the word `customer` whoever it is, so a replay after the chat has moved into an account adds
 *   no second row. A conversation that is gone (`chat_missing`) and one with nobody to write to, an
 *   account that may not sign in (`recipient_unreachable`), give no row, with a warning of IDs.
 *   The event's `last` is not stored: the send job carries it (the row holds no personal data).
 * - `chat.messages_waiting`, template `chat.messages_waiting.shop`: the event's own ID, and the
 *   rows of `dispatchToShop`, to the shop's owner and contact address as the "new order" email. A
 *   shop that is gone is `chat_missing`.
 *
 * The account notices, which carry no token: `user.signup_attempted` (M1
 * part 2a), whose template is `identity.account_exists`,
 * `user.password_changed` and `user.sessions_revoked` (M1 part 4), whose
 * templates are `identity.password_changed` and
 * `identity.sessions_revoked`, `user.mfa_enabled` (M1 part 5), whose
 * template is `identity.mfa_enabled`, and `user.deletion_requested` (M1
 * part 6a), whose template is `identity.deletion_requested`. The event ID
 * is the one the sender
 * gave it, and the recipient the account. An account that no longer exists or
 * was anonymised meanwhile gets no row, with a warning.
 *
 * The order emails (01 AC-FR-NOT-002-1, AC-FR-NOT-002-2, AC-FR-NOT-002-3; 05
 * §4.3 step 9, §4.7; R1-S part 4f-iii), sent by `placeOrder` in its
 * transaction, so no email exists for an order that rolled back:
 * - `order.placed`, template `order.placed.customer`: the event ID is the
 *   order's ID and the one recipient the customer. A signed-in order's row
 *   names the user; a guest's names no user and no shop. The address is the
 *   order's `customer_email_snapshot`, the email the order keeps (the account's
 *   at placement, or the one the guest gave). A guest who gave none, and an
 *   order whose snapshot is gone, get no row, with a warning: the order is
 *   still placed. The key's recipient part is the customer's ID, or the word
 *   `guest`.
 * - The text of `order.placed` (01 FR-NOT-004), template `order.placed.sms`,
 *   beside the email and in a transaction of its own after it, so nothing about
 *   the text can cost the customer the email, only while `order_sms_enabled` is
 *   on: a row with `channel` `sms`, the keyed hash of
 *   the recipient's number in E.164 and a `notifications.send_sms` job with IDs
 *   only. The key is as the email's, with the text's template. No row for an
 *   order whose phone is gone (`no_address`) or that is more than 2 hours old
 *   (`too_late`), so turning the switch on never texts old orders from a replay.
 *   With the switch off nothing differs from the email alone.
 * - `shop_order.placed`, template `shop_order.placed.shop`: the event ID is the
 *   shop order's ID, and the recipients are the shop's owner (their account's
 *   address) and the shop's contact address (`shops.contact_email`, the row's
 *   `shop_id` names the shop). When both addresses are the same, compared
 *   lower-cased, only the contact row exists, so one event never emails one
 *   address twice: that row is checked against `contact_email`, not the owner's
 *   account, when it is sent, so an owner who changes their account email
 *   before then does not cost the shop its new-order email (a changed contact
 *   address still fails it with `address_changed`, as any row whose address
 *   changed). A replay after the two addresses diverge adds no owner row for an
 *   address the contact row already holds. The key's recipient part is the
 *   owner's ID, or `shop-` and the shop's ID.
 * - `shop_order.accepted` and `shop_order.rejected` (R1-S part 6b-i), sent by
 *   `acceptShopOrder` and `rejectShopOrder` in their transactions, templates
 *   `shop_order.accepted.customer` and `shop_order.rejected.customer` (01
 *   AC-FR-NOT-002-1): the event ID is the shop order's ID and the one recipient the
 *   order's customer, at the order's `customer_email_snapshot`, as for `order.placed`
 *   (a guest who gave none gets no row, with a warning). The key's recipient part is
 *   the customer's ID, or the word `guest`. A shop order that is accepted and then
 *   rejected (a late rejection, 05 §6.1) has both templates; `send_email` fails the
 *   "accepted" row of a shop order rejected meanwhile as `superseded`.
 * - `shop_order.items_rejected`, sent by a `rejectShopOrder` that keeps some units, template
 *   `shop_order.items_rejected.customer`: as the two above, but the event ID is the
 *   `order_events` row's, so each such rejection of a shop order has its own email.
 * - `shop_order.cancelled` and `payment.cod_collected` (R1-S part 6d-iii), sent by the
 *   return to origin and by `recordCodCollection` `collected`, templates
 *   `shop_order.cancelled.customer` and `payment.cod_collected.customer`: as the two
 *   above, once per shop order.
 * - `shipment.updated` (R1-S part 6d-iii), sent by `recordFulfillmentEvent` and by the
 *   courier job for a step the customer is told of: the template follows from the
 *   `shipment_events` row (`shipmentTemplateOf`), the event ID is that row's ID, the
 *   recipient the order's customer as above. A row of a step with no email gives no row
 *   (`no_template`).
 * - The text of `shipment.updated` (01 FR-NOT-004), after the email and in a
 *   transaction of its own, as for `order.placed` and whatever became of the
 *   email, only while `order_sms_enabled` is on. The template follows from the
 *   row (`shipmentTextOf`): `shipment.shipped.sms`, keyed by the shipment, so
 *   one parcel is said to be on its way once, and `shipment.delivery_failed.sms`,
 *   keyed by the row, so each failed attempt has its own. No row for a phone
 *   that is gone (`no_address`) or a step recorded more than 2 hours ago
 *   (`too_late`).
 * An order or shop order that does not exist gets no row, with a warning, as a
 * missing token does. Log lines carry IDs only, never the address or its hash
 * (docs/09 §7.2).
 */

// The template of each token purpose.
export const TOKEN_EMAIL_TEMPLATES: Record<UserTokenPurpose, EmailTemplate> = {
  email_verification: 'identity.email_verification',
  password_reset: 'identity.password_reset',
  mfa_enrollment: 'identity.mfa_enrollment',
}

// The template of each account notice.
export const ACCOUNT_NOTICE_TEMPLATES: Record<AccountNotice['event'], EmailTemplate> = {
  'user.signup_attempted': 'identity.account_exists',
  'user.password_changed': 'identity.password_changed',
  'user.sessions_revoked': 'identity.sessions_revoked',
  'user.mfa_enabled': 'identity.mfa_enabled',
  'user.deletion_requested': 'identity.deletion_requested',
}

// Whether an event from the queue is an account notice (a payload is not checked by the compiler).
export const isAccountNotice = <T extends { event: string }>(
  payload: T
): payload is Extract<T, AccountNotice> => Object.hasOwn(ACCOUNT_NOTICE_TEMPLATES, payload.event)

/*
 * `queued`: one row for most events, the rows of every recipient for a shop
 * order (`deliveryIds`, in the order they were made; `deliveryId` is the first).
 */
export type DispatchOutcome =
  | { kind: 'queued'; deliveryId: string; deliveryIds: string[] }
  | { kind: 'duplicate' }
  | {
      kind: 'dropped'
      reason:
        | 'token_missing'
        | 'token_not_usable'
        | 'no_guest_chat'
        | 'chat_missing'
        | 'not_waiting'
        | 'recipient_missing'
        | 'recipient_unreachable'
        | 'order_missing'
        | 'no_address'
        | 'no_template'
    }

type DispatchPayload = JobPayloads['notifications.dispatch'] & JobEnvelope

export async function dispatchNotification(payload: DispatchPayload): Promise<DispatchOutcome> {
  if (payload.event === 'user_token.issued') return dispatchTokenEmail(payload)
  if (payload.event === 'chat_code.issued') return dispatchChatCode(payload)
  if (payload.event === 'chat.reply_waiting') return dispatchChatReply(payload)
  if (payload.event === 'chat.messages_waiting') return dispatchChatMessages(payload)
  if (isAccountNotice(payload)) return dispatchAccountNotice(payload)
  if (payload.event === 'order.placed') return dispatchOrderPlaced(payload)
  if (payload.event === 'shop_order.placed') return dispatchShopOrderPlaced(payload)
  if (
    payload.event === 'shop_order.accepted' ||
    payload.event === 'shop_order.rejected' ||
    payload.event === 'shop_order.items_rejected' ||
    payload.event === 'shop_order.cancelled' ||
    payload.event === 'shop_order.cancellation_declined' ||
    payload.event === 'payment.cod_collected'
  ) {
    return dispatchShopOrderCustomerNotice(payload)
  }
  if (
    payload.event === 'shop_order.customer_cancelled' ||
    payload.event === 'shop_order.cancellation_requested'
  ) {
    return dispatchShopOrderCancellation(payload)
  }
  if (
    payload.event === 'shop_order.booking_failed' ||
    payload.event === 'shop_order.parcel_returned'
  ) {
    return dispatchParcelNotice(payload)
  }
  if (payload.event === 'shipment.updated') return dispatchShipmentNotice(payload)
  if (payload.event === 'shop_order.cod_outcome_reminder') {
    return dispatchShopOrderCodReminder(payload)
  }
  // A payload from the queue is not checked by the compiler.
  throw new InvariantViolation('notifications.dispatch got an event it has no template for')
}

// The warning of an event that gives no email; IDs only (docs/09 §7.2).
function notDispatched(ids: Record<string, string>, reason: string, requestId: string | null) {
  logger.warn(
    {
      event: 'notifications.email_not_sent',
      queue: 'notifications.dispatch',
      ...ids,
      reason,
      request_id: requestId,
    },
    'email not dispatched'
  )
}

// Whether the delivery row of `dedupeKey` was made for `email` (its address hash) and has not
// failed: a row that failed never reached that address, so it is no reason to skip another.
async function rowHoldsAddress(trx: TransactionClientContract, dedupeKey: string, email: string) {
  const existing = await trx
    .from('notification_deliveries')
    .where('dedupe_key', dedupeKey)
    .where('to_address_hash', keyedHash(hmacKeys.notifyAddress.release(), email))
    .whereNot('status', 'failed')
    .select('id')
    .first()
  return Boolean(existing)
}

// A row's existing delivery: a replay of an event already dispatched is quiet.
async function alreadyDispatched(trx: TransactionClientContract, dedupeKey: string) {
  const existing = await trx
    .from('notification_deliveries')
    .where('dedupe_key', dedupeKey)
    .select('id')
    .first()
  return Boolean(existing)
}

/*
 * The delivery row, or null when a row with the key exists already: a replay,
 * or a concurrent one that inserted it first. A user recipient has `userId`,
 * a shop's contact address `shopId`, and a guest neither.
 */
async function insertDelivery(
  trx: TransactionClientContract,
  values: {
    dedupeKey: string
    template: EmailTemplate
    userId: string | null
    shopId?: string
    email: string
  }
) {
  // `ON CONFLICT (dedupe_key) DO NOTHING`: a replayed event inserts nothing.
  const inserted = (await trx
    .table('notification_deliveries')
    .insert({
      dedupe_key: values.dedupeKey,
      channel: 'email',
      template: values.template,
      recipient_user_id: values.userId,
      shop_id: values.shopId ?? null,
      to_address_hash: keyedHash(hmacKeys.notifyAddress.release(), values.email),
    })
    .onConflict('dedupe_key')
    .ignore()
    .returning('id')) as { id: string }[]
  const row: { id: string } | undefined = inserted[0]
  return row ?? null
}

function dispatchTokenEmail(payload: UserTokenIssued & JobEnvelope): Promise<DispatchOutcome> {
  const ids = { user_token_id: payload.user_token_id }
  return jobTx(async (trx) => {
    const token = await tokenEmail(payload.user_token_id, { client: trx })
    if (!token) {
      notDispatched(ids, 'token_missing', payload.request_id)
      return { kind: 'dropped', reason: 'token_missing' } as const
    }
    const template = TOKEN_EMAIL_TEMPLATES[token.purpose]
    const dedupeKey = `${token.id}:${template}:${token.userId}`

    // A replay of an event already dispatched is quiet, even once its token is spent.
    if (await alreadyDispatched(trx, dedupeKey)) return { kind: 'duplicate' } as const
    if (!token.usable) {
      notDispatched(ids, 'token_not_usable', payload.request_id)
      return { kind: 'dropped', reason: 'token_not_usable' } as const
    }

    const row = await insertDelivery(trx, {
      dedupeKey,
      template,
      userId: token.userId,
      email: token.email,
    })
    if (!row) return { kind: 'duplicate' } as const

    const jobId = await sendJob(trx, 'notifications.send_email', {
      delivery_id: row.id,
      event: payload.event,
      user_token_id: payload.user_token_id,
      token_enc: payload.token_enc,
      request_id: payload.request_id,
      // The cause of the send is the event; its ID is the token's (docs/03 §10.8).
      causation_id: payload.user_token_id,
    })
    // A standard queue never refuses a send; a null ID would lose the email.
    if (!jobId) throw new InvariantViolation('notifications.send_email refused the delivery job')
    return { kind: 'queued', deliveryId: row.id, deliveryIds: [row.id] } as const
  })
}

function dispatchChatCode(payload: ChatCodeIssued & JobEnvelope): Promise<DispatchOutcome> {
  const ids = { chat_email_code_id: payload.chat_email_code_id }
  const template: EmailTemplate = 'chat.code'
  return jobTx(async (trx) => {
    // Made from the event's own ID, so a replay is quiet whatever has happened to the code since,
    // its row gone with its browser's too.
    const dedupeKey = `${payload.chat_email_code_id}:${template}:guest`
    if (await alreadyDispatched(trx, dedupeKey)) return { kind: 'duplicate' } as const
    const code = await chatCodeEmail(payload.chat_email_code_id, { client: trx })
    if (!code) {
      notDispatched(ids, 'token_missing', payload.request_id)
      return { kind: 'dropped', reason: 'token_missing' } as const
    }
    if (!code.usable) {
      notDispatched(ids, 'token_not_usable', payload.request_id)
      return { kind: 'dropped', reason: 'token_not_usable' } as const
    }
    // Nobody has chatted here under this address: the code goes nowhere, and nobody is written to.
    if (!code.hasGuestChat) {
      notDispatched(ids, 'no_guest_chat', payload.request_id)
      return { kind: 'dropped', reason: 'no_guest_chat' } as const
    }

    const row = await insertDelivery(trx, {
      dedupeKey,
      template,
      userId: null,
      email: code.email,
    })
    if (!row) return { kind: 'duplicate' } as const

    const jobId = await sendJob(trx, 'notifications.send_email', {
      delivery_id: row.id,
      event: payload.event,
      chat_email_code_id: payload.chat_email_code_id,
      token_enc: payload.token_enc,
      request_id: payload.request_id,
      // The cause of the send is the event; its ID is the code's (docs/03 §10.8).
      causation_id: payload.chat_email_code_id,
    })
    // A standard queue never refuses a send; a null ID would lose the email.
    if (!jobId) throw new InvariantViolation('notifications.send_email refused the delivery job')
    return { kind: 'queued', deliveryId: row.id, deliveryIds: [row.id] } as const
  })
}

function dispatchChatReply(payload: ChatReplyWaiting & JobEnvelope): Promise<DispatchOutcome> {
  const ids = { conversation_id: payload.conversation_id, event_id: payload.event_id }
  const template: EmailTemplate = 'chat.reply_waiting.customer'
  return jobTx(async (trx) => {
    // The word `customer` and not the account's ID or `guest`: a chat that moves into an account
    // between a dispatch and its replay keeps one key, so the replay adds no second row.
    const dedupeKey = `${payload.event_id}:${template}:customer`
    if (await alreadyDispatched(trx, dedupeKey)) return { kind: 'duplicate' } as const
    const email = await replyWaitingEmail(payload.conversation_id, payload.claimed_at, {
      client: trx,
    })
    if (!email) {
      notDispatched(ids, 'chat_missing', payload.request_id)
      return { kind: 'dropped', reason: 'chat_missing' } as const
    }
    // Read, stopped, switched off or replaced meanwhile: nothing to say, and nothing to warn of.
    if (!email.waiting) return { kind: 'dropped', reason: 'not_waiting' } as const
    if (!email.recipient) {
      notDispatched(ids, 'recipient_unreachable', payload.request_id)
      return { kind: 'dropped', reason: 'recipient_unreachable' } as const
    }

    const row = await insertDelivery(trx, {
      dedupeKey,
      template,
      userId: email.recipient.userId,
      email: email.recipient.email,
    })
    if (!row) return { kind: 'duplicate' } as const

    // The send job carries the event's own members, `last` and `claimed_at` among them.
    await queueSend(trx, payload, row.id, payload.event_id)
    return { kind: 'queued', deliveryId: row.id, deliveryIds: [row.id] } as const
  })
}

function dispatchChatMessages(
  payload: ChatMessagesWaiting & JobEnvelope
): Promise<DispatchOutcome> {
  const ids = { shop_id: payload.shop_id, event_id: payload.event_id }
  const template: EmailTemplate = 'chat.messages_waiting.shop'
  return jobTx(async (trx) => {
    const shop = await shopContact(payload.shop_id, { client: trx })
    if (!shop) {
      notDispatched(ids, 'chat_missing', payload.request_id)
      return { kind: 'dropped', reason: 'chat_missing' } as const
    }
    // The contact address always has its row, so its key says that the event was dispatched before.
    if (await alreadyDispatched(trx, `${payload.event_id}:${template}:shop-${shop.id}`)) {
      return { kind: 'duplicate' } as const
    }
    const email = await messagesWaitingEmail(payload.shop_id, payload.claimed_at, { client: trx })
    if (!email.waiting) return { kind: 'dropped', reason: 'not_waiting' } as const
    return dispatchToShop(trx, payload, payload.event_id, template, shop)
  })
}

function dispatchAccountNotice(payload: AccountNotice & JobEnvelope): Promise<DispatchOutcome> {
  const ids = { event_id: payload.event_id, user_id: payload.user_id }
  return jobTx(async (trx) => {
    const account = await accountEmail(payload.user_id, { client: trx })
    if (!account) {
      notDispatched(ids, 'recipient_missing', payload.request_id)
      return { kind: 'dropped', reason: 'recipient_missing' } as const
    }
    const template = ACCOUNT_NOTICE_TEMPLATES[payload.event]
    const dedupeKey = `${payload.event_id}:${template}:${account.userId}`

    if (await alreadyDispatched(trx, dedupeKey)) return { kind: 'duplicate' } as const
    if (!account.reachable) {
      notDispatched(ids, 'recipient_unreachable', payload.request_id)
      return { kind: 'dropped', reason: 'recipient_unreachable' } as const
    }

    const row = await insertDelivery(trx, {
      dedupeKey,
      template,
      userId: account.userId,
      email: account.email,
    })
    if (!row) return { kind: 'duplicate' } as const

    // The event's own members, whichever notice it is; its cause is the event (docs/03 §10.8).
    const jobId = await sendJob(trx, 'notifications.send_email', {
      ...payload,
      delivery_id: row.id,
      causation_id: payload.event_id,
    })
    if (!jobId) throw new InvariantViolation('notifications.send_email refused the delivery job')
    return { kind: 'queued', deliveryId: row.id, deliveryIds: [row.id] } as const
  })
}

// The send job of one new row; its cause is the event, whose ID the sender names (docs/03 §10.8).
async function queueSend(
  trx: TransactionClientContract,
  payload: (OrderNotice | ChatReplyWaiting | ChatMessagesWaiting) & JobEnvelope,
  deliveryId: string,
  eventId: string
) {
  const jobId = await sendJob(trx, 'notifications.send_email', {
    ...payload,
    delivery_id: deliveryId,
    causation_id: eventId,
  })
  // A standard queue never refuses a send; a null ID would lose the email.
  if (!jobId) throw new InvariantViolation('notifications.send_email refused the delivery job')
}

/*
 * One text's row and its `notifications.send_sms` job; null when a row of the
 * same key was made meanwhile. `causationId` is the event's ID (docs/03 §10.8).
 */
async function queueText(
  trx: TransactionClientContract,
  text: { dedupeKey: string; template: string; userId: string | null; phoneE164: string },
  event: TextEvent,
  causationId: string,
  requestId: string | null
): Promise<string | null> {
  const inserted = (await trx
    .table('notification_deliveries')
    .insert({
      dedupe_key: text.dedupeKey,
      channel: 'sms',
      template: text.template,
      recipient_user_id: text.userId,
      to_address_hash: keyedHash(hmacKeys.notifyAddress.release(), text.phoneE164),
    })
    .onConflict('dedupe_key')
    .ignore()
    .returning('id')) as { id: string }[]
  if (!inserted[0]) return null

  const jobId = await sendJob(trx, 'notifications.send_sms', {
    ...event,
    delivery_id: inserted[0].id,
    request_id: requestId,
    causation_id: causationId,
  })
  // A standard queue never refuses a send; a null ID would lose the text.
  if (!jobId) throw new InvariantViolation('notifications.send_sms refused the delivery job')
  return inserted[0].id
}

/*
 * The text's row and send job of a placed order, or null when there is none to
 * add: the switch off, a row made before, no phone or an order too old.
 */
async function dispatchOrderText(
  trx: TransactionClientContract,
  payload: OrderPlaced & JobEnvelope
): Promise<string | null> {
  if (!(await orderSmsEnabled(trx))) return null
  const order = await orderText(payload.order_id, { client: trx })
  if (!order) return null
  const dedupeKey = `${order.id}:${ORDER_PLACED_TEXT_TEMPLATE}:${order.customerUserId ?? 'guest'}`
  if (await alreadyDispatched(trx, dedupeKey)) return null
  if (order.phoneE164 === null || tooOldToText(order.placedAt)) {
    const reason = order.phoneE164 === null ? 'no_address' : 'too_late'
    textNotDispatched({ order_id: order.id }, reason, payload.request_id)
    return null
  }

  return queueText(
    trx,
    {
      dedupeKey,
      template: ORDER_PLACED_TEXT_TEMPLATE,
      userId: order.customerUserId,
      phoneE164: order.phoneE164,
    },
    { event: payload.event, order_id: order.id },
    order.id,
    payload.request_id
  )
}

/*
 * The text's row and send job of a parcel's step, or null when there is none to
 * add: the switch off, a step with no text, a row made before, no phone or a step
 * recorded too long ago.
 */
async function dispatchShipmentText(
  trx: TransactionClientContract,
  payload: ShipmentUpdated & JobEnvelope
): Promise<string | null> {
  if (!(await orderSmsEnabled(trx))) return null
  const parcel = await parcelText(payload.shipment_event_id, { client: trx })
  if (!parcel || parcel.shopOrderId !== payload.shop_order_id) return null
  const template = shipmentTextOf(parcel.event, parcel.trackingCorrected)
  if (template === null) return null
  // A courier can report a pickup again: the parcel leaves once. Each failed attempt is news.
  const about = template === SHIPPED_TEXT_TEMPLATE ? parcel.shipmentId : parcel.shipmentEventId
  const dedupeKey = `${about}:${template}:${parcel.customerUserId ?? 'guest'}`
  if (await alreadyDispatched(trx, dedupeKey)) return null
  if (parcel.phoneE164 === null || tooOldToText(parcel.recordedAt)) {
    const reason = parcel.phoneE164 === null ? 'no_address' : 'too_late'
    const ids = { shop_order_id: parcel.shopOrderId, shipment_event_id: parcel.shipmentEventId }
    textNotDispatched(ids, reason, payload.request_id)
    return null
  }
  return queueText(
    trx,
    { dedupeKey, template, userId: parcel.customerUserId, phoneE164: parcel.phoneE164 },
    { event: payload.event, shipment_event_id: parcel.shipmentEventId },
    parcel.shipmentEventId,
    payload.request_id
  )
}

// The warning of an order or a step that gets no text; IDs only (docs/09 §7.2).
function textNotDispatched(ids: Record<string, string>, reason: string, requestId: string | null) {
  logger.warn(
    {
      event: 'notifications.text_not_dispatched',
      queue: 'notifications.dispatch',
      ...ids,
      reason,
      request_id: requestId,
    },
    'text not dispatched'
  )
}

/*
 * The order's email, then its text, each in its own transaction: a text that cannot be made, such
 * as a number that does not decrypt, fails the job after the email is safe. The retry finds the
 * email's row and tries the text alone.
 */
async function dispatchOrderPlaced(payload: OrderPlaced & JobEnvelope): Promise<DispatchOutcome> {
  const email = await jobTx((trx) => dispatchOrderEmail(trx, payload))
  const textId = await jobTx((trx) => dispatchOrderText(trx, payload))
  return withText(email, textId)
}

// What was queued for an event whose text comes beside its email.
function withText(email: DispatchOutcome, textId: string | null): DispatchOutcome {
  if (textId === null) return email
  const deliveryIds = email.kind === 'queued' ? [...email.deliveryIds, textId] : [textId]
  return { kind: 'queued', deliveryId: deliveryIds[0], deliveryIds }
}

async function dispatchOrderEmail(
  trx: TransactionClientContract,
  payload: OrderPlaced & JobEnvelope
): Promise<DispatchOutcome> {
  const ids = { order_id: payload.order_id }
  const template: EmailTemplate = 'order.placed.customer'
  const order = await orderRecipient(payload.order_id, { client: trx })
  if (!order) {
    notDispatched(ids, 'order_missing', payload.request_id)
    return { kind: 'dropped', reason: 'order_missing' }
  }
  const dedupeKey = `${order.id}:${template}:${order.customerUserId ?? 'guest'}`

  if (await alreadyDispatched(trx, dedupeKey)) return { kind: 'duplicate' }
  // A guest may give no email; the order is placed all the same, and nothing is left to send.
  if (order.email === null) {
    notDispatched(ids, 'no_address', payload.request_id)
    return { kind: 'dropped', reason: 'no_address' }
  }

  const row = await insertDelivery(trx, {
    dedupeKey,
    template,
    userId: order.customerUserId,
    email: order.email,
  })
  if (!row) return { kind: 'duplicate' }
  await queueSend(trx, payload, row.id, order.id)
  return { kind: 'queued', deliveryId: row.id, deliveryIds: [row.id] }
}

function dispatchShopOrderPlaced(payload: ShopOrderPlaced & JobEnvelope): Promise<DispatchOutcome> {
  const ids = { shop_order_id: payload.shop_order_id }
  const template: EmailTemplate = 'shop_order.placed.shop'
  return jobTx(async (trx) => {
    const shopOrder = await shopOrderRecipient(payload.shop_order_id, { client: trx })
    const shop = shopOrder ? await shopContact(shopOrder.shopId, { client: trx }) : null
    if (!shopOrder || !shop) {
      notDispatched(ids, 'order_missing', payload.request_id)
      return { kind: 'dropped', reason: 'order_missing' } as const
    }
    return dispatchToShop(trx, payload, shopOrder.id, template, shop)
  })
}

/*
 * The rows of one shop email, to the shop's owner and its contact address (01
 * AC-FR-NOT-002-2), and their send jobs; `eventId` is the event's ID in each
 * `dedupe_key`. The owner first; an account that no longer exists or was anonymised gets
 * no email, and an owner whose address is the shop's contact address is reached by the
 * contact row. On a replay, an owner whose address an earlier contact row already holds
 * (the contact address has changed since) gets no second row either, so one event never
 * mails one address twice. The contact address always has its row, which `send_email`
 * resolves to `contact_email` again.
 */
async function dispatchToShop(
  trx: TransactionClientContract,
  payload: (OrderNotice | ChatMessagesWaiting) & JobEnvelope,
  eventId: string,
  template: EmailTemplate,
  shop: ShopContact
): Promise<DispatchOutcome> {
  const recipients: {
    dedupeKey: string
    userId: string | null
    shopId?: string
    email: string
  }[] = []
  const contactKey = `${eventId}:${template}:shop-${shop.id}`
  const owner = await accountEmail(shop.ownerUserId, { client: trx })
  if (
    owner?.reachable &&
    owner.email.toLowerCase() !== shop.contactEmail.toLowerCase() &&
    !(await rowHoldsAddress(trx, contactKey, owner.email))
  ) {
    recipients.push({
      dedupeKey: `${eventId}:${template}:${shop.ownerUserId}`,
      userId: shop.ownerUserId,
      email: owner.email,
    })
  }
  recipients.push({
    dedupeKey: contactKey,
    userId: null,
    shopId: shop.id,
    email: shop.contactEmail,
  })

  // Each row has its own key, so a replay adds only a row that does not exist yet.
  const rows: string[] = []
  for (const recipient of recipients) {
    const row = await insertDelivery(trx, { ...recipient, template })
    if (!row) continue
    await queueSend(trx, payload, row.id, eventId)
    rows.push(row.id)
  }
  if (rows.length === 0) return { kind: 'duplicate' } as const
  return { kind: 'queued', deliveryId: rows[0], deliveryIds: rows } as const
}

// The template of each step the shop's COD-outcome reminder asks for (R1-S part 6e-ii).
const COD_REMINDER_TEMPLATES: Record<ShopOrderCodReminder['missing'], EmailTemplate> = {
  collection: 'shop_order.record_cash_reminder.shop',
  delivery: 'shop_order.record_delivery_reminder.shop',
}

/*
 * The shop's reminder of a COD outcome it has not recorded (05 §8.9; R1-S part 6e-ii), to
 * the shop's addresses as the "new order" email. Whether the step is still missing is
 * checked when the email is sent (05 §8.14), not here: `orders.cod_outcome_reminder` has
 * just read it.
 */
function dispatchShopOrderCodReminder(
  payload: ShopOrderCodReminder & JobEnvelope
): Promise<DispatchOutcome> {
  const ids = { shop_order_id: payload.shop_order_id }
  const template = COD_REMINDER_TEMPLATES[payload.missing]
  return jobTx(async (trx) => {
    const shopOrder = await shopOrderRecipient(payload.shop_order_id, { client: trx })
    const shop = shopOrder ? await shopContact(shopOrder.shopId, { client: trx }) : null
    if (!shopOrder || !shop) {
      notDispatched(ids, 'order_missing', payload.request_id)
      return { kind: 'dropped', reason: 'order_missing' } as const
    }
    return dispatchToShop(trx, payload, shopOrder.id, template, shop)
  })
}

// The shop's notices of a customer's cancellation, to its addresses as the "new order" email.
const SHOP_CANCELLATION_TEMPLATES = {
  'shop_order.customer_cancelled': 'shop_order.cancelled.shop',
  'shop_order.cancellation_requested': 'shop_order.cancellation_requested.shop',
} as const

function dispatchShopOrderCancellation(
  payload: (ShopOrderCustomerCancelled | ShopOrderCancellationRequested) & JobEnvelope
): Promise<DispatchOutcome> {
  const ids = { shop_order_id: payload.shop_order_id }
  return jobTx(async (trx) => {
    const shopOrder = await shopOrderRecipient(payload.shop_order_id, { client: trx })
    const shop = shopOrder ? await shopContact(shopOrder.shopId, { client: trx }) : null
    if (!shopOrder || !shop) {
      notDispatched(ids, 'order_missing', payload.request_id)
      return { kind: 'dropped', reason: 'order_missing' } as const
    }
    const template = SHOP_CANCELLATION_TEMPLATES[payload.event]
    // A request is its own event; a cancellation happens once to a shop order.
    const eventId = 'order_event_id' in payload ? payload.order_event_id : shopOrder.id
    return dispatchToShop(trx, payload, eventId, template, shop)
  })
}

// The shop's notices of what a courier did, to its addresses as the "new order" email.
const PARCEL_NOTICE_TEMPLATES: Record<ShopOrderParcelNotice['event'], EmailTemplate> = {
  'shop_order.booking_failed': 'shop_order.booking_failed.shop',
  'shop_order.parcel_returned': 'shop_order.parcel_returned.shop',
}

function dispatchParcelNotice(
  payload: ShopOrderParcelNotice & JobEnvelope
): Promise<DispatchOutcome> {
  const ids = { shop_order_id: payload.shop_order_id, shipment_id: payload.shipment_id }
  return jobTx(async (trx) => {
    const shopOrder = await shopOrderRecipient(payload.shop_order_id, { client: trx })
    const shop = shopOrder ? await shopContact(shopOrder.shopId, { client: trx }) : null
    if (!shopOrder || !shop) {
      notDispatched(ids, 'order_missing', payload.request_id)
      return { kind: 'dropped', reason: 'order_missing' } as const
    }
    const template = PARCEL_NOTICE_TEMPLATES[payload.event]
    return dispatchToShop(trx, payload, payload.shipment_id, template, shop)
  })
}

type ShopOrderCustomerNotice =
  | ShopOrderAccepted
  | ShopOrderRejected
  | ShopOrderItemsRejected
  | ShopOrderCancelled
  | ShopOrderCancellationDeclined
  | CodCollected

// The template of each shop order notice that goes to the order's customer.
const SHOP_ORDER_CUSTOMER_TEMPLATES: Record<ShopOrderCustomerNotice['event'], EmailTemplate> = {
  'shop_order.accepted': 'shop_order.accepted.customer',
  'shop_order.rejected': 'shop_order.rejected.customer',
  'shop_order.items_rejected': 'shop_order.items_rejected.customer',
  'shop_order.cancelled': 'shop_order.cancelled.customer',
  'shop_order.cancellation_declined': 'shop_order.cancellation_declined.customer',
  'payment.cod_collected': 'payment.cod_collected.customer',
}

function dispatchShopOrderCustomerNotice(
  payload: ShopOrderCustomerNotice & JobEnvelope
): Promise<DispatchOutcome> {
  const ids = { shop_order_id: payload.shop_order_id }
  const template = SHOP_ORDER_CUSTOMER_TEMPLATES[payload.event]
  return jobTx(async (trx) => {
    const customer = await shopOrderCustomer(payload.shop_order_id, { client: trx })
    if (!customer) {
      notDispatched(ids, 'order_missing', payload.request_id)
      return { kind: 'dropped', reason: 'order_missing' } as const
    }
    // The courier can refuse, and the shop reject items, more than once: each time is told.
    const eventId = 'order_event_id' in payload ? payload.order_event_id : customer.shopOrderId
    const dedupeKey = `${eventId}:${template}:${customer.customerUserId ?? 'guest'}`

    if (await alreadyDispatched(trx, dedupeKey)) return { kind: 'duplicate' } as const
    // A guest may give no email; the shop order is accepted or rejected all the same.
    if (customer.email === null) {
      notDispatched(ids, 'no_address', payload.request_id)
      return { kind: 'dropped', reason: 'no_address' } as const
    }

    const row = await insertDelivery(trx, {
      dedupeKey,
      template,
      userId: customer.customerUserId,
      email: customer.email,
    })
    if (!row) return { kind: 'duplicate' } as const
    await queueSend(trx, payload, row.id, eventId)
    return { kind: 'queued', deliveryId: row.id, deliveryIds: [row.id] } as const
  })
}

/*
 * The customer's email of a parcel's step (R1-S part 6d-iii; 01 AC-FR-NOT-002-1; 05 §6.3),
 * by its `shipment_events` row, from the shop's `recordFulfillmentEvent` or a courier's
 * update. The row says which email (`shipmentTemplateOf`); a step that has none, such as
 * `packed`, gives no row, which is no error. The key is the row's ID, the template and the
 * customer or `guest`, so a second failed attempt, a second reattempt or another tracking
 * correction each has its own email, and a replay of one has none. As for the shop order's
 * other notices, the address is the order's own, and a guest without one gets nothing.
 */
async function dispatchShipmentNotice(
  payload: ShipmentUpdated & JobEnvelope
): Promise<DispatchOutcome> {
  const email = await jobTx((trx) => dispatchShipmentEmail(trx, payload))
  const textId = await jobTx((trx) => dispatchShipmentText(trx, payload))
  return withText(email, textId)
}

async function dispatchShipmentEmail(
  trx: TransactionClientContract,
  payload: ShipmentUpdated & JobEnvelope
): Promise<DispatchOutcome> {
  const ids = { shop_order_id: payload.shop_order_id, shipment_event_id: payload.shipment_event_id }
  const step = await shipmentEventEmail(payload.shipment_event_id, { client: trx })
  const customer = await shopOrderCustomer(payload.shop_order_id, { client: trx })
  if (!step || !customer || step.shopOrderId !== customer.shopOrderId) {
    notDispatched(ids, 'order_missing', payload.request_id)
    return { kind: 'dropped', reason: 'order_missing' }
  }
  const template = shipmentTemplateOf(step.event, step.trackingCorrected)
  if (template === null) return { kind: 'dropped', reason: 'no_template' }
  const dedupeKey = `${payload.shipment_event_id}:${template}:${customer.customerUserId ?? 'guest'}`

  if (await alreadyDispatched(trx, dedupeKey)) return { kind: 'duplicate' }
  if (customer.email === null) {
    notDispatched(ids, 'no_address', payload.request_id)
    return { kind: 'dropped', reason: 'no_address' }
  }

  const row = await insertDelivery(trx, {
    dedupeKey,
    template,
    userId: customer.customerUserId,
    email: customer.email,
  })
  if (!row) return { kind: 'duplicate' }
  await queueSend(trx, payload, row.id, payload.shipment_event_id)
  return { kind: 'queued', deliveryId: row.id, deliveryIds: [row.id] }
}
