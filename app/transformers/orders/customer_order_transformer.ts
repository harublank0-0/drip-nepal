import { cancellationJson } from '#transformers/orders/cancellation_json'
import { decryptField } from '#modules/platform/crypto/field_decrypter'
import {
  isShopOrderLate,
  type CustomerOrder,
  type CustomerShopOrder,
  type MyOrder,
  type TrackedShipment,
} from '#modules/orders/queries'
import { money } from '#transformers/catalog/storefront_transformer'
import {
  confirmByJson,
  notSuppliedJson,
  notSuppliedMinor,
} from '#transformers/checkout/order_confirmation_transformer'

/*
 * The signed-in customer's orders as `listMyOrders` and `getMyOrder` answer them,
 * and as the account's order pages get them (`/account/orders`,
 * `/account/orders/{orderNumber}`; 06 §13.4, §14.5; docs/08 §2.4; 02 J-07 steps 1
 * and 2; R1-S part 5c). Each member is listed, so no other column follows into a
 * response or a page: no ID, no `customer_user_id`, no commission, no `shop_id`, no
 * provider reference, no internal note. Prices are integer paisa (ADR-0007);
 * times are RFC 3339 UTC, which the pages print in Kathmandu time.
 *
 * This is the customer order transformer of the docs/07 §5.5 decryption allowlist
 * ("Customer order and address transformers": own order snapshot; T-SEC-034): it
 * opens the recipient's name, area and landmark of the caller's own order, which
 * `customerOrder` read with the caller's ID in the query. Each member was sealed
 * with the AAD of its place in the snapshot (`orders.shipping_address.<member>`,
 * 04a §11.1), and a member the retention redaction nulled (04 §19.2) prints as an
 * empty name or area and a null landmark. The phone is never decrypted: it is
 * masked from the snapshot's clear last four digits, even for its owner (06 §14.5).
 *
 * - `myOrderJson`: one item of `listMyOrders` (`CustomerOrderListItem`): the
 *   number, time, derived status (05 §6.2), grand total as placed, what the units the shops could
 *   not supply took off it (`not_supplied`), the number of shop orders and each one's number and
 *   status.
 * - `customerOrderJson`: `getMyOrder`'s `CustomerOrder`. For each shop order: the
 *   shop's current slug and name; `late`, the flag of 05 §6.1, worked out for `now`
 *   (`isShopOrderLate`); the lines; the live shipment with its real status (the
 *   page words it), its `tracking_url` kept only when it starts with `https://`
 *   (the second lock after 04a §11.5's CHECK, as on the tracking page); the COD
 *   payment, whose `amount_due` is the amount the courier collects
 *   (`payments.amount_minor`, which only an item rejection lowers, 04a §12.1); the
 *   customer-visible timeline (type and time); `can_cancel`; and the promise kept from
 *   checkout: the delivery fee, the estimate and `confirm_by`, as the tracking page has them.
 */
const aad = (member: string) => `orders.shipping_address.${member}`

const opened = (value: string | null, member: string) =>
  value === null ? null : decryptField(value, aad(member))

const httpsOnly = (url: string | null) => (url !== null && url.startsWith('https://') ? url : null)

// The recipient phone as the customer is shown it: six stars and the last four digits.
export const maskedPhone = (last4: string) => `******${last4}`

export function myOrderJson(order: MyOrder) {
  const notSupplied = order.shopOrders.reduce((sum, one) => sum + notSuppliedMinor(one, one.cod), 0)
  return {
    number: order.number,
    placed_at: order.placedAt.toISOString(),
    status: order.status,
    grand_total: money(order.grandTotalMinor, 'NPR'),
    not_supplied: notSupplied > 0 ? money(notSupplied, 'NPR') : null,
    shop_order_count: order.shopOrders.length,
    shop_orders: order.shopOrders.map((shopOrder) => ({
      number: shopOrder.number,
      status: shopOrder.status,
    })),
  }
}

