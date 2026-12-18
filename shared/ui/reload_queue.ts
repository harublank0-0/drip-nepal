/*
 * The one background read of a page that follows a live channel (docs/09 §13.12 rules 1, 7 and 8;
 * docs/08 §2.5 "Messages in the seller area"; chat part C2; T-UI-071): the seller layout asks for a
 * partial reload of the shared `chat` prop, and of the Messages page's own props, on every signal
 * and after every reconnect. The decisions are here, with the reload passed in (as `createListRefresh`
 * has its own), so they run without a browser.
 *
 * - Reads never overlap: `ask()` while one runs makes exactly one more after it, however many
 *   were asked for.
 * - `hold()` is for a visit the member started: nothing starts while it lasts, and a read still
 *   running is cancelled (`reload` hands back its cancel) and owed again, so an old answer can never
 *   land on the page the member's visit has just shown. `release()` ends the hold and makes the one
 *   read that is owed, if any, once the cancelled one has ended.
 * - `stop()` is for the layout that is going away: nothing more is read, a read still running is
 *   cancelled and starts no other when it ends. `start()` undoes it, so a queue that React's
 *   StrictMode stopped between its two mounts works again on the second.
 */
export type ReloadQueue = {
  ask: () => void
  hold: () => void
  release: () => void
  start: () => void
  stop: () => void
}

export type ReloadQueueDeps = {
  // Starts one read; `done` is called once, when it has ended, whatever its end. Returns what cancels it.
  reload: (done: () => void) => () => void
}

export function createReloadQueue(deps: ReloadQueueDeps): ReloadQueue {
  let wanted = false
  let holding = false
  let running = false
  let stopped = false
  // The read that is running, with the cancel `reload` handed back (known once `reload` returns).
  let current: { cancel: () => void } | null = null

  function pump() {
    if (stopped || holding || running || !wanted) return
    wanted = false
    running = true
    let ended = false
    const read = { cancel: () => {} }
    current = read
    read.cancel = deps.reload(() => {
      // A read ends once, whatever its callback does.
      if (ended) return
      ended = true
      running = false
      if (current === read) current = null
      pump()
    })
  }

  return {
    ask() {
      if (stopped) return
      wanted = true
      pump()
    },
    hold() {
      holding = true
      if (running) {
        // The answer that is coming would be older than the visit's: read again after it.
        wanted = true
        current?.cancel()
      }
    },
    release() {
      holding = false
      pump()
    },
    start() {
      stopped = false
    },
    stop() {
      stopped = true
      wanted = false
      current?.cancel()
    },
  }
}
