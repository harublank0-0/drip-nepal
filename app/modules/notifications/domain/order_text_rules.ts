/*
 * The rules of the order texts (01 FR-NOT-004; docs/05 §8.14). All [Assumption].
 */

export const ORDER_PLACED_TEXT_TEMPLATE = 'order.placed.sms'
export const SHIPPED_TEXT_TEMPLATE = 'shipment.shipped.sms'
export const DELIVERY_FAILED_TEXT_TEMPLATE = 'shipment.delivery_failed.sms'
export type ParcelTextTemplate = typeof SHIPPED_TEXT_TEMPLATE | typeof DELIVERY_FAILED_TEXT_TEMPLATE

// Older news is not texted: turning the switch on must never text old orders from a replay.
export const ORDER_TEXT_MAX_AGE_HOURS = 2

// Texts to one number in 24 hours, so that orders under somebody else's number cannot flood it.
export const ORDER_TEXTS_PER_NUMBER = 3

/*
 * The same limit for a parcel's text, higher, so that two order texts cannot
 * cost somebody the news of a failed delivery. Both count every text to the number.
 */
export const TEXTS_PER_NUMBER = 5

export const tooOldToText = (at: Date) =>
  Date.now() - at.getTime() > ORDER_TEXT_MAX_AGE_HOURS * 3_600_000

/*
 * The text of a parcel's step, by its `shipment_events` row (05 §6.3): the
 * parcel leaving, and a failed attempt. A corrected tracking number and every
 * other step give none.
 */
export function shipmentTextOf(
  event: string,
  trackingCorrected: boolean
): ParcelTextTemplate | null {
  switch (event) {
    case 'shipped':
      return trackingCorrected ? null : SHIPPED_TEXT_TEMPLATE
    case 'picked_up':
      return SHIPPED_TEXT_TEMPLATE
    case 'delivery_failed':
      return DELIVERY_FAILED_TEXT_TEMPLATE
    default:
      return null
  }
}

/*
 * Whether the parcel still bears the text out, by its `shipments.status`. A
 * failed attempt is not offered another try when the parcel is on its way back,
 * or when it has had the most attempts allowed (05 §6.3).
 */
export function parcelTextStillTrue(
  template: ParcelTextTemplate,
  parcel: { shipmentStatus: string; attemptsLeft: boolean }
) {
  return template === SHIPPED_TEXT_TEMPLATE
    ? parcel.shipmentStatus === 'shipped' || parcel.shipmentStatus === 'out_for_delivery'
    : parcel.shipmentStatus === 'delivery_failed' && parcel.attemptsLeft
}
