import app from '@adonisjs/core/services/app'
import encryption from '@adonisjs/core/services/encryption'
import logger from '@adonisjs/core/services/logger'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { appUrl } from '#config/app'
import { hmacKeys } from '#config/crypto'
import { support } from '#config/storefront'
import { InvariantViolation } from '#exceptions/programming_errors'
import {
  accountEmail,
  tokenEmail,
  type AccountEmail,
  type TokenEmail,
  type UserTokenPurpose,
} from '#modules/identity/queries'
import {
  chatCodeEmail,
  messagesWaitingEmail,
  replyWaitingEmail,
  type ChatCodeEmail,
  type MessagesWaitingEmail,
  type ReplyWaitingEmail,
} from '#modules/messaging/queries'
import {
  codOutcomeOf,
  itemsRejectionEmail,
  orderEmail,
  shipmentEventEmail,
  shopOrderCustomerEmail,
  liveParcel,
  parcelNoticeOf,
  shopOrderEmail,
  type TrackedShipment,
  type CodOutcome,
  type ItemsRejectionEmail,
  type OrderEmail,
  type ParcelNotice,
  type ShipmentEventEmail,
  type ShopOrderCustomerEmail,
  type ShopOrderEmail,
} from '#modules/orders/queries'
import { keyedHash } from '#modules/platform/crypto/keyed_hash'
import type { JobEnvelope, JobPayloads } from '#modules/platform/jobs'
import { EmailNotSent, EmailSender, type EmailSent } from '#modules/platform/ports/email_sender'
import { jobTx } from '#modules/platform/tx'
import { shopContact, type ShopContact } from '#modules/shops/queries'
import {
  isEmailTemplate,
  shipmentTemplateOf,
  type EmailTemplate,
} from '#modules/notifications/domain/email_templates'
import {
  messagesWaitingValues,
  replyLinkExpired,
  replyWaitingValues,
} from '#modules/notifications/internal/chat_email_values'
import {
  codReminderValues,
  parcelNoticeValues,
  shopCancelledValues,
  customerOrderValues,
  itemsRejectedCustomerValues,
  shipmentCustomerValues,
  shopOrderCustomerValues,
  shopOrderValues,
} from '#modules/notifications/internal/order_email_values'
import { renderEmail, type EmailValues } from '#modules/notifications/internal/render_email'
import { isAccountNotice } from '#modules/notifications/jobs/dispatch'

/*
 * `notifications.send_email` (docs/03 §8.3, §9; docs/04a §14.3; docs/05
 * §8.14; M1 part 1b): sends one `notification_deliveries` row.
 *
 * 1. A short `jobTx` claims the row: `attempts + 1` while it is `queued`
 *    (compare-and-set). A row already `sent` or `failed` matches nothing,
 *    and the job completes quietly without sending, so a replayed or
 *    redriven job never sends twice (T-NOT-101). A row that does not exist
 *    completes the job with a warning (03 §10.4).
 * 2. Outside any transaction, the message is rendered again from the event
 *    and the template, since the body is never stored, and handed to the
 *    `EmailSender` port.
 * 3. A short `jobTx` marks the row `sent` with the provider's message ID,
 *    again only while it is `queued`. A crash between the hand-off and this
 *    step can send one duplicate, which 05 §8.14 accepts for email.
 *
 * Failures (docs/03 §10.4, 04a §14.3, T-NOT-001):
 * - a retryable `EmailNotSent`, or any other error: `last_error` is
 *   recorded, the row stays `queued`, and the error is rethrown so pg-boss
 *   retries; after the last retry the job is dead-lettered, and a redrive
 *   still matches step 1;
 * - a permanent `EmailNotSent` (the provider refused the address): the row
 *   becomes `failed`, which nothing sends again, and the job completes;
 * - a token email whose token can no longer be redeemed, or whose
 *   `token_enc` no longer decrypts (past its expiry, or after an exposure
 *   rotation dropped its key): `failed` without a send, and the job
 *   completes with a warning; the user asks for a new link (docs/07 §3.8
 *   rule 4);
 * - a guest's chat code (`chat_code.issued`, chat part C3) is such a token email: the code is
 *   read again before each attempt, and one that was used, replaced, has expired or is out of
 *   tries, or whose `token_enc` no longer decrypts, is `failed` with `token_not_usable` or
 *   `token_undecryptable`, so only the first two or three retries, which come within its 10
 *   minutes, can send it (docs/07 §3.8 "Retries"); the guest asks for a new code;
 * - an address that is no longer the one dispatch hashed into
 *   `to_address_hash`: `failed` with `address_changed` and no send, so the
 *   row never claims a send to an address it does not record (04a §14.3);
 * - an account notice (`user.signup_attempted`, M1 part 2a,
 *   `user.password_changed` and `user.sessions_revoked`, M1 part 4,
 *   `user.mfa_enabled`, M1 part 5, or `user.deletion_requested`, M1 part
 *   6a) of an
 *   account that is gone or was anonymised meanwhile: `failed` with
 *   `recipient_unreachable` and no send;
 * - an order email (`order.placed` and `shop_order.placed`, R1-S part 4f-iii):
 *   the address is resolved again when the row is sent, and the email is
 *   rendered from the order's own rows, never from the job. The customer's is
 *   the order's `customer_email_snapshot`, a signed-in customer's and a
 *   guest's alike; the owner's row of a shop is the owner's account address and
 *   the shop's contact row is `shops.contact_email`. An address that is gone (an
 *   order whose snapshot was redacted, an owner anonymised meanwhile, or an owner
 *   row whose user no longer owns the shop) is
 *   `failed` with `recipient_unreachable`, an order or shop order that is gone
 *   is `failed` with `order_missing`, a changed address is `address_changed`,
 *   and an order that has ended meanwhile (every shop order cancelled or rejected;
 *   for the shop, its own) is `superseded`, all with no send.
 * - the customer's emails of one shop order (`shop_order.accepted` and
 *   `shop_order.rejected`, R1-S part 6b-i): the same address as the order-placed
 *   email, the order's `customer_email_snapshot`, and the same three failures; a
 *   rejection email whose shop order has no rejection reason is `order_missing` too,
 *   because there is nothing true to print, and an "accepted" email whose shop order
 *   was rejected meanwhile (a late rejection) is `failed` with `superseded`.
 * - the customer's emails of a parcel's steps, of a cancellation and of the cash
 *   collected (`shipment.updated`, `shop_order.cancelled`, `payment.cod_collected`,
 *   R1-S part 6d-iii): the same address and failures; a step's email reads its
 *   `shipment_events` row, whose template must still be the row's (`shipmentTemplateOf`),
 *   and prints the parcel's courier, tracking and return window as they are now; a
 *   cancellation email whose shop order is not cancelled, a receipt whose payment is no
 *   longer `collected` (a hand correction, 11 §10.15), and a step's email whose shop order
 *   was cancelled meanwhile (the return to origin) are `failed` with `superseded`.
 * - chat's two reply emails (`chat.reply_waiting` to a customer and `chat.messages_waiting` to a
 *   shop, chat part C4; 06 §13.8 "Reply emails"): read again at each attempt, as at dispatch, and
 *   rendered from the rows as they are then and the event's `claimed_at`, so a retry has the same
 *   links. One that is no longer waiting (read, the emails stopped, chat switched off, the shop
 *   not `active`, or a newer claim) is `failed` with `superseded`, so after an outage only the
 *   newest email goes. A conversation that is gone, or nobody to write to, is
 *   `recipient_unreachable`, and a changed address `address_changed`. A conversation that has moved
 *   into an account since dispatch is the same address and the same email, so the row's user is not
 *   compared for it; the shop's row keeps the shop check. The customer's email says that no other
 *   follows only when the event's `last` is true and the address is still unproved now. An email
 *   whose open link has expired meanwhile (a redrive of the dead-letter queue can send it days
 *   late) is `failed` with `superseded` too: it would promise days that the link does not give.
 *   Each of the two emails names its stop link as `List-Unsubscribe`.
 * `last_error` holds short reasons, never an address (04a §14.3): a final
 * reason is appended to the transport error before it, within 1,000
 * characters. Log lines hold IDs only (docs/09 §7.2).
 */