function shipmentJson(shipment: TrackedShipment | null) {
  if (!shipment) return null
  return {
    status: shipment.status,
    courier_name: shipment.courierName,
    tracking_number: shipment.trackingNumber,
    tracking_url: httpsOnly(shipment.trackingUrl),
    shipped_at: shipment.shippedAt?.toISOString() ?? null,
    delivered_at: shipment.deliveredAt?.toISOString() ?? null,
  }
}

function shopOrderJson(shopOrder: CustomerShopOrder, now: Date) {
  return {
    number: shopOrder.number,
    shop: { slug: shopOrder.shopSlug, name: shopOrder.shopName },
    shop_social: shopOrder.social,
    status: shopOrder.status,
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
      quantity: item.quantity,
      rejected_quantity: item.rejectedQuantity,
      unit_price: money(item.unitPriceMinor, 'NPR'),
      image: item.image,
    })),
    shipment: shipmentJson(shopOrder.shipment),
    payment: {
      method: shopOrder.payment.method,
      status: shopOrder.payment.status,
      amount_due: money(shopOrder.payment.amountMinor, 'NPR'),
    },
    timeline: shopOrder.events.map((event) => ({ type: event.type, at: event.at.toISOString() })),
    ...cancellationJson(shopOrder),
    not_supplied: notSuppliedJson(
      shopOrder,
      shopOrder.payment.method === 'cod' ? shopOrder.payment : null
    ),
    shipping_fee: money(shopOrder.shippingFeeMinor, 'NPR'),
    est_min_days: shopOrder.estMinDays,
    est_max_days: shopOrder.estMaxDays,
    confirm_by: confirmByJson(shopOrder.status, shopOrder.acceptanceDueAt, now),
  }
}

export function customerOrderJson(order: CustomerOrder, now: Date = new Date()) {
  const address = order.address
  return {
    number: order.number,
    status: order.status,
    placed_at: order.placedAt.toISOString(),
    payment_method: order.paymentMethod,
    shipping_address: {
      recipient_name: opened(address.recipientNameEnc, 'recipient_name_enc') ?? '',
      recipient_phone_masked: maskedPhone(address.recipientPhoneLast4 ?? ''),
      province: address.province,
      district: address.district,
      local_level: address.localLevel,
      ward_no: address.wardNo,
      area_tole: opened(address.areaToleEnc, 'area_tole_enc') ?? '',
      street_landmark: opened(address.streetLandmarkEnc, 'street_landmark_enc'),
    },
    grand_total: money(order.grandTotalMinor, 'NPR'),
    shop_orders: order.shopOrders.map((shopOrder) => shopOrderJson(shopOrder, now)),
  }
}

/*
 * The `shops_active` prop of `/account/orders/{orderNumber}` and of `/track/{orderNumber}` (chat
 * part C3), the one rule for both pages: for each package's shop, by the
 * shop's slug, whether it takes chats (it is `active`), which the page's Chat button needs
 * (docs/08 "Chat from the order page", `chatEntryVisible`, `T-UI-072`). A boolean and never the
 * status: a customer may not learn whether a shop is suspended, closed or not yet open (docs/07
 * §4.4, docs/06 §13.8), so this is where the status is turned into the one fact the page may
 * have. It is a prop of the page beside `order`, not a member of the order: `getMyOrder` answers
 * `ShopSummary` (slug and name) and the page's `order` stays exactly that answer (docs/09 §3.9).
 * An order has one package for each shop, so the slug names a package's shop.
 */
export function shopsActiveJson(order: {
  shopOrders: readonly { shopSlug: string; shopStatus: string }[]
}): Record<string, boolean> {
  return Object.fromEntries(
    order.shopOrders.map((shopOrder) => [shopOrder.shopSlug, shopOrder.shopStatus === 'active'])
  )
}

export type CustomerOrderJson = ReturnType<typeof customerOrderJson>
export type MyOrderJson = ReturnType<typeof myOrderJson>
