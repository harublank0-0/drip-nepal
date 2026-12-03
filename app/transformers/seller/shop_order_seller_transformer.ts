import { decryptField } from '#modules/platform/crypto/field_decrypter'
import {
  isShopOrderLate,
  showsRecipient,
  type RecipientMaskSource,
  type SellerShipment,
  type SellerShopOrder,
  type ShopOrderListItem,
} from '#modules/orders/queries'
import { money } from '#transformers/catalog/storefront_transformer'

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
 *   case, which is all the list's decryption yields), the district's English name
 *   and the phone's last four digits from the snapshot's clear member. A member the
 *   retention redaction nulled (04 §19.2) is null.
 * - `shopOrderSellerJson`, `getShopOrder`'s answer: `recipient` unmasked, the name,
 *   the phone in E.164 and the address, only when `showsRecipient` allows it (the
 *   member's `shop.customer_contact.view`, never the `viewer`'s, and the window of
 *   07 §5.2 rule 2 for `now`), else null; `recipient_masked` always. Each member is
 *   opened with the AAD of its place in the snapshot (`orders.shipping_address.
 *   <member>`, 04a §11.1), and the phone, area and landmark are opened only then.
 *   `late` is the flag of 05 §6.1 for `now` (`isShopOrderLate`); the shipment's
 *   `tracking_url` is kept only when it starts with `https://` (the second lock
 *   after 04a §11.5's CHECK, as on the customer's pages); the timeline is each
 *   event's type and time.
 * - `shopOrderListItemJson`, one row of `listShopOrders`: never `recipient`, for any
 *   role (07 §5.2 rule 1); `late` as the list's query worked it out, so the row and
 *   the `late` filter agree.
 */
const aad = (member: string) => `orders.shipping_address.${member}`

const opened = (value: string | null, member: string) =>
  value === null ? null : decryptField(value, aad(member))

const httpsOnly = (url: string | null) => (url !== null && url.startsWith('https://') ? url : null)

// The first user-perceived character, so a Devanagari letter keeps its vowel sign.
const GRAPHEMES = new Intl.Segmenter('en', { granularity: 'grapheme' })

function initialOf(name: string | null): string | null {
  if (name === null) return null
  const [first] = GRAPHEMES.segment(name.trim())
  return first ? first.segment.toUpperCase() : null
}

export function recipientMaskedJson(source: RecipientMaskSource) {
  return {
    name_initial: initialOf(opened(source.recipientNameEnc, 'recipient_name_enc')),
    district: source.district,
    phone_last4: source.recipientPhoneLast4,
  }
}

export function shopOrderListItemJson(item: ShopOrderListItem) {
  return {
    number: item.number,
    order_number: item.orderNumber,
    status: item.status,
    placed_at: item.placedAt.toISOString(),
    acceptance_due_at: item.acceptanceDueAt.toISOString(),
    late: item.late,
    item_count: item.itemCount,
    total: money(item.totalMinor, 'NPR'),
    payment: { method: item.payment.method, status: item.payment.status },
    shipment_status: item.shipmentStatus,
    recipient_masked: recipientMaskedJson(item.recipient),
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
    },
  }
}

export function shopOrderSellerJson(
  shopOrder: SellerShopOrder,
  viewer: { mayViewContact: boolean },
  now: Date = new Date()
) {
  const visible = showsRecipient(viewer.mayViewContact, shopOrder, now)
  return {
    number: shopOrder.number,
    order_number: shopOrder.orderNumber,
    status: shopOrder.status,
    placed_at: shopOrder.placedAt.toISOString(),
    acceptance_due_at: shopOrder.acceptanceDueAt.toISOString(),
    late: isShopOrderLate(
      {
        status: shopOrder.status,
        shipmentStatus: shopOrder.shipment?.status ?? null,
        enteredAwaitingAcceptanceAt: shopOrder.enteredAwaitingAcceptanceAt,
        estMaxDays: shopOrder.estMaxDays,
      },
      now
    ),
    items: shopOrder.items.map((item) => ({
      title: item.title,
      variant_label: item.variantLabel,
      sku: item.sku,
      quantity: item.quantity,
      rejected_quantity: item.rejectedQuantity,
      unit_price: money(item.unitPriceMinor, 'NPR'),
      line_total: money(item.lineTotalMinor, 'NPR'),
    })),
    shipping_fee: money(shopOrder.shippingFeeMinor, 'NPR'),
    total: money(shopOrder.totalMinor, 'NPR'),
    customer_note: shopOrder.customerNote,
    payment: {
      method: shopOrder.payment.method,
      status: shopOrder.payment.status,
      amount_due: money(shopOrder.payment.amountMinor, 'NPR'),
    },
    shipment: shipmentJson(shopOrder.shipment),
    timeline: shopOrder.events.map((event) => ({ type: event.type, at: event.at.toISOString() })),
    verification: { status: shopOrder.verificationStatus },
    recipient: recipientJson(shopOrder, visible),
    recipient_masked: recipientMaskedJson({
      recipientNameEnc: shopOrder.address.recipientNameEnc,
      district: shopOrder.address.district,
      recipientPhoneLast4: shopOrder.address.recipientPhoneLast4,
    }),
  }
}

export type ShopOrderSellerJson = ReturnType<typeof shopOrderSellerJson>
export type ShopOrderListItemJson = ReturnType<typeof shopOrderListItemJson>