// The parcel states in which a refused cancellation's "it is still on its way" is true.
const STILL_COMING: ReadonlySet<string> = new Set([
  'booked',
  'shipped',
  'out_for_delivery',
  'delivery_failed',
])

// The templates of the customer's notices of one shop order (`shopOrderCustomerSendable`).
const SHOP_ORDER_CUSTOMER_TEMPLATES: ReadonlySet<EmailTemplate> = new Set([
  'shop_order.accepted.customer',
  'shop_order.rejected.customer',
  'shop_order.cancelled.customer',
  'shop_order.cancellation_declined.customer',
  'payment.cod_collected.customer',
])

// Below the queue's `expireInSeconds` (120 s, docs/03 §9) [Assumption].
const SEND_TIMEOUT_MS = 30_000

// The page that redeems each token (docs/08 §2.3; docs/02 J-04, J-18). Its address holds the token, so
// each is in `TOKEN_ADDRESS_PREFIXES` (app/middleware/security_headers_middleware.ts), which a test checks.
export const TOKEN_PAGES: Record<UserTokenPurpose, string> = {
  email_verification: '/verify-email',
  password_reset: '/reset-password',
  mfa_enrollment: '/mfa',
}

/*
 * The page each account notice links (docs/08 §2.3): sign-in for "account
 * already exists", and the reset request for "your password was changed",
 * "sessions revoked" and "two-step verification turned on", for a holder
 * who did not make the change. "Deletion request received" links the
 * privacy notice (`/legal/privacy`, 08 §2.2): the account is closed, so a
 * reset would do nothing; the email itself carries the support contact
 * (`noticeValues`).
 */
const NOTICE_PAGES: Partial<Record<EmailTemplate, string>> = {
  'identity.account_exists': '/login',
  'identity.password_changed': '/forgot-password',
  'identity.sessions_revoked': '/forgot-password',
  'identity.mfa_enabled': '/forgot-password',
  'identity.deletion_requested': '/legal/privacy',
}

/*
 * What a notice prints beyond its link. "Deletion request received" prints
 * the support contact the operator configured (`SUPPORT_EMAIL`,
 * `SUPPORT_PHONE`, config/storefront.ts; none is a setting of docs/04a
 * §15.1), because its holder can no longer sign in to ask; a contact that
 * is not configured is left out, and with neither the template leaves out
 * the sentence that asks the holder to contact support.
 */
