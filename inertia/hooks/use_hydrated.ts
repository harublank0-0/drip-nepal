import { useSyncExternalStore } from 'react'

/*
 * Whether the page is running in the browser past its first render
 * (docs/09 §13.8 rule 1; R1-S part 4g-ii): `false` in the server render and in
 * the render that hydrates the server's markup, `true` once React has hydrated
 * and in every render of a client-side visit. `useSyncExternalStore` hands the
 * server snapshot to the server render and to the hydrating one, so the two
 * agree, and the client snapshot after, with no effect and no state.
 *
 * What it is for: a `React.lazy` component suspends until its chunk has loaded,
 * and `renderToString`, which the server render uses, does not support
 * Suspense ("Switched to client rendering because the server rendering
 * aborted"), so a lazy component is rendered only once this says `true`.
 */
const subscribe = () => () => {}

export function useHydrated() {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false
  )
}
