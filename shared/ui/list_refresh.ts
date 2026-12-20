/*
 * When a page that follows no live channel reads its list again (docs/09 §13.12 rule 1; docs/08
 * §2.4, "Chat from the order page"; chat parts C2 and C3; T-UI-071): the customer's `/messages` reads when
 * its tab is shown again and when the chat window closes, and otherwise only when the page asks
 * for a read it waits for. The decisions are here, with the reload passed in (as `createBackGuard`
 * has its history), so they run without a browser.
 *
 * - `shown()`: the tab was shown again. It reads, unless a chat window is open: that window
 *   follows its own conversation, and its close reads the list.
 * - `windowChanged(open)`: a chat window opened or closed. Opening reads nothing. Closing reads,
 *   and the caller calls it after the window has closed, once the back guard has dropped the
 *   window's history entry (`ChatLauncher`'s `onOpenChange`), so the reload never races it.
 * - `read()`: the guest's Messages page asks for a read and waits for it (after a right email
 *   code, after its chats are closed, before it says that a code did not work). It settles with
 *   the first read that started after the call, what that read brought or null when it failed, so
 *   an older read that was already running never answers for it. It is not held back by an open
 *   window: the page asked.
 * - `reads()` and `onRead(listener)`: how many reads have started, and what each read brought as
 *   it ends, with its number. A page that has to forget what an older read may still bring takes
 *   `reads()` as its mark and trusts only a read that started after it (`freshAfter`).
 * - Reads never overlap: one asked for while another runs makes one more after it, however many
 *   were asked for, and not while a window is open (its close asks again), unless a `read()` is
 *   waiting.
 * - `stop()` is for the page that is going away: nothing more is read, a `read()` that waits is
 *   settled with null, and a read still running starts no other when it ends. `start()` undoes it,
 *   so a refresher that React's StrictMode stopped between its two mounts works again on the
 *   second (a new one starts started).
 */
export type ListRead<R> = { number: number; result: R | null }

export type ListRefresh<R = unknown> = {
  shown: () => void
  windowChanged: (open: boolean) => void
  read: () => Promise<R | null>
  reads: () => number
  onRead: (listener: (read: ListRead<R>) => void) => () => void
  start: () => void
  stop: () => void
}

export type ListRefreshDeps<R = unknown> = {
  // Reads the list; `done` is called once, when the read has ended, whatever its end, with what it
  // brought, or with nothing (or null) when it brought none.
  reload: (done: (result?: R | null) => void) => void
}

/*
 * Whether a read tells a page that forgot its list (the chats were closed here) to show the list
 * again: only a read that started after the page took its mark, and succeeded. An older read may
 * answer after the close with the chats that the close has just ended.
 */
export function freshAfter(mark: number, read: { number: number; result: unknown }): boolean {
  return read.result !== null && read.number > mark
}

export function createListRefresh<R = unknown>(deps: ListRefreshDeps<R>): ListRefresh<R> {
  let windowOpen = false
  let running = false
  let again = false
  let stopped = false
  let started = 0
  // Who waits for a read, and the number of the first read that may answer: one that starts after the call.
  const waiting: { from: number; resolve: (result: R | null) => void }[] = []
  const listeners = new Set<(read: ListRead<R>) => void>()

  function request() {
    if (stopped) return
    if (running) {
      again = true
      return
    }
    running = true
    again = false
    started += 1
    const number = started
    let ended = false
    deps.reload((result) => {
      // A read ends once, whatever its callback does.
      if (ended) return
      ended = true
      running = false
      const brought = result ?? null
      const answered = waiting.filter((waiter) => waiter.from <= number)
      waiting.splice(0, waiting.length, ...waiting.filter((waiter) => waiter.from > number))
      for (const waiter of answered) waiter.resolve(brought)
      if (!stopped) for (const listener of listeners) listener({ number, result: brought })
      if (again && (!windowOpen || waiting.length > 0) && !stopped) request()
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
    read() {
      if (stopped) return Promise.resolve(null)
      return new Promise((resolve) => {
        waiting.push({ from: started + 1, resolve })
        request()
      })
    },
    reads: () => started,
    onRead(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    start() {
      stopped = false
    },
    stop() {
      stopped = true
      again = false
      for (const waiter of waiting.splice(0)) waiter.resolve(null)
    },
  }
}