function noticeValues(template: EmailTemplate): EmailValues {
  return template === 'identity.deletion_requested' ? supportValues() : {}
}

// The support contact the operator configured; one that is not configured is left out.
function supportValues(): EmailValues {
  const values: EmailValues = {}
  if (support.email) values.support_email = support.email
  if (support.phone) values.support_phone = support.phone
  return values
}

export type SendOutcome =
  | { kind: 'sent'; providerMessageId: string }
  | { kind: 'not_queued' }
  | { kind: 'missing' }
  | { kind: 'failed'; reason: string }

type SendPayload = JobPayloads['notifications.send_email'] & JobEnvelope
type TokenSend = Extract<SendPayload, { event: 'user_token.issued' }>
type ChatCodeSend = Extract<SendPayload, { event: 'chat_code.issued' }>
type ChatReplySend = Extract<SendPayload, { event: 'chat.reply_waiting' }>

// What the claim read about the recipient, in the claim's transaction.
type Recipient =
  | { kind: 'token'; token: TokenEmail | null }
  | { kind: 'chat_code'; code: ChatCodeEmail | null }
  | {
      // An answer waits for a customer (chat part C4): the conversation, as the email would say it, and its shop.
      kind: 'reply_waiting'
      data: ReplyWaitingEmail | null
      shop: ShopContact | null
    }
  | {
      // Customers' messages wait in a shop's chats: the shop's own row names the address, as for a new order.
      kind: 'messages_waiting'
      data: MessagesWaitingEmail
      shop: ShopContact | null
      owner: AccountEmail | null
    }
  | { kind: 'account'; account: AccountEmail | null }
  | { kind: 'order'; order: OrderEmail | null }
  | {
      kind: 'shop_order_customer'
      data: ShopOrderCustomerEmail | null
      // Read for a refused cancellation only.
      parcel: TrackedShipment | null
    }
  | {
      kind: 'items_rejected_customer'
      data: ShopOrderCustomerEmail | null
      rejection: ItemsRejectionEmail | null
    }
  | {
      kind: 'shipment_customer'
      data: ShopOrderCustomerEmail | null
      step: ShipmentEventEmail | null
    }
  | {
      kind: 'shop_order'
      shopOrder: ShopOrderEmail | null
      shop: ShopContact | null
      // The owner's account, for the row that names a user; null for the contact address's row.
      owner: AccountEmail | null
    }
  | {
      // The customer cancelled, or asked to: the shop's notice, to the addresses of the
      // "new order" email. The parcel is read for a request only.
      kind: 'shop_cancelled'
      shopOrder: ShopOrderEmail | null
      parcel: TrackedShipment | null
      shop: ShopContact | null
      owner: AccountEmail | null
    }
  | {
      // What a courier did that the shop must act on: a shop email, and the parcel now.
      kind: 'shop_parcel'
      shopOrder: ShopOrderEmail | null
      shop: ShopContact | null
      owner: AccountEmail | null
      parcel: ParcelNotice | null
    }
  | {
      // The shop's COD-outcome reminder (R1-S part 6e-ii): a shop email, and the outcome now.
      kind: 'shop_reminder'
      shopOrder: ShopOrderEmail | null
      shop: ShopContact | null
      owner: AccountEmail | null
      cod: CodOutcome | null
    }

type ClaimedRow = {
  id: string
  template: string
  recipient_user_id: string | null
  shop_id: string | null
  to_address_hash: Buffer | null
}

const LAST_ERROR_MAX = 1000
// A final reason is a short code; the earlier `last_error` keeps the rest of the 1,000.
const FINAL_REASON_MAX = 200

// A short reason for `last_error`: the port's own, else the error's name, never its message.
function errorReason(error: unknown) {
  if (error instanceof EmailNotSent) return error.reason.slice(0, LAST_ERROR_MAX)
  return error instanceof Error ? error.name.slice(0, LAST_ERROR_MAX) : 'error'
}

// The raw token, or null when `token_enc` no longer decrypts for its purpose.
function decryptToken(tokenEnc: string, purpose: UserTokenPurpose | 'chat_code') {
  try {
    const value = encryption.decrypt<unknown>(tokenEnc, `email_token:${purpose}`)
    return typeof value === 'string' && value.length > 0 ? value : null
  } catch {
    return null
  }
}

// APP_URL, the token's page and the token, as the page reads it (`?token=`).
function tokenLink(purpose: UserTokenPurpose, token: string) {
  const url = new URL(TOKEN_PAGES[purpose], appUrl)
  url.searchParams.set('token', token)
  return url.toString()
}

function tokenValues(token: TokenEmail, raw: string) {
  return {
    link: tokenLink(token.purpose, raw),
    minutes: Math.round(token.lifetimeSeconds / 60),
    hours: Math.round(token.lifetimeSeconds / 3600),
  }
}

// Each update matches only a `queued` row, so a row another run finished stays as it is.
function markSent(id: string, providerMessageId: string) {
  return jobTx((trx) =>
    trx.rawQuery(
      `UPDATE notification_deliveries
          SET status = 'sent', sent_at = now(), provider_message_id = ?
        WHERE id = ? AND status = 'queued'`,
      [providerMessageId, id]
    )
  )
}

/*
 * `failed` with its final reason after any earlier one ("timeout;
 * token_not_usable"), so a transport error recorded during an outage is
 * kept; the earlier part is cut to stay within 1,000 characters.
 */
