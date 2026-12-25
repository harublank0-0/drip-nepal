/*
 * The payloads of the queues the `notifications` module hosts (docs/03 §9,
 * docs/09 §2.3 rule 4). Senders reach them by name through `sendJob`;
 * nothing imports this module. `sendJob` adds the envelope every payload
 * carries, `request_id` and `causation_id` (`JobEnvelope`, docs/09 §7.4
 * item 5), so the types here list only the queue's own keys.
 */

/*
 * A single-use token of `user_tokens` was issued and must be emailed
 * (proposed event name). The payload carries the row ID and the raw token
 * encrypted with the application `encryption` service for the purpose
 * `email_token:<purpose>` and the token's own lifetime, never the raw
 * token or the address (docs/07 §3.8 rules 1 and 2). The handler reads the
 * purpose and the recipient from the row. Its event ID is the row ID.
 */
export type UserTokenIssued = {
  event: 'user_token.issued'
  user_token_id: string
  token_enc: string
}

/*
 * A guest asked for a 6-digit code to open their chats in another browser, by `requestChatCode`
 * (docs/07 §3.8 "Chat's email code"; chat part C3; proposed event name). The payload carries the
 * `chat_email_codes` row's ID and the code encrypted with the application `encryption` service
 * for the purpose `email_token:chat_code` and the code's own 10 minutes, never the code or the
 * address in clear, and it names the code `token_enc` so that the log redaction and the retention
 * of the token queues hold for it as they do for a token (07 §3.8 rules 1 to 3). The handlers read
 * the address and whether the code still works from the row, and send nothing when no conversation
 * without an account has that address. Its event ID is the row's ID.
 */
export type ChatCodeIssued = {
  event: 'chat_code.issued'
  chat_email_code_id: string
  token_enc: string
}

/*
 * Someone signed up with an email that already has an account, whose
 * holder gets the "account already exists" email instead of a verification
 * email (AC-FR-IAM-001-2; M1 part 2a). The event has no row of its own, so
 * `signUp` gives it a random `event_id`, which the delivery row's
 * `dedupe_key` names: a replayed job sends nothing new. The payload carries
 * the account's ID only; the handlers read the address when they run.
 */
export type SignupAttempted = {
  event: 'user.signup_attempted'
  event_id: string
  user_id: string
}

/*
 * The password of an account was changed, by `resetPassword` or
 * `changePassword` (AC-J18-06, AC-FR-IAM-004-4, AC-FR-IAM-005-4; M1 part
 * 4): the holder gets the "your password was changed" email, with a link to
 * reset it if the change was not theirs. Like `user.signup_attempted`, the
 * event has no row of its own, so the sender gives it a random `event_id`
 * for the delivery row's `dedupe_key`, and the payload carries the
 * account's ID only.
 */
export type PasswordChanged = {
  event: 'user.password_changed'
  event_id: string
  user_id: string
}

/*
 * The sessions of an account were signed out, by `revokeAllSessions` ("sign
 * out of all devices") or by the `reauth` lockout, the 10th wrong password
 * re-entry in 24 h (01 AC-FR-NOT-001-1 "sessions revoked"; M1 part 4): the
 * holder learns of it even when someone else did it with a stolen session,
 * with a link to reset the password. A random `event_id`, as for the other
 * notices; the payload carries the account's ID only.
 */
export type SessionsRevoked = {
  event: 'user.sessions_revoked'
  event_id: string
  user_id: string
}

/*
 * Two-step verification was turned on for a staff account, by
 * `confirmTotpEnrollment` (docs/07 §3.9; M1 part 5): the holder learns of
 * it, with a link to reset the password if it was not them. Its `event_id`
 * is the consumed `mfa_enrollment` token's row ID, so one enrolment window
 * gives at most one email; the payload carries the account's ID only.
 */
export type MfaEnabled = {
  event: 'user.mfa_enabled'
  event_id: string
  user_id: string
}

/*
 * The holder asked for the account to be deleted, by
 * `requestAccountDeletion` (01 AC-FR-IAM-009-1, AC-FR-NOT-001-1 "deletion
 * request received"; M1 part 6a): the account is closed and every session
 * ends, so the email tells the holder what happens next and what to do if
 * it was not them. A random `event_id`, as for the other notices; the
 * payload carries the account's ID only. The account is `deactivated` by
 * then, which is still reachable (only an anonymised one is not).
 */
export type DeletionRequested = {
  event: 'user.deletion_requested'
  event_id: string
  user_id: string
}

// The events about an account that carry no token, each with its own template.
export type AccountNotice =
  | SignupAttempted
  | PasswordChanged
  | SessionsRevoked
  | MfaEnabled
  | DeletionRequested

