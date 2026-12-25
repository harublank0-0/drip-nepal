import { useSyncExternalStore } from 'react'

// Below Tailwind's `md`, where the seller's workspace shows its bottom bar (docs/08 §2.7).
const NARROW = '(width < 48rem)'

function subscribe(changed: () => void) {
  const query = window.matchMedia(NARROW)
  query.addEventListener('change', changed)
  return () => query.removeEventListener('change', changed)
}

/*
 * Whether the screen is a phone's, for a control that stands in another place there. What only
 * looks different is CSS's work. A page rendered on the server starts as a wide one.
 */
export const useNarrowScreen = () =>
  useSyncExternalStore(
    subscribe,
    () => window.matchMedia(NARROW).matches,
    () => false
  )