function markFailed(id: string, reason: string) {
  const final = reason.slice(0, FINAL_REASON_MAX)
  return jobTx((trx) =>
    trx.rawQuery(
      `UPDATE notification_deliveries
          SET status = 'failed',
              last_error = CASE
                WHEN last_error IS NULL OR last_error = '' THEN ?::text
                ELSE left(last_error, ?::int) || '; ' || ?::text
              END
        WHERE id = ? AND status = 'queued'`,
      [final, LAST_ERROR_MAX - 2 - final.length, final, id]
    )
  )
}

function recordError(id: string, reason: string) {
  return jobTx((trx) =>
    trx.rawQuery(
      `UPDATE notification_deliveries SET last_error = ?
        WHERE id = ? AND status = 'queued'`,
      [reason, id]
    )
  )
}

function notSent(deliveryId: string, reason: string, requestId: string | null) {
  logger.warn(
    {
      event: 'notifications.email_not_sent',
      queue: 'notifications.send_email',
      delivery_id: deliveryId,
      reason,
      request_id: requestId,
    },
    'email not sent'
  )
}

// Whether `email` is the address dispatch hashed into the row (docs/04a §14.3).
function sameAddress(email: string, hash: Buffer | null) {
  return hash !== null && keyedHash(hmacKeys.notifyAddress.release(), email).equals(hash)
}

// The recipient of an event, read inside the claim's transaction.
async function readRecipient(
  payload: SendPayload,
  row: ClaimedRow,
  client: TransactionClientContract
): Promise<Recipient> {
  if (payload.event === 'user_token.issued') {
    return { kind: 'token', token: await tokenEmail(payload.user_token_id, { client }) }
  }
  if (payload.event === 'chat_code.issued') {
    return { kind: 'chat_code', code: await chatCodeEmail(payload.chat_email_code_id, { client }) }
  }
  if (payload.event === 'chat.reply_waiting') {
    const data = await replyWaitingEmail(payload.conversation_id, payload.claimed_at, { client })
    return {
      kind: 'reply_waiting',
      data,
      shop: data ? await shopContact(data.shopId, { client }) : null,
    }
  }
  if (payload.event === 'chat.messages_waiting') {
    return {
      kind: 'messages_waiting',
      data: await messagesWaitingEmail(payload.shop_id, payload.claimed_at, { client }),
      shop: await shopContact(payload.shop_id, { client }),
      owner:
        row.recipient_user_id === null
          ? null
          : await accountEmail(row.recipient_user_id, { client }),
    }
  }
  if (isAccountNotice(payload)) {
    return { kind: 'account', account: await accountEmail(payload.user_id, { client }) }
  }
  if (payload.event === 'order.placed') {
    return { kind: 'order', order: await orderEmail(payload.order_id, { client }) }
  }
  if (payload.event === 'shop_order.placed') {
    const shopOrder = await shopOrderEmail(payload.shop_order_id, { client })
    return {
      kind: 'shop_order',
      shopOrder,
      shop: shopOrder ? await shopContact(shopOrder.shopId, { client }) : null,
      owner:
        row.recipient_user_id === null
          ? null
          : await accountEmail(row.recipient_user_id, { client }),
    }
  }
  if (
    payload.event === 'shop_order.accepted' ||
    payload.event === 'shop_order.rejected' ||
    payload.event === 'shop_order.cancelled' ||
    payload.event === 'shop_order.cancellation_declined' ||
    payload.event === 'payment.cod_collected'
  ) {
    return {
      kind: 'shop_order_customer',
      data: await shopOrderCustomerEmail(payload.shop_order_id, { client }),
      parcel:
        payload.event === 'shop_order.cancellation_declined'
          ? await liveParcel(payload.shop_order_id, { client })
          : null,
    }
  }
  if (
    payload.event === 'shop_order.customer_cancelled' ||
    payload.event === 'shop_order.cancellation_requested'
  ) {
    const shopOrder = await shopOrderEmail(payload.shop_order_id, { client })
    return {
      kind: 'shop_cancelled',
      shopOrder,
      parcel:
        payload.event === 'shop_order.cancellation_requested'
          ? await liveParcel(payload.shop_order_id, { client })
          : null,
      shop: shopOrder ? await shopContact(shopOrder.shopId, { client }) : null,
      owner:
        row.recipient_user_id === null
          ? null
          : await accountEmail(row.recipient_user_id, { client }),
    }
  }
  if (payload.event === 'shop_order.cod_outcome_reminder') {
    const shopOrder = await shopOrderEmail(payload.shop_order_id, { client })
    return {
      kind: 'shop_reminder',
      shopOrder,
      shop: shopOrder ? await shopContact(shopOrder.shopId, { client }) : null,
      owner:
        row.recipient_user_id === null
          ? null
          : await accountEmail(row.recipient_user_id, { client }),
      cod: await codOutcomeOf(payload.shop_order_id, { client }),
    }
  }
  if (
    payload.event === 'shop_order.booking_failed' ||
    payload.event === 'shop_order.parcel_returned'
  ) {
    const shopOrder = await shopOrderEmail(payload.shop_order_id, { client })
    return {
      kind: 'shop_parcel',
      shopOrder,
      shop: shopOrder ? await shopContact(shopOrder.shopId, { client }) : null,
      owner:
        row.recipient_user_id === null
          ? null
          : await accountEmail(row.recipient_user_id, { client }),
      parcel: await parcelNoticeOf(payload.shipment_id, { client }),
    }
  }
  if (payload.event === 'shop_order.items_rejected') {
    return {
      kind: 'items_rejected_customer',
      data: await shopOrderCustomerEmail(payload.shop_order_id, { client }),
      rejection: await itemsRejectionEmail(payload.order_event_id, { client }),
    }
  }
  if (payload.event === 'shipment.updated') {
    return {
      kind: 'shipment_customer',
      data: await shopOrderCustomerEmail(payload.shop_order_id, { client }),
      step: await shipmentEventEmail(payload.shipment_event_id, { client }),
    }
  }
  // A payload from the queue is not checked by the compiler.
  throw new InvariantViolation('notifications.send_email got an event it has no template for')
}

