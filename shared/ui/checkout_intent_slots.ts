/*
 * Where the checkout's `sessionStorage` entries are kept (docs/08 §11.4 "The checkout
 * intent", rule 3, §7.1 "Session expiry"; R1-S parts 4g-ii and 4g-iii-b): one slot for
 * each owner of an intent, `dn.checkout.intent.<user id>` and `dn.checkout.intent.guest`,
 * and one for each signed-in customer's draft, `dn.draft.checkout.<user id>`. This module
 * holds only the names of the slots and the one thing the sign-out needs, removing all of
 * them, so the sign-out hook, which is in every page's JavaScript, imports it (through
 * inertia/lib/checkout_intent_slots.ts) and not the intent store or the draft rules (T-UI-012,
 * the 250 KB storefront budget). The store (shared/ui/checkout_intent.ts) and the draft
 * (shared/ui/checkout_draft.ts) take their slot names from here, so each prefix is
 * written once. Pure, with the storage passed in, so a unit test runs it (T-UI-017).
 */
export const INTENT_SLOT_PREFIX = 'dn.checkout.intent.'
export const DRAFT_SLOT_PREFIX = 'dn.draft.checkout.'

export const intentSlot = (owner: string) => `${INTENT_SLOT_PREFIX}${owner}`
export const draftSlot = (userId: string) => `${DRAFT_SLOT_PREFIX}${userId}`

export type SlotStorage = {
  readonly length: number
  key(index: number): string | null
  removeItem(key: string): void
}

// Removes every entry whose name starts with one of `prefixes`, and nothing else.
function removeSlots(storage: SlotStorage, prefixes: readonly string[]) {
  const slots: string[] = []
  for (let index = 0; index < storage.length; index++) {
    const name = storage.key(index)
    if (name !== null && prefixes.some((prefix) => name.startsWith(prefix))) slots.push(name)
  }
  for (const name of slots) storage.removeItem(name)
}

// Removes the intent slot of every owner and nothing else; the caller handles a storage that throws.
export function clearIntentSlots(storage: SlotStorage) {
  removeSlots(storage, [INTENT_SLOT_PREFIX])
}

// Sign-out: every intent slot and every draft slot, and nothing else (08 §11.4 rule 3, §7.1).
export function clearCheckoutSlots(storage: SlotStorage) {
  removeSlots(storage, [INTENT_SLOT_PREFIX, DRAFT_SLOT_PREFIX])
}
