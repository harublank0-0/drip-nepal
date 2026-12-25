import { PARCEL_STEP_OF, type ParcelStep } from '../orders/parcel_step.js'

/*
 * How far an order's parcel is, for the order's page (docs/08 §4.3 `ParcelProgress`; T-UI-108): the
 * stops of its way, from the order to the door or back to the shop. An order that ended with
 * nothing sent has no way to show.
 */
export type ProgressStop =
  | 'placed'
  | 'accepted'
  | 'ready'
  | 'on_the_way'
  | 'delivered'
  | 'returning'
  | 'returned'
export type ProgressState = 'done' | 'now' | 'to_come'

const TO_THE_DOOR = ['placed', 'accepted', 'ready', 'on_the_way', 'delivered'] as const
const BACK = ['placed', 'accepted', 'ready', 'returning', 'returned'] as const

const STOP_OF: Record<ParcelStep, ProgressStop> = {
  to_pack: 'accepted',
  booking_problem: 'accepted',
  ready_for_pickup: 'ready',
  on_the_way: 'on_the_way',
  delivery_failed: 'on_the_way',
  returning: 'returning',
}
const ENDS: Record<string, ProgressStop> = {
  delivered: 'delivered',
  returned_to_origin: 'returned',
}
const STEP_OF: Record<string, ParcelStep | null> = PARCEL_STEP_OF

// `parcel` is the status of the live parcel, null while there is none (`shownShipmentStatus`).
export function parcelProgress(
  orderStatus: string,
  parcel: string | null
): { stop: ProgressStop; state: ProgressState }[] {
  const end = parcel === null ? undefined : ENDS[parcel]
  const step = parcel === null ? null : (STEP_OF[parcel] ?? null)
  let now: ProgressStop
  if (end) now = end
  else if (orderStatus === 'awaiting_acceptance') now = 'placed'
  else if (orderStatus === 'rejected' || orderStatus === 'cancelled') {
    // It was under way when the order ended, so it still comes back.
    if (step === null || STOP_OF[step] === 'accepted' || STOP_OF[step] === 'ready') return []
    now = STOP_OF[step]
  } else now = step === null ? 'accepted' : STOP_OF[step]
  const way: readonly ProgressStop[] =
    now === 'returning' || now === 'returned' ? BACK : TO_THE_DOOR
  const at = way.indexOf(now)
  // The last stop is an arrival: nothing is under way there.
  const isEnd = at === way.length - 1
  return way.map((stop, index) => {
    if (index < at || (index === at && isEnd)) return { stop, state: 'done' }
    return { stop, state: index === at ? 'now' : 'to_come' }
  })
}
