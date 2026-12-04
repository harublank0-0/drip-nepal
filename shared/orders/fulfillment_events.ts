/*
 * The events a shop records on its parcel with `recordFulfillmentEvent` (docs/06 §13.5,
 * docs/05 §6.3; 01 FR-FUL-001 to FR-FUL-003; 02 J-12 steps 7 and 8, J-13; R1-S part 6d),
 * and which of them the parcel's state allows now. Pure, so the action's 409
 * (`allowed_events`) and the seller's order page (`fulfillmentActions`,
 * shared/ui/shop_order_actions.ts) share one rule (T-FUL-001, T-UI-053).
 *
 * - The manual path (`logistics_account_id` null): `pending` → `packed` or `shipped`,
 *   `packed` → `shipped`, `shipped` → `delivered` or `delivery_failed`, and `shipped`
 *   again is the tracking correction; `delivery_failed` → `reattempt` (back to `shipped`)
 *   while fewer than `MAX_DELIVERY_ATTEMPTS` attempts were made, or `returning`.
 * - While the COD payment is `collected` the parcel was handed over, so only `delivered`
 *   (and the correction) follow `shipped`, and `returning` is refused (05 §6.3).
 * - `returning` → `returned_to_origin`: the shop confirms the parcel came back, with its
 *   restock (05 §5.8; R1-S part 6d-ii), also refused while the COD payment is `collected`.
 * - The courier path (a booked parcel): the courier reports its way, so of these events
 *   only `returned_to_origin` is the shop's (05 §6.3 "The courier owns the transit states").
 */
export const FULFILLMENT_EVENTS = [
  'packed',
  'shipped',
  'delivered',
  'delivery_failed',
  'reattempt',
  'returning',
  'returned_to_origin',
] as const
export type FulfillmentEvent = (typeof FULFILLMENT_EVENTS)[number]

// The shipment status each event leads to (`reattempt` sends the parcel out again).
export const EVENT_TARGET: Record<FulfillmentEvent, string> = {
  packed: 'packed',
  shipped: 'shipped',
  delivered: 'delivered',
  delivery_failed: 'delivery_failed',
  reattempt: 'shipped',
  returning: 'returning',
  returned_to_origin: 'returned_to_origin',
}

// Most delivery attempts [Assumption A-47]; `shipments_attempt_count_check` (04a §11.5).
export const MAX_DELIVERY_ATTEMPTS = 3

export type ParcelFacts = {
  status: string
  // The parcel was booked with a courier (`logistics_account_id` set).
  courierPath: boolean
  // The COD payment is `collected` (05 §6.5).
  codCollected: boolean
  attemptCount: number
}

// The events the shop may record now, in the order the order page offers them.
export function fulfillmentEventsFrom(parcel: ParcelFacts): FulfillmentEvent[] {
  if (parcel.status === 'returning') return parcel.codCollected ? [] : ['returned_to_origin']
  if (parcel.courierPath) return []
  switch (parcel.status) {
    case 'pending':
      return ['packed', 'shipped']
    case 'packed':
      return ['shipped']
    case 'shipped':
      return parcel.codCollected
        ? ['delivered', 'shipped']
        : ['delivered', 'delivery_failed', 'shipped']
    case 'delivery_failed': {
      const events: FulfillmentEvent[] = []
      if (parcel.attemptCount < MAX_DELIVERY_ATTEMPTS) events.push('reattempt')
      if (!parcel.codCollected) events.push('returning')
      return events
    }
    default:
      return []
  }
}
