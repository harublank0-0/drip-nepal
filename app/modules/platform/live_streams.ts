import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'
import transmit from '@adonisjs/transmit/services/main'
import { InvariantViolation } from '#exceptions/programming_errors'

/*
 * The web process's open live-update streams (ADR-0021, chat part C2; docs/07
 * §4.8 "Open streams", which owns the values below, and docs/06 §2.5, which
 * gives the answers). The `events` route (start/routes/live.ts) asks this
 * registry, before the library runs, whether a stream may open, and the two
 * `POST` routes ask who opened a `uid`. The library keys everything by `uid`
 * alone, so without these records a second stream with a held `uid` would take
 * the first one's channels over, and nothing would bound what one caller, or one
 * client network, can hold open.
 *
 * Everything is in memory, per process: one web process holds every stream
 * (ADR-0021, docs/03 D1), and a stream cannot outlive its process. The registry
 * imports nothing from `identity` or `shops`: an opener is a string the route
 * builds (`user:{id}` for a signed-in user, `guest:{visitorId}` for a guest browser), and a
 * network is the string `clientNetwork` gives.
 *
 * Nothing here logs a `uid`, an opener or a network (docs/09 §7.3): the one line
 * the registry writes is the count, `live.streams`, of numbers only.
 */

export const LIVE_STREAM_LIMITS = {
  // Open streams for one opener, that is one signed-in user or one guest browser [Assumption].
  perOpener: 20,
  // Open streams for one client network [Assumption].
  perNetwork: 100,
  // A stream is ended this long after it opened, plus a random 0 to `maxAgeSpreadMs`, so that
  // streams opened together, as after a deploy, do not all reconnect together [Assumption].
  maxAgeMs: 1_800_000,
  maxAgeSpreadMs: 300_000,
  // The `live.streams` line is written this often while any stream is open [Assumption].
  countEveryMs: 300_000,
} as const

export type LiveStreamRefusal = 'uid_held' | 'opener_cap' | 'network_cap'

/*
 * What the registry uses of a response, declared here and not imported from `node:http`, which
 * only a module's `providers/` folder may import (T-SEC-016, docs/07 TM-13): whether it is gone,
 * how to end it, and when it closes. A Node `ServerResponse` is one, and so is a test's fake.
 */
export type LiveStreamResponse = {
  readonly destroyed: boolean
  end(): unknown
  once(event: 'close', listener: () => void): unknown
}

/*
 * The timers and the dice the registry uses, in one place so that a unit test can
 * move the clock by hand instead of waiting 30 minutes (`setLiveStreamTimers`).
 * The registry calls `unref()` on every handle it gets back, so neither timer keeps
 * the process alive: the stop on SIGTERM must not wait for a registry timer.
 */
export type LiveStreamTimers = {
  setTimeout(callback: () => void, milliseconds: number): NodeJS.Timeout
  clearTimeout(timer: NodeJS.Timeout): void
  setInterval(callback: () => void, milliseconds: number): NodeJS.Timeout
  clearInterval(timer: NodeJS.Timeout): void
  // A number from 0 up to, not including, 1.
  random(): number
}

const REAL_TIMERS: LiveStreamTimers = {
  setTimeout: (callback, milliseconds) => setTimeout(callback, milliseconds),
  clearTimeout: (timer) => clearTimeout(timer),
  setInterval: (callback, milliseconds) => setInterval(callback, milliseconds),
  clearInterval: (timer) => clearInterval(timer),
  random: () => Math.random(),
}

let timers: LiveStreamTimers = REAL_TIMERS

type OpenStream = { opener: string; network: string; ageTimer: NodeJS.Timeout }

// The open streams by `uid`, and how many each opener and each client network holds.
const streams = new Map<string, OpenStream>()
const perOpener = new Map<string, number>()
const perNetwork = new Map<string, number>()
let countTimer: NodeJS.Timeout | null = null
let draining = false

function add(counts: Map<string, number>, key: string) {
  counts.set(key, (counts.get(key) ?? 0) + 1)
}

// A key at zero is deleted, so the size of the map is the number of openers or networks that hold a stream.
function remove(counts: Map<string, number>, key: string) {
  const left = (counts.get(key) ?? 0) - 1
  if (left > 0) counts.set(key, left)
  else counts.delete(key)
}

export function liveStreamTotals() {
  return { open: streams.size, openers: perOpener.size, networks: perNetwork.size }
}

// The count line of docs/07 §4.8: numbers only, so it names no user, network or `uid`.
function logCount() {
  logger.info({ event: 'live.streams', ...liveStreamTotals() }, 'the open live-update streams')
}

