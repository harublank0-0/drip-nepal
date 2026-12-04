/*
 * The COD outcome a shop has not recorded yet (docs/05 §8.9, §6.3, §6.5; 01 AC-FR-PAY-001-3;
 * 02 AC-J13-11, AC-J13-14; R1-S part 6e-ii), the one rule that the senders of
 * `orders.cod_outcome_reminder`, the job itself and the reminder's send check all use:
 *
 * - `'collection'`: the parcel is `delivered` and its COD payment still
 *   `awaiting_collection`, so the shop has not said whether the cash was collected;
 * - `'delivery'`: the cash is `collected` while the parcel is still `shipped` or
 *   `out_for_delivery`, so the shop has not recorded the delivery. Only on the manual
 *   path: a booked parcel's delivery is the courier's to record, and the shop's own
 *   `delivered` is refused on it (05 §6.3, OD-56), so a missing courier delivery is left
 *   to the admin follow-up lists of 05 §8.9;
 * - null otherwise, and always once the shop order is no longer `accepted`.
 */
export type CodMissingStep = 'collection' | 'delivery'

export type CodOutcomeFacts = {
  shopOrderStatus: string
  shipmentStatus: string | null
  // Null for a shop order paid another way.
  codStatus: string | null
  // Whether the parcel is booked with a courier (`shipments.logistics_account_id`).
  courierPath: boolean
}

export function missingCodStep(facts: CodOutcomeFacts): CodMissingStep | null {
  if (facts.shopOrderStatus !== 'accepted') return null
  if (facts.shipmentStatus === 'delivered' && facts.codStatus === 'awaiting_collection') {
    return 'collection'
  }
  if (
    facts.codStatus === 'collected' &&
    !facts.courierPath &&
    (facts.shipmentStatus === 'shipped' || facts.shipmentStatus === 'out_for_delivery')
  ) {
    return 'delivery'
  }
  return null
}

// 01 AC-FR-PAY-001-3: the shop is reminded 24 hours after the step that left the outcome open.
export const COD_OUTCOME_REMINDER_DELAY_SECONDS = 24 * 60 * 60
