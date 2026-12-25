import { appUrl } from '#config/app'
import { hmacKeys } from '#config/crypto'
import { InvariantViolation } from '#exceptions/programming_errors'
import {
  ORDER_LINK_DAYS,
  orderLinkExpiry,
  signOrderLink,
  type CodOutcome,
  type ItemsRejectionEmail,
  type OrderEmail,
  type ParcelNotice,
  type OrderEmailLine,
  type ShipmentEventEmail,
  type ShopOrderCustomerEmail,
  type ShopOrderEmail,
} from '#modules/orders/queries'
import type { ShopContact } from '#modules/shops/queries'
import type { EmailValues } from '#modules/notifications/internal/render_email'
import { formatDateTime } from '#shared/format/date'
import { formatNPR } from '#shared/format/money'
import { bookingFailureLine } from '#shared/ui/courier_booking_failure'

/*
 * The values of the order emails (01 AC-FR-NOT-002-1, AC-FR-NOT-002-2,
 * AC-FR-CHK-004-4; docs/04a §14.3, 07 §5.2): the two of R1-S part 4f-iii, the
 * customer's "order placed" and the shop's "new order", and the customer's "accepted"
 * and "rejected" of part 6b-i. Each is made from the order's own rows when the email
 * is sent. The templates only print them, so money is already text (`formatNPR`,
 * docs/08 §5.11) and every count is a number. None of them has the recipient: no
 * name, phone or street is read for them (the customer's address snapshot holds them
 * encrypted, and this module is not on the field-decrypter allowlist, docs/07 §5.5).
 * The customer learns where the parcels go by the district alone, and a shop sees the
 * recipient only on the order itself (07 §5.2).
 */

// What an email prints of a line; the variant's label is empty for a default variant.
function lineValues(line: OrderEmailLine) {
  return {
    title: line.title,
    variantLabel: line.variantLabel,
    quantity: line.quantity,
    lineTotal: formatNPR(line.lineTotalMinor),
  }
}

/*
 * The order's page as the email links it (01 §4.7; R1-S parts 5b and 5c). A
 * guest has no account to sign in with, so a guest's order gets the signed link
 * `/track/open/{token}` (orders/domain/order_link.ts), which opens the tracking
 * page in any browser until `ORDER_LINK_DAYS` after the order was placed. An
 * account's order gets its account order page, `/account/orders/{number}` (part
 * 5c), which asks a signed-out customer to sign in and then returns them there
 * (`auth`'s `return_to`). Both depend on the order alone, so a retried send
 * renders the same link.
 */
function trackUrlOf(order: Pick<OrderEmail, 'customerUserId' | 'number' | 'placedAt'>): string {
  if (order.customerUserId !== null) {
    return new URL(`/account/orders/${order.number}`, appUrl).toString()
  }
  const token = signOrderLink(
    hmacKeys.orderLink.release(),
    order.number,
    orderLinkExpiry(order.placedAt)
  )
  return new URL(`/track/open/${token}`, appUrl).toString()
}

/*
 * `order.placed.customer`: one email for the order, grouped by shop. Each shop
 * order lists its lines, the delivery fee, its total (the cash to pay when that
 * parcel arrives) and the estimate as placed; the grand total follows. Values:
 * `number`, `grandTotal`, `trackUrl` (`trackUrlOf`), `shopOrders` (each
 * `number`, `shopName`, `lines`, `deliveryFee`, `total`, `estMinDays`,
 * `estMaxDays`), `trackDays` (`ORDER_LINK_DAYS`) for a guest's order only, whose
 * link expires, and, when the order's snapshot has it, `district`.
 */