/*
 * An order was placed, by `placeOrder` (01 AC-FR-NOT-002-1 "order placed (one
 * email, grouped by shop)", AC-FR-CHK-005-3; 05 §4.3 step 9, §4.7; R1-S part
 * 4f-iii): the customer gets one email for the whole order, whatever the
 * number of shops. The event is the order's own placement, so its event ID is
 * the order's ID, and a replay inserts no second delivery row. The payload
 * carries the order's ID only: the recipient's address and the order's lines
 * are read when the handlers run, never taken from the job (docs/07 §3.8,
 * 09 §7.2).
 */
export type OrderPlaced = {
  event: 'order.placed'
  order_id: string
}

/*
 * One shop's part of a placed order (01 AC-FR-NOT-002-2 "the shop owner and
 * shop contact address are emailed on new order"; 05 §4.3 step 9, §4.7; R1-S
 * part 4f-iii): `placeOrder` sends one per shop order, so each shop is told
 * of its own parcel. Its event ID is the shop order's ID; the payload carries
 * that ID only.
 */
export type ShopOrderPlaced = {
  event: 'shop_order.placed'
  shop_order_id: string
}

/*
 * The vendor accepted a shop order, by `acceptShopOrder` (01 AC-FR-NOT-002-1
 * "accepted"; 02 J-12 step 4, AC-J12-03; R1-S part 6b-i): the customer gets one
 * email for that shop order, so a two-shop order that two shops accept sends two.
 * Its event ID is the shop order's ID, which the sender's transaction makes once, so
 * a replay inserts no second delivery row. The payload carries that ID only: the
 * address and the lines are read when the handlers run (docs/07 §3.8, 09 §7.2).
 */
export type ShopOrderAccepted = {
  event: 'shop_order.accepted'
  shop_order_id: string
}

/*
 * The vendor rejected a shop order, whole, by `rejectShopOrder` (01 AC-FR-NOT-002-1
 * "fully or partly rejected"; 02 J-12 step 5; R1-S part 6b-i): the customer gets one
 * email for that shop order, with the reason as a label, never the vendor's note.
 * The event ID and the payload are as for `shop_order.accepted`.
 */
export type ShopOrderRejected = {
  event: 'shop_order.rejected'
  shop_order_id: string
}

/*
 * The vendor rejected some units of a shop order and keeps the rest, by `rejectShopOrder` (01
 * AC-FR-NOT-002-1 "fully or partly rejected"; 05 §8.7; 02 J-12 step 6): the customer gets one email
 * for each such rejection, which also says that the rest is confirmed. Its event ID is the
 * `order_events` row's, since a shop order can lose items more than once.
 */
export type ShopOrderItemsRejected = {
  event: 'shop_order.items_rejected'
  shop_order_id: string
  order_event_id: string
}

/*
 * A step of a parcel's journey the customer is told of (01 AC-FR-NOT-002-1; 05 §6.3; R1-S
 * part 6d-iii): its `shipment_events` row, from the shop's `recordFulfillmentEvent` or a
 * courier's update. The template follows from the row (`shipmentTemplateOf`): shipped, the
 * tracking corrected, delivered, a failed attempt, another attempt, on its way back; a row of
 * another step (packed, a booking's) gives no email. Its event ID is the row's ID, so each
 * failed attempt has its own email.
 */
export type ShipmentUpdated = {
  event: 'shipment.updated'
  shop_order_id: string
  shipment_event_id: string
}

// A shop order cancelled after acceptance; in R1-S only the return to origin (`undeliverable`).
export type ShopOrderCancelled = {
  event: 'shop_order.cancelled'
  shop_order_id: string
}

// A customer cancelled a shop order before dispatch: the shop's notice not to send it.
export type ShopOrderCustomerCancelled = {
  event: 'shop_order.customer_cancelled'
  shop_order_id: string
}

// A customer asked to cancel a booked parcel: the shop's notice not to hand it over.
export type ShopOrderCancellationRequested = {
  event: 'shop_order.cancellation_requested'
  shop_order_id: string
  // The `order_events` row: a parcel can be asked about again, and each time has its emails.
  order_event_id: string
}

/*
 * What a courier did that the shop must act on (05 §6.3): it refused the booking for good, so the
 * parcel is not booked, or it brought a returned parcel back, which only the shop can record. The
 * event ID is the shipment's ID, so each reaches each of the shop's addresses at most once for a
 * parcel, however often the courier repeats it; a parcel booked again is a new shipment.
 */