// The user an event names, null for none (a guest), or undefined while nothing was found to compare.
function userOf(recipient: Recipient): string | null | undefined {
  switch (recipient.kind) {
    case 'token':
      return recipient.token?.userId
    case 'chat_code':
      // A guest's address: the row names no user.
      return null
    case 'account':
      return recipient.account?.userId
    case 'order':
      return recipient.order?.customerUserId
    case 'shop_order_customer':
    case 'items_rejected_customer':
    case 'shipment_customer':
      return recipient.data?.order.customerUserId
    // A shop's rows are checked by shop instead. A chat's customer may have moved into an account
    // since dispatch: then the address is the same and the email still goes.
    case 'shop_order':
    case 'shop_reminder':
    case 'shop_parcel':
    case 'shop_cancelled':
    case 'messages_waiting':
    case 'reply_waiting':
      return undefined
  }
}

// The row and its recipient must name one user, and a shop's row its own shop; anything else is a bug.
function assertSameRecipient(row: ClaimedRow, recipient: Recipient) {
  const userId = userOf(recipient)
  if (userId !== undefined && userId !== row.recipient_user_id) {
    throw new InvariantViolation(`notification_deliveries ${row.id} and its event name other users`)
  }
  if (
    (recipient.kind === 'shop_order' ||
      recipient.kind === 'shop_reminder' ||
      recipient.kind === 'shop_parcel' ||
      recipient.kind === 'shop_cancelled') &&
    row.shop_id !== null &&
    recipient.shopOrder !== null &&
    row.shop_id !== recipient.shopOrder.shopId
  ) {
    throw new InvariantViolation(`notification_deliveries ${row.id} and its event name other shops`)
  }
  if (
    recipient.kind === 'messages_waiting' &&
    row.shop_id !== null &&
    recipient.shop !== null &&
    row.shop_id !== recipient.shop.id
  ) {
    throw new InvariantViolation(`notification_deliveries ${row.id} and its event name other shops`)
  }
}

// `listUnsubscribe` is the stop page of an email that has one (chat's reply emails), for the header.
type Ready = { to: string; values: EmailValues; listUnsubscribe?: string }

// The token email to send, or why it can no longer be sent.
function tokenSendable(
  row: ClaimedRow,
  token: TokenEmail | null,
  payload: TokenSend
): Ready | { reason: string } {
  if (!token?.usable) return { reason: 'token_not_usable' }
  if (!sameAddress(token.email, row.to_address_hash)) return { reason: 'address_changed' }
  const raw = decryptToken(payload.token_enc, token.purpose)
  return raw === null
    ? { reason: 'token_undecryptable' }
    : { to: token.email, values: tokenValues(token, raw) }
}

/*
 * The chat code's email to send, or why it can no longer be sent: the code must still work, and
 * its address must be the one dispatch hashed. The values are the code and how many minutes it
 * lives; there is no link (docs/07 §3.8).
 */
function chatCodeSendable(
  row: ClaimedRow,
  code: ChatCodeEmail | null,
  payload: ChatCodeSend
): Ready | { reason: string } {
  if (!code?.usable) return { reason: 'token_not_usable' }
  if (!sameAddress(code.email, row.to_address_hash)) return { reason: 'address_changed' }
  const raw = decryptToken(payload.token_enc, 'chat_code')
  return raw === null
    ? { reason: 'token_undecryptable' }
    : { to: code.email, values: { code: raw, minutes: Math.round(code.lifetimeSeconds / 60) } }
}

// An account notice to send, or why it can no longer be sent.
function accountSendable(
  row: ClaimedRow,
  account: AccountEmail | null,
  template: EmailTemplate
): Ready | { reason: string } {
  const page = NOTICE_PAGES[template]
  if (!page) throw new InvariantViolation(`${template} is not an account notice`)
  if (!account?.reachable) return { reason: 'recipient_unreachable' }
  if (!sameAddress(account.email, row.to_address_hash)) return { reason: 'address_changed' }
  return {
    to: account.email,
    values: { link: new URL(page, appUrl).toString(), ...noticeValues(template) },
  }
}

/*
 * The customer's "order placed" email to send, or why it can no longer be sent.
 * The address is the order's own snapshot, so a signed-in customer who changed
 * their account email since still gets the email at the address they ordered
 * with, which is the one dispatch hashed. Once every shop order has been cancelled
 * or rejected, each has its own email with the same link, and "we got your order"
 * would arrive after them.
 */
