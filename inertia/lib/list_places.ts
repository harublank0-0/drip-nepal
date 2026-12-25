import { router } from '@inertiajs/react'
import { createListPlaces } from '@shared/ui/list_places'

/*
 * The places of the seller's lists in this tab (`shared/ui/list_places.ts`). They live as long as
 * the document: a reload of the page starts again from the lists as they are.
 */
export const listPlaces = createListPlaces()

// Seller pages render in the browser only; the module may still be loaded without one.
if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => listPlaces.historyStep())
  // Back or Forward that loaded the document again, from another site say: Inertia shows the page
  // its history entry holds, as after a step.
  const [loaded] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]
  if (loaded?.type === 'back_forward') listPlaces.historyStep()
  router.on('start', (event) => {
    if (!event.detail.visit.async) listPlaces.visitStarts()
  })
  // Inertia puts the scroll back in the next frame, asked for before it says `navigate`, so this
  // frame callback runs right after its own.
  router.on('navigate', () => window.requestAnimationFrame(() => listPlaces.landed()))
}
