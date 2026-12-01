import { clearCheckoutSlots } from '@shared/ui/checkout_intent_slots'

/*
 * Sign-out forgets the checkout's `sessionStorage` entries of this tab: every
 * checkout intent (docs/08 §11.4 rule 3; R1-S part 4g-ii) and every checkout draft
 * (§7.1 "Session expiry"; R1-S part 4g-iii-b). The sign-out hook is in every page's
 * JavaScript, so it imports this module and not the intent store or the draft rules,
 * which only the checkout page needs (inertia/lib/checkout_intent.ts,
 * inertia/lib/checkout_draft.ts; T-UI-012). It touches `sessionStorage` only when it
 * runs, never during the server render (docs/09 §13.8 rule 1), and a browser that
 * blocks storage has nothing to clear.
 */
export function clearCheckoutStorage() {
  try {
    if (typeof window !== 'undefined') clearCheckoutSlots(window.sessionStorage)
  } catch {
    // Storage blocked or unreadable: no entry was kept there.
  }
}