function orderSendable(row: ClaimedRow, order: OrderEmail | null): Ready | { reason: string } {
  if (!order) return { reason: 'order_missing' }
  if (!order.live) return { reason: 'superseded' }
  if (order.email === null) return { reason: 'recipient_unreachable' }
  if (!sameAddress(order.email, row.to_address_hash)) return { reason: 'address_changed' }
  return { to: order.email, values: { ...customerOrderValues(order), ...supportValues() } }
}

/*
 * The customer's "accepted" or "rejected" email of one shop order, or why it can no
 * longer be sent. The address is the order's own snapshot, as for the order-placed
 * email. A rejection email needs the shop order's rejection reason, which a shop
 * order that was rejected always has (`shop_orders_rejected_check`).
 */
function shopOrderCustomerSendable(
  row: ClaimedRow,
  data: ShopOrderCustomerEmail | null,
  template: EmailTemplate
): Ready | { reason: string } {
  if (!data) return { reason: 'order_missing' }
  // A late rejection or a cancellation follows an acceptance (05 §6.1): an "accepted" email that
  // has not left yet then would reach the customer after, or without, the news that matters, so
  // the rejected or cancelled email alone says it.
  if (
    template === 'shop_order.accepted.customer' &&
    (data.status === 'rejected' || data.status === 'cancelled')
  ) {
    return { reason: 'superseded' }
  }
  if (template === 'shop_order.rejected.customer' && data.rejectionReason === null) {
    return { reason: 'order_missing' }
  }
  // The cancellation and the receipt say what holds now; a hand correction may undo the cash.
  if (template === 'shop_order.cancelled.customer' && data.status !== 'cancelled') {
    return { reason: 'superseded' }
  }
  if (template === 'payment.cod_collected.customer' && data.codCollectedMinor === null) {
    return { reason: 'superseded' }
  }
  if (data.order.email === null) return { reason: 'recipient_unreachable' }
  if (!sameAddress(data.order.email, row.to_address_hash)) return { reason: 'address_changed' }
  return { to: data.order.email, values: { ...shopOrderCustomerValues(data), ...supportValues() } }
}

/*
 * The customer's email of a rejection of some items, or why it can no longer be sent: once the shop
 * order is rejected whole or cancelled, that news alone matters, as for the "accepted" email.
 */
function itemsRejectedSendable(
  row: ClaimedRow,
  { data, rejection }: Extract<Recipient, { kind: 'items_rejected_customer' }>
): Ready | { reason: string } {
  if (!data || !rejection || rejection.shopOrderId !== data.shopOrder.id) {
    return { reason: 'order_missing' }
  }
  if (data.status === 'rejected' || data.status === 'cancelled') return { reason: 'superseded' }
  if (data.order.email === null) return { reason: 'recipient_unreachable' }
  if (!sameAddress(data.order.email, row.to_address_hash)) return { reason: 'address_changed' }
  return {
    to: data.order.email,
    values: { ...itemsRejectedCustomerValues(data, rejection), ...supportValues() },
  }
}

/*
 * The customer's email of a parcel's step, or why it can no longer be sent: its row and
 * shop order must still exist, and the row must still give this template (a row is never
 * changed, so anything else is a bug); then the order's address, as above.
 */
function shipmentCustomerSendable(
  row: ClaimedRow,
  recipient: Extract<Recipient, { kind: 'shipment_customer' }>,
  template: EmailTemplate
): Ready | { reason: string } {
  const { data, step } = recipient
  if (!data || !step || step.shopOrderId !== data.shopOrder.id) return { reason: 'order_missing' }
  if (shipmentTemplateOf(step.event, step.trackingCorrected) !== template) {
    throw new InvariantViolation(`notification_deliveries ${row.id} names another step's template`)
  }
  // A step's email still queued when the parcel's journey ended in a cancellation (the return
  // to origin) would reach the customer after the news that matters, as for 6b-i's "accepted".
  if (data.status === 'cancelled') return { reason: 'superseded' }
  if (data.order.email === null) return { reason: 'recipient_unreachable' }
  if (!sameAddress(data.order.email, row.to_address_hash)) return { reason: 'address_changed' }
  return {
    to: data.order.email,
    values: { ...shipmentCustomerValues(data, step), ...supportValues() },
  }
}

/*
 * A shop's "new order" email to send, or why it can no longer be sent: to the
 * shop's contact address when the row names the shop, and otherwise to the
 * owner the row names, who must still be the shop's owner and reachable. A shop
 * order cancelled or rejected meanwhile is not new: the shop would pack it.
 */
function shopOrderSendable(
  row: ClaimedRow,
  recipient: Extract<Recipient, { kind: 'shop_order' }>
): Ready | { reason: string } {
  const { shopOrder, shop, owner } = recipient
  if (!shopOrder || !shop) return { reason: 'order_missing' }
  if (!shopOrder.live) return { reason: 'superseded' }
  const address = shopAddress(row, shop, owner)
  if ('reason' in address) return address
  return { to: address.to, values: shopOrderValues(shopOrder, shop) }
}

// A shop email's address: the contact address for the row that names the shop, otherwise
// the owner the row names, who must still be the shop's owner and reachable.
function shopAddress(
  row: ClaimedRow,
  shop: ShopContact,
  owner: AccountEmail | null
): { to: string } | { reason: string } {
  let to: string
  if (row.shop_id !== null) {
    to = shop.contactEmail
  } else {
    // Ownership transfer is R2 (FR-SHOP-009); the check keeps the order's lines and total from
    // reaching a former owner once it exists.
    if (row.recipient_user_id !== shop.ownerUserId || !owner?.reachable) {
      return { reason: 'recipient_unreachable' }
    }
    to = owner.email
  }
  if (!sameAddress(to, row.to_address_hash)) return { reason: 'address_changed' }
  return { to }
}

