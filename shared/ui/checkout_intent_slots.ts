/*
 * Where the checkout intents are kept (docs/08 §11.4 "The checkout intent", rule 3;
 * R1-S part 4g-ii): one `sessionStorage` slot for each owner, `dn.checkout.intent.<user
 * id>` and `dn.checkout.intent.guest`. This module holds only the name of the slots and
 * the one thing the sign-out needs, removing all of them, so the sign-out hook, which
 * is in every page's JavaScript, imports it (through inertia/lib/checkout_intent_slots.ts)
 * and not the intent store (T-UI-012, the 250 KB storefront budget). The store
 * (shared/ui/checkout_intent.ts) takes its slot names from here, so there is one prefix.
 * Pure, with the store passed in, so a unit test runs it (T-UI-017).
 */
export const INTENT_SLOT_PREFIX = 'dn.checkout.intent.'

export const intentSlot = (owner: string) => `${INTENT_SLOT_PREFIX}${owner}`

export type SlotStorage = {
  readonly length: number
  key(index: number): string | null
  removeItem(key: string): void
}

// Removes the slot of every owner and nothing else; the caller handles a storage that throws.
export function clearIntentSlots(storage: SlotStorage) {
  const slots: string[] = []
  for (let index = 0; index < storage.length; index++) {
    const name = storage.key(index)
    if (name !== null && name.startsWith(INTENT_SLOT_PREFIX)) slots.push(name)
  }
  for (const name of slots) storage.removeItem(name)
}
