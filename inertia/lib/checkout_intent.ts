import {
  createIntentStore,
  GUEST_OWNER,
  type Intent,
  type IntentShown,
  type IntentStorage,
  type IntentStore,
} from '@shared/ui/checkout_intent'
import type { PlaceOrderBody } from '@shared/ui/checkout_review'

/*
 * The checkout intent in this tab's `sessionStorage` (docs/08 §11.4; 07 §5.3;
 * R1-S part 4g-ii): `shared/ui/checkout_intent.ts` holds the rules and takes the
 * store as a parameter; this module binds them to the browser. `sessionStorage`
 * survives a reload and in-tab navigation, disappears with the tab and is not
 * shared between tabs, so two tabs make two keys. Each call touches the store
 * only when it runs, never during the server render (docs/09 §13.8 rule 1), and
 * a browser that blocks storage keeps the intent in memory for the page's life.
 *
 * `owner` is the signed-in customer's ID, or `GUEST_OWNER`: the slot is
 * `dn.checkout.intent.<user id>` or `dn.checkout.intent.guest`, with the store after it in a store's
 * own checkout (`slotOwner`, shared/ui/checkout_intent_slots.ts). A guest's
 * stored body holds the name, phone, optional email and address they typed
 * (07 §5.3), and the name and place the review showed (`shown`, display only, so
 * that `CheckingOrderPanel` can say which order it is); it is cleared on a 201, on
 * a business refusal, when the order check finds the order, when the guest unticks
 * the 18+ box or presses "Sign in", when the entry is 72 hours old, and by the
 * checkout page of a signed-in customer (a guest who signed in by any route leaves
 * it behind). The guest has no account to sign out of.
 */
export { GUEST_OWNER }
export type { Intent }

function browserStorage(): IntentStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage
  } catch {
    return null
  }
}

let store: IntentStore | null = null
const current = () => {
  store ??= createIntentStore(browserStorage())
  return store
}

export const readIntent = (owner: string) => current().readIntent(owner)
export const intentFor = (owner: string, body: PlaceOrderBody, shown: IntentShown | null = null) =>
  current().intentFor(owner, body, shown)
export const markSent = (owner: string, intent: Intent) => current().markSent(owner, intent)
export const backToReady = (owner: string, intent: Intent) => current().backToReady(owner, intent)
export const clearIntent = (owner: string) => current().clearIntent(owner)
export const clearGuestIntents = () => current().clearGuestIntents()
