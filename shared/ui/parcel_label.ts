/*
 * What stands on a parcel's label, or null while there is none to print (01 AC-FR-FUL-001-5): the
 * order is accepted, the parcel is still with the shop, and the caller may read the recipient
 * (07 §5.2: `recipient` is null otherwise). While a booking is asked for there is no label, because
 * the courier's number is still to come. The cash is the COD payment's own amount, so units the
 * shop rejected are in neither it nor the count.
 */
const WITH_THE_SHOP: ReadonlySet<string> = new Set(['pending', 'packed', 'booked'])

export type LabelledOrder = {
  number: string
  status: string
  items: readonly { quantity: number; rejected_quantity: number }[]
  payment: { status: string; amount_due: { amount_minor: number } }
  shipment: {
    status: string
    courier_name: string | null
    tracking_number: string | null
  } | null
  recipient: {
    name: string
    phone: string
    address: {
      province: string
      district: string
      local_level: string
      ward_no: number
      area_tole: string
      street_landmark: string | null
    }
  } | null
}

export function parcelLabel(order: LabelledOrder) {
  const { shipment, recipient } = order
  if (order.status !== 'accepted' || shipment === null || recipient === null) return null
  if (!WITH_THE_SHOP.has(shipment.status)) return null
  return {
    number: order.number,
    recipient,
    cashMinor:
      order.payment.status === 'awaiting_collection' ? order.payment.amount_due.amount_minor : null,
    courierName: shipment.courier_name,
    trackingNumber: shipment.tracking_number,
    units: order.items.reduce((sum, item) => sum + item.quantity - item.rejected_quantity, 0),
  }
}
