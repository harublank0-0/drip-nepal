import type { Logger } from '@adonisjs/core/logger'
import appLogger from '@adonisjs/core/services/logger'
import { InvariantViolation } from '#exceptions/programming_errors'
import { decryptField } from '#modules/platform/crypto/field_decrypter'
import { openPin } from '#modules/platform/crypto/location_pin_field'
import {
  deliverBy,
  isShopOrderLate,
  showsRecipient,
  type RecipientMaskSource,
  type SellerShipment,
  type SellerShopOrder,
  type ShopOrderListItem,
} from '#modules/orders/queries'
import { ORDER_EVENT_SOURCE_OF } from '#shared/orders/event_source'
import { money } from '#transformers/catalog/storefront_transformer'
import { notSuppliedJson } from '#transformers/checkout/order_confirmation_transformer'

/*
 * `ShopOrderSellerTransformer` (06 §3.6; 07 §5.2, §5.5; 02 J-12 steps 1 to 3,
 * AC-J12-02; 01 FR-ORD-008; R1-S part 6a): the shop's own shop orders as
 * `listShopOrders` and `getShopOrder` answer them, and as the seller's order pages
 * get them (`/seller/{shopSlug}/orders`, `/seller/{shopSlug}/orders/
 * {shopOrderNumber}`). Each member is listed, so no other column follows into a
 * response or a page: no ID, no `customer_user_id`, no email, no commission, no
 * `shop_id`, nothing of the order's other shop orders (07 §5.2 rule 3). Prices are
 * integer paisa (ADR-0007); times are RFC 3339 UTC, which the pages print in
 * Kathmandu time.
 *
 * This is the transformer the docs/07 §5.5 decryption allowlist names (T-SEC-034):
 *
 * - `recipientMaskedJson`, the masked form of 07 §5.2 rule 2, on every list row and
 *   every detail, for every role: the name's initial (its first character, upper
 *   case, at most `INITIAL_MAX_UNITS` UTF-16 code units, which is all the list's
 *   decryption yields), the district's English name and the phone's last four digits
 *   from the snapshot's clear member. A member the retention redaction nulled (04
 *   §19.2) is null. A name that does not decrypt (a data fault: a damaged value, a
 *   value of another member, an unknown key) never fails the list or the detail: its
 *   initial is null, and a warning names the shop order's number and the error's
 *   class only, never a value (docs/09 §7), on the request's logger when the caller
 *   passes it.
 * - `shopOrderSellerJson`, `getShopOrder`'s answer: `recipient` unmasked, the name,
 *   the phone in E.164 and the address, only when `showsRecipient` allows it (the
 *   member's `shop.customer_contact.view`, never the `viewer`'s, and the window of
 *   07 §5.2 rule 2 for `now`), else null; `customer_note` under the same rule, since
 *   the customer's free text can carry a phone number or an address (04 §19.2), else
 *   null; `recipient_masked` always. Each member is opened with the AAD of its place
 *   in the snapshot (`orders.shipping_address.<member>`, 04a §11.1), and the phone,
 *   area and landmark are opened only then; a member of the unmasked `recipient` that
 *   does not decrypt still throws. `late` is the flag of 05 §6.1 for `now`
 *   (`isShopOrderLate`) with the list's shipment test (any `delivered` shipment of the
 *   shop order, `hasDeliveredShipment`), so the detail and the list always agree; the
 *   shipment's `tracking_url` is kept only when it starts with `https://` (the second
 *   lock after 04a §11.5's CHECK, as on the customer's pages); the timeline is each
 *   event's type and time and whether the customer, the shop, the courier or DripNepal
 *   recorded it (`ORDER_EVENT_SOURCE_OF`), never which person.
 * - `shopOrderListItemJson`, one row of `listShopOrders`: never `recipient`, for any
 *   role (07 §5.2 rule 1); `late` as the list's query worked it out, so the row and
 *   the `late` filter agree.
 */
const aad = (member: string) => `orders.shipping_address.${member}`

const opened = (value: string | null, member: string) =>
  value === null ? null : decryptField(value, aad(member))

