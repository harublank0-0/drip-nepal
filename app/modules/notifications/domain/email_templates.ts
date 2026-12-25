/*
 * The email templates (docs/04a §14.3 `notification_deliveries.template`,
 * docs/09 §11.2). Each name matches `notification_deliveries_template_check`
 * and has two Edge files under resources/views/emails/, at the name with
 * its dots as folders: `identity.password_reset` is
 * `emails/identity/password_reset.html.edge`, the HTML part, and
 * `emails/identity/password_reset.text.edge`, the plain-text part
 * (AC-FR-NOT-001-3). Its English text is in resources/lang/en/emails.json
 * under the same name, and `<name>.subject` is the subject.
 *
 * - `identity.password_reset`: a `password_reset` token's link to
 *   `/reset-password`. The invitation of `platform:create-admin` is such a
 *   token (docs/09 §9.1), so the copy reads for both.
 * - `identity.mfa_enrollment`: an `mfa_enrollment` token's link to `/mfa`
 *   (docs/07 §3.9).
 * - `identity.email_verification`: an `email_verification` token's link to
 *   `/verify-email` (docs/08 §2.3; 02 J-04 step 4), sent by `signUp` and
 *   `resendEmailVerification`.
 * - `identity.account_exists`: the "account already exists" notice of a
 *   signup with a registered email (AC-FR-IAM-001-2), with a link to
 *   `/login` and no token.
 * - `identity.password_changed`: the "your password was changed" notice of
 *   `resetPassword` and `changePassword` (AC-J18-06, FR-NOT-001; M1 part
 *   4), with a link to `/forgot-password` and no token.
 * - `identity.sessions_revoked`: the "sessions revoked" notice of
 *   `revokeAllSessions` and the `reauth` lockout (01 AC-FR-NOT-001-1; M1
 *   part 4), with a link to `/forgot-password` and no token.
 * - `identity.mfa_enabled`: the "two-step verification turned on" notice of
 *   `confirmTotpEnrollment` (docs/07 §3.9; M1 part 5), with a link to
 *   `/forgot-password` and no token.
 * - `identity.deletion_requested`: the "deletion request received" notice of
 *   `requestAccountDeletion` (01 AC-FR-IAM-009-1, AC-FR-NOT-001-1; M1 part
 *   6a), with a link to the privacy notice and no token: the account is
 *   closed, so a password reset would do nothing, and the holder who did
 *   not ask contacts support.
 * - `chat.code`: the 6-digit code of `requestChatCode` (07 §3.8 "Chat's email code"; chat part
 *   C3), to a guest's address, with no account, shop or link: the code, that it works once and
 *   only for the minutes after it was asked for (`chat.code.expiry`), that it is entered only on
 *   the chat page and that nobody from DripNepal or a shop will ask for it (`chat.code.keep`),
 *   and that whoever did not ask for it can ignore it. The subject does not hold the code, since
 *   a lock screen shows it.
 * - `chat.reply_waiting.customer` and `chat.messages_waiting.shop`: chat's two reply emails (06
 *   §13.8 "Reply emails"; 07 §3.8 "Chat's emailed links", §5.2 rule 6; chat part C4), which say
 *   that an answer or messages wait and never what they say. The first goes to a customer's
 *   account or to the address a guest typed: the shop, what the chat's latest card is about (a
 *   product's title, or only "an order", never its number), a link that opens that chat for
 *   `CHAT_LINK_DAYS` days, a link that stops the emails, and for a guest also that the link opens
 *   the chat for whoever has it and what to do for somebody who asked the shop nothing; the last
 *   email that an unproved address may get also says that no other follows. The second goes to
 *   the shop's owner and contact address: how many chats wait, the newest of them
 *   (`SHOP_EMAIL_CHATS_MAX`) by the name the Messages page shows ("(guest)" after a guest's, "A
 *   guest" or "A customer" for a typed name that looks like a link, an address or a number) and
 *   what each is about, a link to the unread chats, and a link that stops the shop's chat emails.
 *   The open link and both stop links are signed when the email is rendered, and every link
 *   depends on the event alone, so a retry renders the same email; both emails name their stop
 *   link in `List-Unsubscribe`. The shop's name and a product's title are cleaned of line breaks
 *   and direction marks.
 * - `order.placed.customer`: the "order placed" email of `placeOrder` (01
 *   AC-FR-NOT-002-1; R1-S part 4f-iii), one for the whole order, grouped by
 *   shop: each shop's lines, delivery fee, total (the cash to pay at the door
 *   for that parcel) and delivery estimate, then the grand total. It names no
 *   recipient and no street. It links the order's tracking page (R1-S part
 *   5b): a guest's order by a signed link that works for 90 days
 *   (`/track/open/{token}`), an account's by `/track/{number}`.
 * - `shop_order.placed.shop`: the "new order" email of one shop order
 *   (AC-FR-NOT-002-2; part 4f-iii), to the shop owner and to the shop's
 *   contact address: the shop order's lines and total, the delivery
 *   district, and a link to the shop's seller area. No customer contact data
 *   (docs/07 §5.2).
 * - `shop_order.accepted.customer`: the "accepted" email of `acceptShopOrder`
 *   (01 AC-FR-NOT-002-1; R1-S part 6b-i), to the customer of the order, for one
 *   shop order: its lines and total (the cash to pay when the parcel arrives),
 *   and the same order link as the order-placed email.
 * - `shop_order.rejected.customer`: the "rejected" email of `rejectShopOrder`,
 *   to the customer, for one shop order: the reason as a label, its lines, the
 *   assurance that nothing is owed, and the order link. The vendor's note is not
 *   in it.
 * - `shop_order.items_rejected.customer`: the "partly rejected" email of `rejectShopOrder`,
 *   to the customer: the units the shop could not supply and the reason as a label, what
 *   still comes and the cash to pay for it, and the order link. Never the vendor's note.
 * - The customer's emails of a parcel's steps (01 AC-FR-NOT-002-1; 05 §6.3; R1-S part
 *   6d-iii), each for one shop order and with the same order link and lines:
 *   `shipment.shipped.customer` (the courier and the tracking number and link),
 *   `shipment.tracking_updated.customer` (the corrected ones), `shipment.delivered.customer`
 *   (the last day to ask for a return), `shipment.delivery_failed.customer` (why, and to
 *   contact the shop), `shipment.reattempt.customer`, `shipment.returning.customer`.
 * - `shop_order.cancelled.customer`: a shop order cancelled: by the customer before
 *   dispatch, or by the return to origin, which says the parcel went back; nothing is owed.
 * - `shop_order.cancelled.shop`: the customer cancelled a shop order before dispatch,
 *   to the owner and the contact address as the "new order" email: do not send it.
 * - `shop_order.cancellation_requested.shop`: the customer asked to cancel a parcel the
 *   courier is booked for: do not hand it over.
 * - `shop_order.cancellation_declined.customer`: the courier could not cancel it.
 * - `shop_order.booking_failed.shop`: the courier refused the booking for good, and why, or staff
 *   settled one of unknown outcome as failed: book it again (05 §6.3), to the owner and the
 *   contact address as the "new order" email.
 * - `shop_order.parcel_returned.shop`: the courier says a returned parcel is back at the shop:
 *   confirm it, which restocks its items and ends the order (05 §6.3), to the same.
 * - `payment.cod_collected.customer`: the receipt of the cash paid at the door (01
 *   AC-FR-NOT-002-1): the order number, the lines, the amount paid and the shop.
 * - `shop_order.record_cash_reminder.shop` and `shop_order.record_delivery_reminder.shop`:
 *   the shop's reminder of a COD outcome not recorded 24 hours after the step that left it
 *   open (01 AC-FR-PAY-001-3; 05 §8.9; R1-S part 6e-ii), to the owner and the contact
 *   address as the "new order" email: the cash of a delivered parcel, or the delivery of a
 *   parcel whose cash is recorded. The order number, the cash due, the date of the step,
 *   and a link to the order's page. No customer contact data (docs/07 §5.2).
 */
