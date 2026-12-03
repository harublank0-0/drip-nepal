/*
 * Whether a shop sees the recipient of one of its shop orders unmasked (docs/07
 * §5.2 rules 1, 2 and 4; 01 AC-FR-ORD-008-3; 02 AC-J12-02; 06 §3.6; R1-S part
 * 6a): the rule `getShopOrder` and the seller's order page follow, decided in
 * the seller's order transformer from the time rule, never stored. Pure, so
 * T-SEC-033 tests the boundaries without a database.
 *
 * The recipient's name, phone and address are shown only to a member whose role
 * holds `shop.customer_contact.view` (the `viewer` role never does, 07 §4.3),
 * and only while the window is open:
 *
 * - while the shop order is `awaiting_acceptance` or `accepted`;
 * - while a return request on it is open: R1-S has no return requests yet
 *   (FR-RET-006 and the support-created returns come after the launch), so no
 *   such check is made here; it joins with them;
 * - and for `CONTACT_WINDOW_DAYS` days after the shop order became terminal
 *   (`completed`, `cancelled` or `rejected`), counted from the column the
 *   transition that reached the state set (`completed_at`, `cancelled_at`,
 *   `rejected_at`, 04a §11.2). Exactly `CONTACT_WINDOW_DAYS` × 24 h after it the
 *   window is closed.
 *
 * Anything else (`awaiting_payment`, which a shop never sees, 07 §5.2 rule 0, or
 * a terminal state without its time, which the CHECKs of 04a §11.2 forbid) is
 * closed. The 30 days are the default of OD-17 option (b) [Assumption A-18;
 * Open OD-17], kept in this one constant so a decision changes one line.
 */
export const CONTACT_WINDOW_DAYS = 30

const DAY_MS = 24 * 60 * 60 * 1000

const OPEN: ReadonlySet<string> = new Set(['awaiting_acceptance', 'accepted'])

export type ContactWindowCheck = {
  status: string
  completedAt: Date | null
  cancelledAt: Date | null
  rejectedAt: Date | null
}

// When the shop order became terminal; null while it is open or when the time is missing.
function terminalAt(shopOrder: ContactWindowCheck): Date | null {
  switch (shopOrder.status) {
    case 'completed':
      return shopOrder.completedAt
    case 'cancelled':
      return shopOrder.cancelledAt
    case 'rejected':
      return shopOrder.rejectedAt
    default:
      return null
  }
}

export function contactWindowOpen(
  shopOrder: ContactWindowCheck,
  now: Date,
  days: number = CONTACT_WINDOW_DAYS
): boolean {
  if (OPEN.has(shopOrder.status)) return true
  const ended = terminalAt(shopOrder)
  if (ended === null) return false
  return now.getTime() < ended.getTime() + days * DAY_MS
}

// The rule as a whole: the member's permission and the window.
export function showsRecipient(
  mayViewContact: boolean,
  shopOrder: ContactWindowCheck,
  now: Date,
  days: number = CONTACT_WINDOW_DAYS
): boolean {
  return mayViewContact && contactWindowOpen(shopOrder, now, days)
}