// A link a page may open: the second lock after the CHECK of 04a §11.5.
export const httpsOnly = (url: string | null) =>
  url !== null && url.startsWith('https://') ? url : null

// The first user-perceived character, so a Devanagari letter keeps its vowel sign.
const GRAPHEMES = new Intl.Segmenter('en', { granularity: 'grapheme' })

// The longest initial, in UTF-16 code units: openapi `RecipientMasked.name_initial` `maxLength`.
const INITIAL_MAX_UNITS = 8

/*
 * The name's first grapheme, upper case, cut to `INITIAL_MAX_UNITS` code units whole
 * code point by whole code point, so a long run of combining marks is cut and a
 * surrogate pair is never split.
 */
function initialOf(name: string): string | null {
  const [first] = GRAPHEMES.segment(name.trim())
  if (!first) return null
  let initial = ''
  for (const codePoint of first.segment.toUpperCase()) {
    if (initial.length + codePoint.length > INITIAL_MAX_UNITS) break
    initial += codePoint
  }
  return initial
}

// Where a name that does not decrypt is logged: the request's logger, else the application's.
export type MaskOptions = { logger?: Logger }

function maskedInitial(
  nameEnc: string | null,
  shopOrderNumber: string,
  options: MaskOptions
): string | null {
  if (nameEnc === null) return null
  let name: string
  try {
    name = decryptField(nameEnc, aad('recipient_name_enc'))
  } catch (error) {
    if (!(error instanceof InvariantViolation)) throw error
    const logger = options.logger ?? appLogger
    logger.warn(
      {
        event: 'orders.recipient_name_undecryptable',
        shop_order_number: shopOrderNumber,
        // The decrypter's message names the column and the failure (format, key id, decrypt), never a value.
        reason: error.message,
      },
      'a recipient name did not decrypt; its initial is left out'
    )
    return null
  }
  return initialOf(name)
}

export function recipientMaskedJson(
  source: RecipientMaskSource,
  shopOrderNumber: string,
  options: MaskOptions = {}
) {
  return {
    name_initial: maskedInitial(source.recipientNameEnc, shopOrderNumber, options),
    district: source.district,
    phone_last4: source.recipientPhoneLast4,
  }
}

export function shopOrderListItemJson(item: ShopOrderListItem, options: MaskOptions = {}) {
  return {
    number: item.number,
    order_number: item.orderNumber,
    status: item.status,
    placed_at: item.placedAt.toISOString(),
    acceptance_due_at: item.acceptanceDueAt.toISOString(),
    late: item.late,
    item_count: item.itemCount,
    lead_item: {
      title: item.leadItem.title,
      variant_label: item.leadItem.variantLabel,
      photo: item.leadItem.photo,
    },
    total: money(item.totalMinor, 'NPR'),
    // What rejected units took off the total, which stays as placed (05 §3.6).
    not_supplied: notSuppliedJson(item, item.payment),
    payment: { method: item.payment.method, status: item.payment.status },
    shipment_status: item.shipmentStatus,
    recipient_masked: recipientMaskedJson(item.recipient, item.number, options),
  }
}

function shipmentJson(shipment: SellerShipment | null) {
  if (!shipment) return null
  return {
    status: shipment.status,
    courier_name: shipment.courierName,
    tracking_number: shipment.trackingNumber,
    tracking_url: httpsOnly(shipment.trackingUrl),
    attempt_count: shipment.attemptCount,
    shipped_at: shipment.shippedAt?.toISOString() ?? null,
    delivered_at: shipment.deliveredAt?.toISOString() ?? null,
    // The reference the courier was sent, without its hyphens (OD-61), to find it in the
    // courier's portal; when the seller asked to cancel a booking; and, while a booking has
    // failed, the courier's normalised reason and the fields it named (R1-S part 6c-ii).
    courier_reference: shipment.merchantReference?.replaceAll('-', '') ?? null,
    cancel_requested_at: shipment.cancelRequestedAt?.toISOString() ?? null,
    cancel_requested_by: shipment.cancelRequestedBy,
    cancellation_recordable: shipment.cancellationRecordable,
    booking_failure: shipment.bookingFailure,
  }
}

