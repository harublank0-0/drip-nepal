/*
 * Whether a shop order is late (docs/05 §6.1 "Late delivery is a flag, not a
 * transition"; 01 AC-FR-ORD-005-4; 02 J-07 step 5; R1-S part 5c). The flag is
 * computed on read: no job, status or column holds it. A shop order is late when
 *
 * - it is `awaiting_acceptance` or `accepted`,
 * - its live shipment, if it has one, is not `delivered`, and
 * - `now` is at or after `enteredAwaitingAcceptanceAt` plus
 *   `greatest(est_max_days_snapshot, 1)` periods of 24 hours.
 *
 * A same-day promise (`est_max_days_snapshot = 0`, 01 AC-FR-SHOP-004-1) counts as
 * one 24-hour period, so a shop order is not late the moment it is placed. Days
 * are 24-hour periods, with no business-day calendar in R1. The moment the shop
 * order entered `awaiting_acceptance` is `orders.placed_at` for COD; for a gateway
 * order (R1.1) it is the capture of the attempt that paid it, and the caller
 * passes null while there is none, which is never late. Pure, so T-ORD-010 tests
 * the boundaries without a database.
 */
const DAY_MS = 24 * 60 * 60 * 1000

const WAITING: ReadonlySet<string> = new Set(['awaiting_acceptance', 'accepted'])

export type LateCheck = {
  status: string
  // The live shipment's status, or null when the shop order has none.
  shipmentStatus: string | null
  enteredAwaitingAcceptanceAt: Date | null
  estMaxDays: number
}

// The moment an open, undelivered shop order becomes late, the end of the estimate the customer was
// shown; null when it cannot be late.
export function deliverBy(shopOrder: LateCheck): Date | null {
  if (!WAITING.has(shopOrder.status)) return null
  if (shopOrder.shipmentStatus === 'delivered') return null
  if (shopOrder.enteredAwaitingAcceptanceAt === null) return null
  return new Date(
    shopOrder.enteredAwaitingAcceptanceAt.getTime() + Math.max(shopOrder.estMaxDays, 1) * DAY_MS
  )
}

export function isShopOrderLate(shopOrder: LateCheck, now: Date): boolean {
  const due = deliverBy(shopOrder)
  return due !== null && now.getTime() >= due.getTime()
}
