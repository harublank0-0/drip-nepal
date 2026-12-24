/*
 * Where the checkout's `sessionStorage` entries are kept (docs/08 §11.4 "The checkout
 * intent", rule 3, §7.1 "Session expiry"; R1-S parts 4g-ii and 4g-iii-b): one slot for
 * each owner of an intent, `dn.checkout.intent.<user id>` and `dn.checkout.intent.guest`, with
 * `@<store slug>` after either in the checkout of a store of its own (`slotOwner`),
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

export const GUEST_OWNER = 'guest'

/*
 * The owner of a slot in one checkout: the customer (their ID, or `GUEST_OWNER`) in the
 * marketplace's, and the customer in a store of its own, `{customer}@{store slug}` (store part
 * S3b). Each checkout has its own cart, so each has its own intent and draft.
 */
export const slotOwner = (customer: string, storeSlug: string | null) =>
  storeSlug === null ? customer : `${customer}@${storeSlug}`

export const isGuestOwner = (owner: string) =>
  owner === GUEST_OWNER || owner.startsWith(`${GUEST_OWNER}@`)

export const intentSlot = (owner: string) => `${INTENT_SLOT_PREFIX}${owner}`
export const draftSlot = (userId: string) => `${DRAFT_SLOT_PREFIX}${userId}`

export type SlotStorage = {
  readonly length: number
  key(index: number): string | null
  removeItem(key: string): void
}

// Removes every entry whose name `matches`, and nothing else.
function removeSlots(storage: SlotStorage, matches: (name: string) => boolean) {
  const slots: string[] = []
  for (let index = 0; index < storage.length; index++) {
    const name = storage.key(index)
    if (name !== null && matches(name)) slots.push(name)
  }
  for (const name of slots) storage.removeItem(name)
}

// Removes the intent slot of every owner and nothing else; the caller handles a storage that throws.
export function clearIntentSlots(storage: SlotStorage) {
  removeSlots(storage, (name) => name.startsWith(INTENT_SLOT_PREFIX))
}

// Removes a guest's intent slot in every checkout; those of signed-in customers stay.
export function clearGuestIntentSlots(storage: SlotStorage) {
  removeSlots(
    storage,
    (name) =>
      name.startsWith(INTENT_SLOT_PREFIX) && isGuestOwner(name.slice(INTENT_SLOT_PREFIX.length))
  )
}

// Sign-out: every intent slot and every draft slot, and nothing else (08 §11.4 rule 3, §7.1).
export function clearCheckoutSlots(storage: SlotStorage) {
  removeSlots(
    storage,
    (name) => name.startsWith(INTENT_SLOT_PREFIX) || name.startsWith(DRAFT_SLOT_PREFIX)
  )
}