export type ShopOrderParcelNotice = {
  event: 'shop_order.booking_failed' | 'shop_order.parcel_returned'
  shop_order_id: string
  shipment_id: string
}

// The courier could not cancel it, or had it already: the customer is told.
export type ShopOrderCancellationDeclined = {
  event: 'shop_order.cancellation_declined'
  shop_order_id: string
  order_event_id: string
}

// The COD payment recorded as collected: the customer's receipt.
export type CodCollected = {
  event: 'payment.cod_collected'
  shop_order_id: string
}

/*
 * The shop's reminder of a COD outcome it has not recorded (01 AC-FR-PAY-001-3; 02 AC-J13-11,
 * AC-J13-14; 05 §8.9; R1-S part 6e-ii), sent by `orders.cod_outcome_reminder` 24 hours
 * after the step that left it open. `missing` names the step: the cash of a delivered
 * parcel (`collection`), or the delivery of a parcel whose cash is recorded (`delivery`);
 * each has its own template. Its event ID is the shop order's ID, so each step reaches
 * each of the shop's addresses at most once.
 */
export type ShopOrderCodReminder = {
  event: 'shop_order.cod_outcome_reminder'
  shop_order_id: string
  missing: 'collection' | 'delivery'
}

/*
 * An answer waits in a chat for the customer, who has not read it (chat part C4; docs/06 §13.8
 * "Reply emails"; proposed event name): `messaging.message_waiting` claimed the email under the
 * conversation's row, so the claim and this event are one transaction. `claimed_at` is the
 * `customer_emailed_at` just stored, as text with its microseconds, and the handlers ask whether it
 * is still the stored one (an outage sends only the newest email). `last` is true when this claim
 * is the third of an address that nobody has proved, which the email then says. The payload holds
 * IDs and times only: the address, the name and the text are read when the handlers run (docs/07
 * §3.8, 09 §7.2). The event ID is random, since the claim is its own event.
 */
export type ChatReplyWaiting = {
  event: 'chat.reply_waiting'
  event_id: string
  conversation_id: string
  claimed_at: string
  last: boolean
}

/*
 * Customers' messages wait in the chats of a shop (chat part C4): one event for the whole shop,
 * claimed under the shop's `shop_chat_emails` row, so two chats of one shop give one email. The
 * payload is as for `chat.reply_waiting`, and names the shop, not a chat: the handlers read which
 * chats wait.
 */
export type ChatMessagesWaiting = {
  event: 'chat.messages_waiting'
  event_id: string
  shop_id: string
  claimed_at: string
}

// The events of chat's reply emails (chat part C4), each with its own template.
export type ChatNotice = ChatReplyWaiting | ChatMessagesWaiting

// The events about a placed order, each with its own template.
export type OrderNotice =
  | OrderPlaced
  | ShopOrderPlaced
  | ShopOrderAccepted
  | ShopOrderRejected
  | ShopOrderItemsRejected
  | ShipmentUpdated
  | ShopOrderCancelled
  | ShopOrderCustomerCancelled
  | ShopOrderCancellationRequested
  | ShopOrderCancellationDeclined
  | ShopOrderParcelNotice
  | CodCollected
  | ShopOrderCodReminder

// The events `notifications.dispatch` turns into emails.
export type NotificationEvent =
  | UserTokenIssued
  | ChatCodeIssued
  | ChatNotice
  | AccountNotice
  | OrderNotice

/*
 * One `notification_deliveries` row to send (docs/04a §14.3): the row's ID
 * and the event it was dispatched for. The body is never stored, so
 * `notifications.send_email` renders it again from the event; for a token
 * email that means `token_enc`, which is why this queue keeps the token
 * retention of docs/07 §3.8 rule 2 too.
 */
export type SendEmail = NotificationEvent & { delivery_id: string }

/*
 * The event a text was dispatched for: the order's placement, or a parcel's
 * step, whose `shipment_event_id` names the `shipment_events` row. A job with
 * none is the order's text. A parcel's job names no order on purpose: a worker
 * of the release before, which knows the order's text alone, would send that
 * one for it; without `order_id` its job fails and is tried again.
 */
export type TextEvent = OrderPlaced | { event: 'shipment.updated'; shipment_event_id: string }

/*
 * One text to send (docs/04a §14.3): its `notification_deliveries` row and the
 * event it was dispatched for. IDs only: the number and the words are read from
 * the order or the parcel when `notifications.send_sms` runs.
 */
export type SendSms = { delivery_id: string } & TextEvent

declare module '#modules/platform/jobs' {
  interface JobPayloads {
    'notifications.dispatch': NotificationEvent
    'notifications.send_email': SendEmail
    'notifications.send_sms': SendSms
  }
}