// The recipient as the shop packs and ships to it: opened, or null outside the rule.
function recipientJson(shopOrder: SellerShopOrder, visible: boolean) {
  if (!visible) return null
  const address = shopOrder.address
  return {
    name: opened(address.recipientNameEnc, 'recipient_name_enc') ?? '',
    phone: opened(address.recipientPhoneEnc, 'recipient_phone_enc') ?? '',
    address: {
      province: address.province,
      district: address.district,
      local_level: address.localLevel,
      ward_no: address.wardNo,
      area_tole: opened(address.areaToleEnc, 'area_tole_enc') ?? '',
      street_landmark: opened(address.streetLandmarkEnc, 'street_landmark_enc'),
      location: openPin(address.locationPinEnc, aad('location_pin_enc')),
    },
  }
}

export function shopOrderSellerJson(
  shopOrder: SellerShopOrder,
  viewer: { mayViewContact: boolean },
  now: Date = new Date(),
  options: MaskOptions = {}
) {
  const visible = showsRecipient(viewer.mayViewContact, shopOrder, now)
  const lateCheck = {
    status: shopOrder.status,
    // `LATE_SQL`'s shipment test: any delivered shipment, not only the live one.
    shipmentStatus: shopOrder.hasDeliveredShipment ? 'delivered' : null,
    enteredAwaitingAcceptanceAt: shopOrder.enteredAwaitingAcceptanceAt,
    estMaxDays: shopOrder.estMaxDays,
  }
  return {
    number: shopOrder.number,
    order_number: shopOrder.orderNumber,
    status: shopOrder.status,
    placed_at: shopOrder.placedAt.toISOString(),
    acceptance_due_at: shopOrder.acceptanceDueAt.toISOString(),
    late: isShopOrderLate(lateCheck, now),
    est_min_days: shopOrder.estMinDays,
    est_max_days: shopOrder.estMaxDays,
    deliver_by: deliverBy(lateCheck)?.toISOString() ?? null,
    items: shopOrder.items.map((item) => ({
      id: item.id,
      title: item.title,
      variant_label: item.variantLabel,
      sku: item.sku,
      quantity: item.quantity,
      rejected_quantity: item.rejectedQuantity,
      shipped_quantity: item.shippedQuantity,
      unit_price: money(item.unitPriceMinor, 'NPR'),
      line_total: money(item.lineTotalMinor, 'NPR'),
      photo: item.photo,
    })),
    shipping_fee: money(shopOrder.shippingFeeMinor, 'NPR'),
    total: money(shopOrder.totalMinor, 'NPR'),
    customer_note: visible ? shopOrder.customerNote : null,
    payment: {
      method: shopOrder.payment.method,
      status: shopOrder.payment.status,
      amount_due: money(shopOrder.payment.amountMinor, 'NPR'),
    },
    shipment: shipmentJson(shopOrder.shipment),
    timeline: shopOrder.events.map((event) => ({
      type: event.type,
      at: event.at.toISOString(),
      by: ORDER_EVENT_SOURCE_OF[event.actorType],
    })),
    verification: {
      status: shopOrder.verificationStatus,
      method: shopOrder.verificationMethod,
      verified_at: shopOrder.verifiedAt?.toISOString() ?? null,
      phone_confirmation_required: shopOrder.phoneConfirmationRequired,
    },
    recipient: recipientJson(shopOrder, visible),
    recipient_masked: recipientMaskedJson(
      {
        recipientNameEnc: shopOrder.address.recipientNameEnc,
        district: shopOrder.address.district,
        recipientPhoneLast4: shopOrder.address.recipientPhoneLast4,
      },
      shopOrder.number,
      options
    ),
  }
}

export type ShopOrderSellerJson = ReturnType<typeof shopOrderSellerJson>
export type ShopOrderListItemJson = ReturnType<typeof shopOrderListItemJson>