/*
 * The shop's COD-outcome reminder to send, or why it can no longer be sent (R1-S part
 * 6e-ii). It is time-bound (05 §8.14): when the step it asks for has been recorded since,
 * or the shop order has ended, the row fails `superseded` and nothing is sent. Its
 * addresses are those of the "new order" email.
 */
function codReminderSendable(
  row: ClaimedRow,
  recipient: Extract<Recipient, { kind: 'shop_reminder' }>,
  missing: 'collection' | 'delivery'
): Ready | { reason: string } {
  const { shopOrder, shop, owner, cod } = recipient
  if (!shopOrder || !shop || !cod) return { reason: 'order_missing' }
  if (cod.missing !== missing) return { reason: 'superseded' }
  const address = shopAddress(row, shop, owner)
  if ('reason' in address) return address
  return { to: address.to, values: codReminderValues(shopOrder, shop, cod) }
}

// The shop's notice of a customer's cancellation: the order's number and its page.
function shopCancelledSendable(
  row: ClaimedRow,
  recipient: Extract<Recipient, { kind: 'shop_cancelled' }>
): Ready | { reason: string } {
  const { shopOrder, shop, owner, parcel } = recipient
  if (!shopOrder || !shop) return { reason: 'order_missing' }
  // "Do not hand it over" only while the courier is still being asked.
  if (
    row.template === 'shop_order.cancellation_requested.shop' &&
    !(parcel?.status === 'booked' && parcel.cancelRequestedBy === 'shop_order')
  ) {
    return { reason: 'superseded' }
  }
  const address = shopAddress(row, shop, owner)
  if ('reason' in address) return address
  return { to: address.to, values: shopCancelledValues(shopOrder, shop) }
}

// Where a returned parcel has nothing left for the shop to confirm.
const PARCEL_OVER: ReadonlySet<string> = new Set(['returned_to_origin', 'delivered', 'cancelled'])

/*
 * The shop's notice of what a courier did (05 §6.3), or why it can no longer be sent. It asks for a
 * step, so it is time-bound (05 §8.14): once the failed booking was cancelled, the return recorded
 * or the shop order ended, the row fails `superseded`.
 */
function parcelNoticeSendable(
  row: ClaimedRow,
  recipient: Extract<Recipient, { kind: 'shop_parcel' }>,
  template: EmailTemplate
): Ready | { reason: string } {
  const { shopOrder, shop, owner, parcel } = recipient
  if (!shopOrder || !shop || !parcel) return { reason: 'order_missing' }
  const waiting =
    template === 'shop_order.booking_failed.shop'
      ? parcel.status === 'booking_failed'
      : !PARCEL_OVER.has(parcel.status)
  if (parcel.ended || !waiting) return { reason: 'superseded' }
  const address = shopAddress(row, shop, owner)
  if ('reason' in address) return address
  return { to: address.to, values: parcelNoticeValues(shopOrder, shop, parcel) }
}

/*
 * The customer's reply email to send, or why it can no longer be sent: the conversation must
 * still exist, still be waiting (not read, not stopped, chat on, the shop `active`, this claim
 * the stored one) and its open link not have expired (`replyLinkExpired`), have someone to write
 * to, and that someone's address must be the one dispatch hashed. The links and the "no other
 * follows" line come from the rows as they are now.
 */
function replyWaitingSendable(
  row: ClaimedRow,
  recipient: Extract<Recipient, { kind: 'reply_waiting' }>,
  payload: ChatReplySend
): Ready | { reason: string } {
  const { data, shop } = recipient
  if (!data || !shop) return { reason: 'recipient_unreachable' }
  if (!data.waiting || replyLinkExpired(payload.claimed_at)) return { reason: 'superseded' }
  if (!data.recipient) return { reason: 'recipient_unreachable' }
  if (!sameAddress(data.recipient.email, row.to_address_hash)) return { reason: 'address_changed' }
  const email = replyWaitingValues({
    email: data,
    shop,
    claimedAt: payload.claimed_at,
    last: payload.last,
  })
  return { to: data.recipient.email, values: email.values, listUnsubscribe: email.listUnsubscribe }
}

/*
 * The shop's email of chats that wait, or why it can no longer be sent: to the shop's contact
 * address when the row names the shop, and otherwise to the owner the row names, as the "new
 * order" email (`shopAddress`); and the chats must still be waiting.
 */
function messagesWaitingSendable(
  row: ClaimedRow,
  recipient: Extract<Recipient, { kind: 'messages_waiting' }>
): Ready | { reason: string } {
  const { data, shop, owner } = recipient
  if (!shop) return { reason: 'recipient_unreachable' }
  if (!data.waiting) return { reason: 'superseded' }
  const address = shopAddress(row, shop, owner)
  if ('reason' in address) return address
  const email = messagesWaitingValues({ email: data, shop })
  return { to: address.to, values: email.values, listUnsubscribe: email.listUnsubscribe }
}

