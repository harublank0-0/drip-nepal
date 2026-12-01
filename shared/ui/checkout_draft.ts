import { DRAFT_SLOT_PREFIX, draftSlot } from './checkout_intent_slots.js'

/*
 * The checkout draft a signed-in customer's ended session leaves (docs/08 §7.1
 * "Session expiry", §11.4 rule 4; 07 §3.3, §5.3; 02 AC-J00-02; R1-S part
 * 4g-iii-b): when the server no longer knows the account the checkout page was
 * rendered for, the page keeps what the customer had chosen in `sessionStorage`
 * under `dn.draft.checkout.<user id>` and puts it back after they sign in again.
 * Pure, with the storage passed in, so the rules run in a unit test (T-UI-017);
 * in the browser the storage is the tab's `sessionStorage`
 * (inertia/lib/checkout_draft.ts).
 *
 * - The draft holds three members and nothing else: `address_id`, the saved
 *   address the customer had chosen or null, `note`, the note text as typed, and
 *   `saved_at`, client time in epoch milliseconds, which the expiry counts from.
 *   Section 7.1: a draft never holds a password, a code, a payout account or a
 *   file; this page has none of them. The 18+ box is not kept either: the
 *   customer ticks it again, as a confirmation made at the moment of ordering.
 * - It is read once, when the checkout page next renders for the same user, and
 *   removed then; an entry older than 24 hours [Assumption], or one that is not
 *   a draft, is ignored and removed when read. A draft is a convenience, so a
 *   storage that is missing, blocked or full never throws out of this module: the
 *   customer gets an empty form back, nothing worse.
 * - It is removed on a 201 and by the sign-out hook, which clears every slot with
 *   the prefix (`clearCheckoutSlots`, checkout_intent_slots.ts).
 */
export { DRAFT_SLOT_PREFIX, draftSlot }

export const DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000

export type DraftStorage = {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export type CheckoutDraft = {
  // The saved address the customer had chosen on step 1, or null.
  address_id: string | null
  // The note for the shop as typed, not trimmed.
  note: string
  // Client time of the save, which the 24-hour expiry counts from.
  saved_at: number
}

// What the page hands in: the two choices, never the time.
export type DraftChoices = Pick<CheckoutDraft, 'address_id' | 'note'>

// The draft in `value`, rebuilt from its three members (a damaged or foreign entry is not one), or null.
function draftOf(value: unknown): CheckoutDraft | null {
  if (typeof value !== 'object' || value === null) return null
  const { address_id: addressId, note, saved_at: savedAt } = value as Record<string, unknown>
  if (
    (addressId !== null && typeof addressId !== 'string') ||
    typeof note !== 'string' ||
    typeof savedAt !== 'number' ||
    !Number.isFinite(savedAt)
  ) {
    return null
  }
  return { address_id: addressId, note, saved_at: savedAt }
}

function parse(raw: string): CheckoutDraft | null {
  try {
    return draftOf(JSON.parse(raw))
  } catch {
    return null
  }
}

// Keeps the choices under the user's slot, with the time. Members other than the two choices are never written.
export function writeDraft(
  storage: DraftStorage | null,
  userId: string,
  choices: DraftChoices,
  now: number = Date.now()
) {
  if (!storage) return
  const draft: CheckoutDraft = {
    address_id: choices.address_id,
    note: choices.note,
    saved_at: now,
  }
  try {
    storage.setItem(draftSlot(userId), JSON.stringify(draft))
  } catch {
    // Storage blocked or full: the customer starts the form again.
  }
}

// The user's draft, or null: none, an unreadable one, or one of 24 hours or more (removed).
export function readDraft(
  storage: DraftStorage | null,
  userId: string,
  now: number = Date.now()
): CheckoutDraft | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(draftSlot(userId))
    if (raw === null) return null
    const draft = parse(raw)
    if (draft === null || now - draft.saved_at >= DRAFT_MAX_AGE_MS) {
      storage.removeItem(draftSlot(userId))
      return null
    }
    return draft
  } catch {
    return null
  }
}

export function clearDraft(storage: DraftStorage | null, userId: string) {
  if (!storage) return
  try {
    storage.removeItem(draftSlot(userId))
  } catch {
    // Storage blocked: no entry was kept there.
  }
}
