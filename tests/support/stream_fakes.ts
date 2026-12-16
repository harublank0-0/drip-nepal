import { EventEmitter } from 'node:events'
import type { ServerResponse } from 'node:http'
import type { LiveStreamTimers } from '#modules/platform/live_streams'

/*
 * Fakes for the tests of the open-stream registry (`#modules/platform/live_streams`, T-OPS-028):
 * a response that the registry can hold, and the timers and dice it can be given in place of the real
 * ones. The registry has no use for anything else of a response: it listens for `close` and calls
 * `end()` at the stream's age.
 */

// A response as the registry sees one: `end()` is counted, and `close()` makes it emit `close`, as Node does when a response is over.
export class FakeResponse extends EventEmitter {
  destroyed = false
  ended = 0

  end() {
    this.ended += 1
    return this
  }

  close() {
    this.destroyed = true
    this.emit('close')
  }

  // The same object as the type the registry takes.
  get response() {
    return this as unknown as ServerResponse
  }
}

type Entry = {
  callback: () => void
  at: number
  // The period of an interval; null for a timeout.
  every: number | null
  unrefs: number
}

/*
 * A clock that moves only when the test says so. `tick(ms)` runs every timer that falls due in the
 * next `ms` milliseconds, in order, an interval each time it comes round, and leaves the clock `ms`
 * later. A timer that is cleared never runs. `random` is what the registry's dice answer, 0 until
 * `setRandom` changes it.
 */
export function fakeTimers() {
  let now = 0
  let randomValue = 0
  const live = new Map<NodeJS.Timeout, Entry>()
  const everMade: Entry[] = []
  // The `milliseconds` of each `setTimeout` and each `setInterval` call, in order.
  const timeoutDelays: number[] = []
  const intervalPeriods: number[] = []

  function make(callback: () => void, milliseconds: number, every: number | null) {
    const entry: Entry = { callback, at: now + milliseconds, every, unrefs: 0 }
    const handle = {
      unref() {
        entry.unrefs += 1
        return this
      },
    } as unknown as NodeJS.Timeout
    live.set(handle, entry)
    everMade.push(entry)
    return handle
  }

  const timers: LiveStreamTimers = {
    setTimeout: (callback, milliseconds) => {
      timeoutDelays.push(milliseconds)
      return make(callback, milliseconds, null)
    },
    clearTimeout: (timer) => {
      live.delete(timer)
    },
    setInterval: (callback, milliseconds) => {
      intervalPeriods.push(milliseconds)
      return make(callback, milliseconds, milliseconds)
    },
    clearInterval: (timer) => {
      live.delete(timer)
    },
    random: () => randomValue,
  }

  // The timer that is due first by `end`, or undefined.
  function nextDue(end: number) {
    let due: [NodeJS.Timeout, Entry] | undefined
    for (const pair of live) {
      if (pair[1].at <= end && (due === undefined || pair[1].at < due[1].at)) due = pair
    }
    return due
  }

  function tick(milliseconds: number) {
    const end = now + milliseconds
    let due = nextDue(end)
    while (due) {
      const [handle, entry] = due
      now = entry.at
      if (entry.every === null) live.delete(handle)
      else entry.at += entry.every
      entry.callback()
      due = nextDue(end)
    }
    now = end
  }

  return {
    timers,
    tick,
    timeoutDelays,
    intervalPeriods,
    setRandom: (value: number) => {
      randomValue = value
    },
    // The timers that are set and not cleared, and have not run (an interval always has not).
    pendingTimeouts: () => [...live.values()].filter((entry) => entry.every === null).length,
    pendingIntervals: () => [...live.values()].filter((entry) => entry.every !== null).length,
    // How many timers were ever made, and how many of them had `unref()` called exactly once.
    made: () => everMade.length,
    unreffed: () => everMade.filter((entry) => entry.unrefs === 1).length,
  }
}
