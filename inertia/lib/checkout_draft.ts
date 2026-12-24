import {
  clearDraft,
  readDraft,
  writeDraft,
  type CheckoutDraft,
  type DraftChoices,
  type DraftStorage,
} from '@shared/ui/checkout_draft'

/*
 * The checkout draft in this tab's `sessionStorage` (docs/08 §7.1 "Session
 * expiry", §11.4 rule 4; 07 §5.3; R1-S part 4g-iii-b): `shared/ui/checkout_draft.ts`
 * holds the rules and takes the storage as a parameter; this module binds them to
 * the browser. The storage is looked up each time a function runs, never during
 * the server render (docs/09 §13.8 rule 1), and a browser that blocks it has no
 * draft to keep or restore. The slot is `dn.draft.checkout.<user id>`, with
 * the store after it in a store's own checkout (`slotOwner`): the
 * signed-in customer's ID, so another account in the same tab never reads it.
 * The sign-out hook removes every draft (inertia/lib/checkout_intent_slots.ts).
 */
export type { CheckoutDraft }

function browserStorage(): DraftStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage
  } catch {
    return null
  }
}

export const saveCheckoutDraft = (userId: string, choices: DraftChoices) =>
  writeDraft(browserStorage(), userId, choices)
export const readCheckoutDraft = (userId: string) => readDraft(browserStorage(), userId)
export const clearCheckoutDraft = (userId: string) => clearDraft(browserStorage(), userId)