export const EMAIL_TEMPLATES = [
  'identity.password_reset',
  'identity.mfa_enrollment',
  'identity.email_verification',
  'identity.account_exists',
  'identity.password_changed',
  'identity.sessions_revoked',
  'identity.mfa_enabled',
  'identity.deletion_requested',
  'chat.code',
  'chat.reply_waiting.customer',
  'chat.messages_waiting.shop',
  'order.placed.customer',
  'shop_order.placed.shop',
  'shop_order.accepted.customer',
  'shop_order.rejected.customer',
  'shop_order.items_rejected.customer',
  'shipment.shipped.customer',
  'shipment.tracking_updated.customer',
  'shipment.delivered.customer',
  'shipment.delivery_failed.customer',
  'shipment.reattempt.customer',
  'shipment.returning.customer',
  'shop_order.cancelled.customer',
  'shop_order.cancelled.shop',
  'shop_order.cancellation_requested.shop',
  'shop_order.cancellation_declined.customer',
  'shop_order.booking_failed.shop',
  'shop_order.parcel_returned.shop',
  'payment.cod_collected.customer',
  'shop_order.record_cash_reminder.shop',
  'shop_order.record_delivery_reminder.shop',
] as const
export type EmailTemplate = (typeof EMAIL_TEMPLATES)[number]

export const isEmailTemplate = (value: string): value is EmailTemplate =>
  (EMAIL_TEMPLATES as readonly string[]).includes(value)

/*
 * The customer's email of a parcel's step (R1-S part 6d-iii; 05 §6.3): by the
 * `shipment_events` row's `event`, the shop's own (`shipped`, its correction marked
 * `tracking_corrected`, `delivered`, `delivery_failed`, `reattempt`, `returning`) or a
 * courier's (`picked_up` is the parcel leaving with the courier). Any other step has none:
 * `packed` (05 §6.3: no email), a booking's, `in_transit`, `out_for_delivery`, and
 * `returned_to_origin`, whose news is the shop order's cancellation email.
 */
export function shipmentTemplateOf(
  event: string,
  trackingCorrected: boolean
): EmailTemplate | null {
  switch (event) {
    case 'shipped':
      return trackingCorrected ? 'shipment.tracking_updated.customer' : 'shipment.shipped.customer'
    case 'picked_up':
      return 'shipment.shipped.customer'
    case 'delivered':
      return 'shipment.delivered.customer'
    case 'delivery_failed':
      return 'shipment.delivery_failed.customer'
    case 'reattempt':
      return 'shipment.reattempt.customer'
    case 'returning':
      return 'shipment.returning.customer'
    default:
      return null
  }
}