export function customerOrderValues(order: OrderEmail): EmailValues {
  const values: EmailValues = {
    number: order.number,
    trackUrl: trackUrlOf(order),
    grandTotal: formatNPR(order.grandTotalMinor),
    shopOrders: order.shopOrders.map((shopOrder) => ({
      number: shopOrder.number,
      shopName: shopOrder.shopName,
      lines: shopOrder.lines.map(lineValues),
      deliveryFee: formatNPR(shopOrder.shippingFeeMinor),
      total: formatNPR(shopOrder.totalMinor),
      estMinDays: shopOrder.estMinDays,
      estMaxDays: shopOrder.estMaxDays,
    })),
  }
  if (order.customerUserId === null) values.trackDays = ORDER_LINK_DAYS
  if (order.districtName) values.district = order.districtName
  return values
}

// The order's page in the shop's seller area, which every order email to a shop links.
function sellerOrderLink(shopOrder: { number: string }, shop: ShopContact) {
  const path = `/seller/${encodeURIComponent(shop.slug)}/orders/${encodeURIComponent(shopOrder.number)}`
  return new URL(path, appUrl).toString()
}

/*
 * `shop_order.placed.shop`: one shop order for its shop. Values: `number` (the
 * shop order's), `shopName`, `lines`, `total` (what the courier collects),
 * `link` (the order's page in the seller area, where the shop accepts it) and,
 * when the order's snapshot has it, `district`.
 */
export function shopOrderValues(shopOrder: ShopOrderEmail, shop: ShopContact): EmailValues {
  const values: EmailValues = {
    number: shopOrder.number,
    shopName: shopOrder.shopName,
    lines: shopOrder.lines.map(lineValues),
    total: formatNPR(shopOrder.totalMinor),
    link: sellerOrderLink(shopOrder, shop),
  }
  if (shopOrder.districtName) values.district = shopOrder.districtName
  return values
}

/*
 * `shop_order.booking_failed.shop` and `shop_order.parcel_returned.shop`: `number`, `shopName`,
 * `link` (the order's page) and `reason`, the courier's refusal as the seller's order page words
 * it (`bookingFailureLine`), which the second does not print. Nothing about the customer (07 §5.2).
 */
export function parcelNoticeValues(
  shopOrder: ShopOrderEmail,
  shop: ShopContact,
  parcel: ParcelNotice
): EmailValues {
  return {
    ...shopCancelledValues(shopOrder, shop),
    reason: bookingFailureLine(parcel.failureCode),
  }
}

/*
 * `shop_order.record_cash_reminder.shop` and `shop_order.record_delivery_reminder.shop`
 * (R1-S part 6e-ii): `number`, `shopName`, `total` (the cash due on the COD payment),
 * `date` (when the parcel was delivered, or the cash recorded) and `link` (the order's page
 * in the seller area). Nothing about the customer (docs/07 §5.2).
 */
// The shop's notice of a cancellation by the customer: no customer contact data (07 §5.2).
export function shopCancelledValues(shopOrder: ShopOrderEmail, shop: ShopContact): EmailValues {
  return {
    number: shopOrder.number,
    shopName: shopOrder.shopName,
    link: sellerOrderLink(shopOrder, shop),
  }
}

export function codReminderValues(
  shopOrder: ShopOrderEmail,
  shop: ShopContact,
  cod: CodOutcome
): EmailValues {
  const at = cod.missing === 'collection' ? cod.deliveredAt : cod.collectedAt
  // `shipments_delivered_check` and `payments_captured_state_check` keep both dates with their state.
  if (!at || cod.codAmountMinor === null) {
    throw new InvariantViolation(
      `shop_orders ${cod.shopOrderId}: a missing COD step without its row`
    )
  }
  const path = `/seller/${encodeURIComponent(shop.slug)}/orders/${encodeURIComponent(shopOrder.number)}`
  return {
    number: shopOrder.number,
    shopName: shopOrder.shopName,
    total: formatNPR(cod.codAmountMinor),
    date: formatDateTime(new Date(at).toISOString()),
    link: new URL(path, appUrl).toString(),
  }
}

