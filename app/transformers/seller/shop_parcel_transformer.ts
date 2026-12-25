import { deliverBy, isShopOrderLate, type ShopParcel } from '#modules/orders/queries'
import { ORDER_EVENT_SOURCE_OF } from '#shared/orders/event_source'
import { money } from '#transformers/catalog/storefront_transformer'
import {
  httpsOnly,
  recipientMaskedJson,
  type MaskOptions,
} from '#transformers/seller/shop_order_seller_transformer'

/*
 * One row of `listShopParcels` (06 §3.6, §13.5; 01 FR-SHOP-017), as the operation answers it and the
 * delivery page shows it. Each member is listed, so no other column follows into a response.
 *
 * - The recipient is masked for every role, as on the orders list (07 §5.2 rule 1).
 * - `last_event` says what was last recorded and whether the shop, the courier or DripNepal recorded
 *   it (`ORDER_EVENT_SOURCE_OF`), never which person, and never the courier's own words.
 * - `updated_at` is when: the event's time, or the acceptance while nothing was recorded.
 * - `deliver_by` is the end of the estimate the customer was shown and `late` whether it has passed
 *   (05 §6.1); the courier gives no date of its own.
 * - `cash` is the order's cash on delivery and what became of it.
 */
export function shopParcelJson(
  parcel: ShopParcel,
  options: MaskOptions = {},
  now: Date = new Date()
) {
  return {
    number: parcel.number,
    order_number: parcel.orderNumber,
    order_status: parcel.orderStatus,
    status: parcel.status,
    item_count: parcel.itemCount,
    lead_item: {
      title: parcel.leadItem.title,
      variant_label: parcel.leadItem.variantLabel,
      photo: parcel.leadItem.photo,
    },
    courier_name: parcel.courierName,
    tracking_number: parcel.trackingNumber,
    tracking_url: httpsOnly(parcel.trackingUrl),
    cancel_requested_at: parcel.cancelRequestedAt?.toISOString() ?? null,
    last_event: parcel.lastEvent && {
      event: parcel.lastEvent.event,
      by: ORDER_EVENT_SOURCE_OF[parcel.lastEvent.actorType],
    },
    updated_at: parcel.updatedAt.toISOString(),
    deliver_by: deliverBy(parcel.lateCheck)?.toISOString() ?? null,
    late: isShopOrderLate(parcel.lateCheck, now),
    payment: { method: parcel.payment.method, status: parcel.payment.status },
    cash: money(parcel.payment.amountMinor, 'NPR'),
    recipient_masked: recipientMaskedJson(parcel.recipient, parcel.number, options),
  }
}
