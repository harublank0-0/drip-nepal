import { useRef, type RefObject } from 'react'

/*
 * One `Idempotency-Key` per intent (docs/06 §7.1, docs/09 §13.4): `for(body)`
 * returns the same UUID while the body is unchanged, so a retry replays, and a
 * new one when the body changes; `reset()` after a success starts a new
 * intent. Called in submit handlers, never during render (SSR rule 2).
 *
 * `held` is where the intent is kept when it must outlive the component: a dialog closed after an
 * answer that never came gives the page its key, so the same values sent from the next dialog
 * replay (the stock dialogs; T-UI-090).
 */
export type Intent = { body: string; key: string }

export function useIntentKey<Body>(held?: RefObject<Intent | null>) {
  const own = useRef<Intent | null>(null)
  const current = held ?? own
  return {
    for(body: Body) {
      const canonical = JSON.stringify(body)
      if (current.current?.body !== canonical) {
        current.current = { body: canonical, key: crypto.randomUUID() }
      }
      return current.current.key
    },
    reset() {
      current.current = null
    },
  }
}
