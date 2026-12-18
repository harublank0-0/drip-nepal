/*
 * When a page that follows no live channel reads its list again (docs/09 §13.12 rule 1; docs/08
 * §2.4, "Chat from the order page"; chat part C2; T-UI-071): the customer's `/messages` reads when
 * its tab is shown again and when the chat window closes, and only then. The decisions are here,
 * with the reload passed in (as `createBackGuard` has its history), so they run without a browser.
 *
 * - `shown()`: the tab was shown again. It reads, unless a chat window is open: that window
 *   follows its own conversation, and its close reads the list.
 * - `windowChanged(open)`: a chat window opened or closed. Opening reads nothing. Closing reads,
 *   and the caller calls it after the window has closed, once the back guard has dropped the
 *   window's history entry (`ChatLauncher`'s `onOpenChange`), so the reload never races it.
 * - Reads never overlap: one asked for while another runs makes one more after it, however many
 *   were asked for, and not while a window is open (its close asks again).
 * - `stop()` is for the page that is going away: nothing more is read, and a read still running
 *   starts no other when it ends. `start()` undoes it, so a refresher that React's StrictMode
 *   stopped between its two mounts works again on the second (a new one starts started).
 */
export type ListRefresh = {
  shown: () => void
  windowChanged: (open: boolean) => void
  start: () => void
  stop: () => void
}

export type ListRefreshDeps = {
  // Reads the list; `done` is called once, when the read has ended, whatever its end.
  reload: (done: () => void) => void
}

export function createListRefresh(deps: ListRefreshDeps): ListRefresh {
  let windowOpen = false
  let running = false
  let again = false
  let stopped = false

  function request() {
    if (stopped) return
    if (running) {
      again = true
      return
    }
    running = true
    again = false
    let ended = false
    deps.reload(() => {
      // A read ends once, whatever its callback does.
      if (ended) return
      ended = true
      running = false
      if (again && !windowOpen && !stopped) request()
    })
  }

  return {
    shown() {
      if (!windowOpen) request()
    },
    windowChanged(open) {
      windowOpen = open
      if (!open) request()
    },
    start() {
      stopped = false
    },
    stop() {
      stopped = true
      again = false
    },
  }
}
