/*
 * The back guard (docs/09 §13.12 rule 10; chat part C2; T-UI-074): what holds the browser's Back
 * button for an overlay that is not a page, such as the chat window, so that Back closes the
 * overlay and Inertia never hears of it.
 *
 * Inertia answers every `popstate` by restoring the page from its history state with a new key,
 * which remounts the page and empties a half-filled form. A listener cannot be put in front of
 * it when the overlay opens: for an event fired at `window` itself, Chromium runs the listeners
 * in the order they were added, capture or not, and Inertia added its own when the app started.
 * So `inertia/lib/back_guard.ts` adds one listener of this controller's first, in the entry file
 * before `createInertiaApp`, and never removes it. It does nothing while nothing is held: its
 * `popstate()` answers false and the event goes on. The decisions are here, with the history, the
 * URL and the timer passed in (as `createLiveConnection` does), so they run without a browser.
 *
 * Holding. `hold(onClosed)` adds one history entry, the page's own state and URL again, and
 * remembers the URL. While held:
 * - Back (a `popstate` at that URL) closes the overlay, once (`onClosed`), and the event is
 *   stopped: `popstate()` answers true.
 * - A jump of several entries (the Back button's long-press menu) lands on another URL: the
 *   overlay closes and the event goes through (false), so the URL and the page stay together.
 * - `release(done)` drops the entry by going back and runs `done` once the event came and was
 *   stopped, or after `BACK_WAIT_MS` if it did not, so the overlay is never kept open. The event
 *   that comes after that wait is still stopped, once, for `LATE_MS`; a Back after that is real
 *   and goes through.
 * - `abandon()` is for the holder that is gone (its component unmounted): the entry is dropped
 *   the same way with nobody to tell, unless the URL has already moved on, when going back would
 *   undo someone else's visit.
 * - `visited(url)` is for a visit to another URL that something else started: the overlay closes
 *   and the guard lets go without touching the history, which the visit is about to change.
 *
 * A second `hold` while one is held or being dropped answers null and pushes nothing, so two
 * launchers on one page, a double press and StrictMode's double effects make one entry. A handle
 * of a hold that is over does nothing (`release` runs its `done` at once).
 */
export type BackGuardDeps = {
  // Adds a history entry with the current state and URL (`history.pushState(history.state, '', location.href)`).
  push: () => void
  // `history.back()`.
  back: () => void
  // The current URL (`location.href`).
  href: () => string
  // Runs `run` after `delayMs`; the answer cancels it.
  later: (run: () => void, delayMs: number) => () => void
}

export type BackHold = {
  release: (done?: () => void) => void
  abandon: () => void
}

export type BackGuard = {
  hold: (onClosed: () => void) => BackHold | null
  // The listener's question: stop this `popstate` reaching Inertia?
  popstate: () => boolean
  visited: (url: string) => void
}

// How long `release` waits for the `popstate` of its `history.back()` before closing anyway.
export const BACK_WAIT_MS = 400
// How long after that a `popstate` that did come late is still taken for that one.
export const LATE_MS = 2000

type State =
  | { kind: 'idle' }
  | { kind: 'held'; id: number; url: string; onClosed: () => void }
  | { kind: 'dropping'; id: number; url: string; done: (() => void) | null; stop: () => void }
  | { kind: 'late'; url: string; stop: () => void }

function both(first: () => void, second: () => void) {
  return () => {
    first()
    second()
  }
}

export function createBackGuard(deps: BackGuardDeps): BackGuard {
  let state: State = { kind: 'idle' }
  let holds = 0

  // The entry is on its way out: `done` runs when the event comes, or after the wait without it.
  function drop(id: number, url: string, done: (() => void) | null) {
    const stop = deps.later(() => {
      const waiting = state
      if (waiting.kind !== 'dropping' || waiting.id !== id) return
      state = { kind: 'late', url, stop: deps.later(forget, LATE_MS) }
      waiting.done?.()
    }, BACK_WAIT_MS)
    // The state is set before going back, so an event that comes at once finds it.
    state = { kind: 'dropping', id, url, done, stop }
    deps.back()
  }

  function forget() {
    state = { kind: 'idle' }
  }

  function handle(id: number): BackHold {
    return {
      release(done) {
        const current = state
        if (current.kind === 'held' && current.id === id) {
          drop(id, current.url, done ?? null)
        } else if (current.kind === 'dropping' && current.id === id) {
          // Already closing: both are run, once each, when it is done.
          const first = current.done
          current.done = first && done ? both(first, done) : (done ?? first)
        } else {
          done?.()
        }
      },
      abandon() {
        const current = state
        if (current.kind !== 'held' || current.id !== id) return
        if (deps.href() === current.url) drop(id, current.url, null)
        else state = { kind: 'idle' }
      },
    }
  }

  return {
    hold(onClosed) {
      // A new overlay forgets the late event of the last one.
      if (state.kind === 'late') {
        state.stop()
        state = { kind: 'idle' }
      }
      if (state.kind !== 'idle') return null
      deps.push()
      holds += 1
      state = { kind: 'held', id: holds, url: deps.href(), onClosed }
      return handle(holds)
    },

    popstate() {
      const current = state
      if (current.kind === 'idle') return false
      const ours = deps.href() === current.url
      state = { kind: 'idle' }
      if (current.kind === 'held') {
        current.onClosed()
      } else {
        current.stop()
        if (current.kind === 'dropping') current.done?.()
      }
      return ours
    },

    visited(url) {
      const current = state
      if (current.kind !== 'held' || url === current.url) return
      state = { kind: 'idle' }
      current.onClosed()
    },
  }
}
