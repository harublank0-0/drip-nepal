import type { TermStore } from './recent_searches.js'

/*
 * Whether a member keeps the seller sidebar with its names or folded to its icons (docs/08 §2.7,
 * §6.3), kept in this browser only: it is how this person uses this screen, not a setting of the
 * shop. A store that is blocked, full or damaged holds no choice, and then the width of the
 * window decides. The store is passed in, so the logic runs in a unit test; in the browser it is
 * `localStorage` (inertia/lib/sidebar_open.ts).
 */
export type SidebarChoice = 'full' | 'icons'

const KEY = 'dripnepal.seller.sidebar'

export function readSidebarChoice(store: Pick<TermStore, 'getItem'>): SidebarChoice | null {
  try {
    const kept = store.getItem(KEY)
    return kept === 'full' || kept === 'icons' ? kept : null
  } catch {
    return null
  }
}

export function writeSidebarChoice(store: Pick<TermStore, 'setItem'>, choice: SidebarChoice) {
  try {
    store.setItem(KEY, choice)
  } catch {
    // A full or blocked store: the choice holds until the page is loaded again.
  }
}

// Whether the names show: the member's choice at every width, and without one a wide window's.
export const sidebarOpens = (choice: SidebarChoice | null, wide: boolean) =>
  choice === null ? wide : choice === 'full'