function sendable(
  row: ClaimedRow,
  recipient: Recipient,
  payload: SendPayload,
  template: EmailTemplate
): Ready | { reason: string } {
  if (recipient.kind === 'token' && payload.event === 'user_token.issued') {
    return tokenSendable(row, recipient.token, payload)
  }
  if (recipient.kind === 'chat_code' && payload.event === 'chat_code.issued') {
    return chatCodeSendable(row, recipient.code, payload)
  }
  if (
    recipient.kind === 'reply_waiting' &&
    payload.event === 'chat.reply_waiting' &&
    template === 'chat.reply_waiting.customer'
  ) {
    return replyWaitingSendable(row, recipient, payload)
  }
  if (recipient.kind === 'messages_waiting' && template === 'chat.messages_waiting.shop') {
    return messagesWaitingSendable(row, recipient)
  }
  if (recipient.kind === 'account') return accountSendable(row, recipient.account, template)
  if (recipient.kind === 'order' && template === 'order.placed.customer') {
    return orderSendable(row, recipient.order)
  }
  if (recipient.kind === 'shop_order' && template === 'shop_order.placed.shop') {
    return shopOrderSendable(row, recipient)
  }
  if (recipient.kind === 'shop_order_customer' && SHOP_ORDER_CUSTOMER_TEMPLATES.has(template)) {
    // "It is still on its way" is wrong once it arrived, turned back or was cancelled after all.
    if (
      template === 'shop_order.cancellation_declined.customer' &&
      (recipient.data?.status === 'cancelled' || !STILL_COMING.has(recipient.parcel?.status ?? ''))
    ) {
      return { reason: 'superseded' }
    }
    return shopOrderCustomerSendable(row, recipient.data, template)
  }
  if (
    recipient.kind === 'items_rejected_customer' &&
    template === 'shop_order.items_rejected.customer'
  ) {
    return itemsRejectedSendable(row, recipient)
  }
  if (recipient.kind === 'shipment_customer') {
    return shipmentCustomerSendable(row, recipient, template)
  }
  if (
    recipient.kind === 'shop_cancelled' &&
    (template === 'shop_order.cancelled.shop' ||
      template === 'shop_order.cancellation_requested.shop')
  ) {
    return shopCancelledSendable(row, recipient)
  }
  if (
    recipient.kind === 'shop_parcel' &&
    (template === 'shop_order.booking_failed.shop' ||
      template === 'shop_order.parcel_returned.shop')
  ) {
    return parcelNoticeSendable(row, recipient, template)
  }
  if (recipient.kind === 'shop_reminder' && payload.event === 'shop_order.cod_outcome_reminder') {
    return codReminderSendable(row, recipient, payload.missing)
  }
  throw new InvariantViolation('notifications.send_email read a recipient of another event')
}

// Renders and sends, outside any transaction: the port's guard throws inside one (docs/03 §8.3).
async function send(
  template: EmailTemplate,
  deliveryId: string,
  ready: Ready,
  requestId: string | null
) {
  const rendered = await renderEmail(template, ready.values)
  const sender = await app.container.make(EmailSender)
  return sender.send(
    {
      to: ready.to,
      template,
      idempotencyKey: deliveryId,
      ...rendered,
      ...(ready.listUnsubscribe ? { listUnsubscribe: ready.listUnsubscribe } : {}),
    },
    { requestId, timeoutMs: SEND_TIMEOUT_MS }
  )
}

export async function sendEmail(payload: SendPayload): Promise<SendOutcome> {
  const claim = await jobTx(async (trx) => {
    const claimed = await trx.rawQuery(
      `UPDATE notification_deliveries SET attempts = attempts + 1
        WHERE id = ? AND status = 'queued'
        RETURNING id, template, recipient_user_id, shop_id, to_address_hash`,
      [payload.delivery_id]
    )
    const row: ClaimedRow | undefined = claimed.rows[0]
    if (row) return { row, recipient: await readRecipient(payload, row, trx) }
    const found = await trx
      .from('notification_deliveries')
      .where('id', payload.delivery_id)
      .select('id')
      .first()
    return found ? ('not_queued' as const) : ('missing' as const)
  })
  // Already sent or failed by another run: nothing to do.
  if (claim === 'not_queued') return { kind: 'not_queued' }
  if (claim === 'missing') {
    notSent(payload.delivery_id, 'delivery_missing', payload.request_id)
    return { kind: 'missing' }
  }
  const { row, recipient } = claim
  const template = row.template
  if (!isEmailTemplate(template)) {
    throw new InvariantViolation(`notification_deliveries ${row.id} names an unknown template`)
  }
  assertSameRecipient(row, recipient)

  const ready = sendable(row, recipient, payload, template)
  if ('reason' in ready) {
    await markFailed(row.id, ready.reason)
    notSent(row.id, ready.reason, payload.request_id)
    return { kind: 'failed', reason: ready.reason }
  }

  let sent: EmailSent
  try {
    sent = await send(template, row.id, ready, payload.request_id)
  } catch (error) {
    if (error instanceof EmailNotSent && error.permanent) {
      await markFailed(row.id, error.reason)
      notSent(row.id, error.reason, payload.request_id)
      return { kind: 'failed', reason: error.reason }
    }
    await recordError(row.id, errorReason(error))
    throw error
  }
  await markSent(row.id, sent.providerMessageId)
  return { kind: 'sent', providerMessageId: sent.providerMessageId }
}