/*
 * `shop_order.accepted.customer` and `shop_order.rejected.customer` (01
 * AC-FR-NOT-002-1; R1-S part 6b-i): one shop order's email to the order's customer.
 * Values: `number` (the shop order's), `orderNumber`, `shopName`, `lines` and `total` (what
 * still comes and what the courier collects for it, `ShopOrderEmail`), `trackUrl` (`trackUrlOf`, the same link as the
 * order-placed email), `trackUntil` for a guest's order only, while its link has not
 * expired: the Kathmandu time it expires, `ORDER_LINK_DAYS` after the order was placed,
 * which is sooner than 90 days from this email (R1-S part 6b-i review), `district` when the
 * order's snapshot has it and, for the rejection, `reason`, the code of
 * `shop_orders.rejection_reason` that the template turns into a sentence. The vendor's
 * note is never read, and no recipient name, phone or street either. Since R1-S part
 * 6d-iii the same values serve `shop_order.cancelled.customer`, with `cancelReason`, and
 * `payment.cod_collected.customer`, with `amountPaid`, the cash recorded as collected.
 */
export function shopOrderCustomerValues(data: ShopOrderCustomerEmail): EmailValues {
  const { shopOrder, order } = data
  const values: EmailValues = {
    number: shopOrder.number,
    orderNumber: order.number,
    shopName: shopOrder.shopName,
    lines: shopOrder.lines.map(lineValues),
    total: formatNPR(shopOrder.totalMinor),
    trackUrl: trackUrlOf(order),
  }
  if (order.customerUserId === null) {
    const expiry = orderLinkExpiry(order.placedAt)
    if (expiry.getTime() > Date.now()) values.trackUntil = formatDateTime(expiry.toISOString())
  }
  if (shopOrder.districtName) values.district = shopOrder.districtName
  if (data.rejectionReason !== null) values.reason = data.rejectionReason
  if (data.cancelReason !== null) values.cancelReason = data.cancelReason
  if (data.codCollectedMinor !== null) values.amountPaid = formatNPR(data.codCollectedMinor)
  return values
}

/*
 * `shop_order.items_rejected.customer` (01 AC-FR-NOT-002-1 "partly rejected"; 05 §8.7): the shop
 * order's values as above, whose `lines` and `total` are what still comes and its cash, and
 * `reason`, the rejection's code, and `rejectedLines`, the units it took off. Never the note.
 */
export function itemsRejectedCustomerValues(
  data: ShopOrderCustomerEmail,
  rejection: ItemsRejectionEmail
): EmailValues {
  return {
    ...shopOrderCustomerValues(data),
    reason: rejection.reason,
    rejectedLines: rejection.lines.map(lineValues),
  }
}

// The courier's tracking link when it is an https one (`shipments_tracking_url_check`).
const httpsOnly = (url: string | null) => (url !== null && url.startsWith('https://') ? url : null)

/*
 * The customer's email of a parcel's step (R1-S part 6d-iii): the shop order's values as
 * above, and the step's own: `courierName`, `trackingNumber` and `trackingLink` for the
 * shipped and corrected emails (each only when set, the link only when https),
 * `returnUntil` for the delivered email (the Kathmandu time of the stored
 * `return_window_ends_at`, never recomputed from the setting), `failureReason`, the
 * code of `shipment_events.reason_code` that the failed-attempt email turns into a
 * sentence, and `cashDue`, the COD payment's amount while it awaits collection, which the
 * shipped and reattempt emails ask the customer to have ready. Never the shop's note.
 */
export function shipmentCustomerValues(
  data: ShopOrderCustomerEmail,
  step: ShipmentEventEmail
): EmailValues {
  const values = shopOrderCustomerValues(data)
  if (step.courierName) values.courierName = step.courierName
  if (step.trackingNumber) values.trackingNumber = step.trackingNumber
  const link = httpsOnly(step.trackingUrl)
  if (link) values.trackingLink = link
  if (step.returnWindowEndsAt) {
    values.returnUntil = formatDateTime(step.returnWindowEndsAt.toISOString())
  }
  if (step.reasonCode) values.failureReason = step.reasonCode
  // The cash to have ready is the COD payment's amount due (05 §6.5), not the total as placed.
  if (data.codDueMinor !== null) values.cashDue = formatNPR(data.codDueMinor)
  return values
}