function stopCounting() {
  if (countTimer === null) return
  timers.clearInterval(countTimer)
  countTimer = null
}

/*
 * Forgets a stream and clears its age timer. A close that comes after `resetLiveStreams`, or
 * for a response whose `uid` a later stream now holds, finds a different record and changes
 * nothing.
 */
function forget(uid: string, record: OpenStream) {
  if (streams.get(uid) !== record) return
  timers.clearTimeout(record.ageTimer)
  streams.delete(uid)
  remove(perOpener, record.opener)
  remove(perNetwork, record.network)
  if (streams.size === 0) stopCounting()
}

/*
 * Checks the `uid` and both caps and, when the stream is admitted, records it in the same
 * synchronous call, so that two requests cannot both take the last place under a cap: there
 * is no `await` between the check and the record, and Node runs one request's JavaScript at a
 * time. Refused in this order: a `uid` that an open stream holds, whoever opened it; the
 * opener's cap; the client network's cap. A refusal records nothing.
 *
 * An admitted stream is ended with `response.end()` at its age, and forgotten, with its timer
 * cleared, when the response emits `close`, which Node does after every response, however it
 * ended. A response that has closed already will not emit it again, so nothing is recorded
 * for it, where a record would hold its `uid` and a place under both caps until the process
 * stops. The `events` route never gets this far with such a response, since it must not hand it
 * to the library either (start/routes/live.ts); this is the second net, and for it `null` means
 * only that nothing was refused.
 */
export function reserveLiveStream(stream: {
  uid: string
  opener: string
  network: string
  response: LiveStreamResponse
}): LiveStreamRefusal | null {
  const { uid, opener, network, response } = stream
  if (streams.has(uid)) return 'uid_held'
  if ((perOpener.get(opener) ?? 0) >= LIVE_STREAM_LIMITS.perOpener) return 'opener_cap'
  if ((perNetwork.get(network) ?? 0) >= LIVE_STREAM_LIMITS.perNetwork) return 'network_cap'
  if (response.destroyed) return null

  const age =
    LIVE_STREAM_LIMITS.maxAgeMs +
    Math.floor(timers.random() * (LIVE_STREAM_LIMITS.maxAgeSpreadMs + 1))
  const ageTimer = timers.setTimeout(() => {
    response.end()
  }, age)
  ageTimer.unref()

  const record: OpenStream = { opener, network, ageTimer }
  streams.set(uid, record)
  add(perOpener, opener)
  add(perNetwork, network)
  if (countTimer === null) {
    countTimer = timers.setInterval(logCount, LIVE_STREAM_LIMITS.countEveryMs)
    countTimer.unref()
  }
  response.once('close', () => forget(uid, record))
  return null
}

// The opener of the open stream that holds `uid`, or null when no open stream does.
export function liveStreamOpener(uid: string): string | null {
  return streams.get(uid)?.opener ?? null
}

/*
 * Whether the process is draining after SIGTERM. Once it is, a stream requested answers an
 * empty 503 before the library runs: the library has closed its manager, so it would destroy
 * the response and `response.stream()` would throw one 500 `http.error` for each reconnect
 * (docs/11 §7.3). It never ends, since the process is stopping.
 */
export function liveDraining(): boolean {
  return draining
}

export function markLiveDraining(): void {
  draining = true
}

/*
 * What `bin/server.ts` calls on SIGTERM, and again from its `terminating` hook: marks the process as
 * draining, so that no later request opens a stream, and closes every stream the library holds
 * (docs/11 §7.3 step 1). Every call after the first changes nothing. The responses' `close`
 * events then forget each stream and clear its timer, so no timer outlives them.
 */
export function closeLiveStreams(): void {
  markLiveDraining()
  transmit.closeAllStreams()
}

/*
 * Tests only: forgets every record and timer and the draining mark, so a test starts from an
 * empty registry. It does not reopen the library's manager, which `closeAllStreams()` closes for the
 * life of the process, so a test never calls `closeLiveStreams`.
 */
export function resetLiveStreams(): void {
  if (!app.inTest) throw new InvariantViolation('resetLiveStreams is for tests only')
  for (const record of streams.values()) timers.clearTimeout(record.ageTimer)
  streams.clear()
  perOpener.clear()
  perNetwork.clear()
  stopCounting()
  draining = false
}

// Tests only: the timers and dice the registry uses from now on; `null` brings the real ones back. Call it with an empty registry.
export function setLiveStreamTimers(replacement: LiveStreamTimers | null): void {
  if (!app.inTest) throw new InvariantViolation('setLiveStreamTimers is for tests only')
  timers = replacement ?? REAL_TIMERS
}
