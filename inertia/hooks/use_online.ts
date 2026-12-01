import { useSyncExternalStore } from 'react'

/*
 * Whether the browser says it is online (docs/08 §8.4; R1-S part 4g-iii-a):
 * `navigator.onLine`, kept current by the window's `online` and `offline`
 * events. `useSyncExternalStore` gives the server render and the render that
 * hydrates the server's markup `true`, so the two agree, and the browser's own
 * answer after, with no effect and no state (docs/09 §13.8 rule 1). It is a
 * hint, not proof: `true` can still mean no connection, so a call that fails
 * is handled whatever this says. It is `false` only when the browser knows it
 * has no network, which is when "Checking your order…" waits for the `online`
 * event instead of asking (08 §11.4 step 1).
 */
function subscribe(onChange: () => void) {
  window.addEventListener('online', onChange)
  window.addEventListener('offline', onChange)
  return () => {
    window.removeEventListener('online', onChange)
    window.removeEventListener('offline', onChange)
  }
}

export function useOnline() {
  return useSyncExternalStore(
    subscribe,
    () => navigator.onLine,
    () => true
  )
}
