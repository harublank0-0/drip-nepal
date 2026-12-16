/*
 * The browser's live-update connection, as rules (docs/09 §13.12 rules 1 to 5; docs/08 §4.3;
 * ADR-0021; chat part C2; `T-UI-073`). Pure, so they are tested without a browser or the
 * library: `createLiveConnection` takes everything outside itself as an argument, the way a test
 * hands it a fake stream, and `inertia/lib/live_client.ts` hands it the real one, made with
 * `@adonisjs/transmit-client`.
 *
 * What the rules say:
 * - One connection per tab. The first channel followed makes a stream, and releasing the last
 *   one closes it. Several followers of one channel share its subscription.
 * - Every stream draws a new `uid` (`deps.uid`). The library keeps one for the life of a client,
 *   so a new client is a new `uid`: the server refuses a `uid` that an old stream still holds
 *   (06 §2.5), which a reconnect that kept it would meet again.
 * - A stream that ends closed for good (a refused `events`, or the library's last failed
 *   reconnect) is discarded and replaced after `renewDelay(failures)`. The browser does not retry
 *   after an answer other than 200, and each attempt costs a `live_ip` point that a carrier's
 *   network shares (06 §9.1), so the wait grows to a minute. It starts again once a stream opens.
 * - A signal sent while the stream was down is lost. So once a failure was seen, each channel's
 *   `onReconnect` runs when the channel is subscribed again, whether the same stream reconnected
 *   or a new one replaced it, and the page reads what it shows again. It never runs after a first
 *   open that no failure came before, and runs after the subscribe is answered, so no signal falls
 *   between the page's read and the subscribe.
 * - A refused subscribe leaves the channel `failed`. The hook reads again when its tab is shown
 *   again, and the next open asks again.
 */

// The waits before a new stream, by the number of failures in a row: 1, 2, 4, 8, 16 and 32 seconds, then a minute [Assumption].
export const RENEW_DELAYS_MS: readonly number[] = [1000, 2000, 4000, 8000, 16000, 32000, 60000]

/*
 * The wait before the stream that replaces one that failed. `failures` counts the failures in a
 * row, the one being handled included, so the first is 1 and gets the first wait; a count past
 * the table gets the last, and a count under 1 or not a number the first.
 */
export function renewDelay(failures: number): number {
  if (Number.isNaN(failures)) return RENEW_DELAYS_MS[0]
  const index = Math.min(Math.max(Math.trunc(failures), 1), RENEW_DELAYS_MS.length) - 1
  return RENEW_DELAYS_MS[index]
}

/*
 * What a page is told about the channel it follows: `connecting` before its first answer,
 * `live` once its subscribe was accepted while the stream is open, `retrying` while the stream is
 * down or waiting to be replaced, and `failed` after a refused subscribe.
 */
export type LiveState = 'connecting' | 'live' | 'retrying' | 'failed'

// A signal's payload: IDs and fixed words only, never text (07 §4.5).
export type Signal = Record<string, string>

export type ChannelHandlers = {
  onSignal: (signal: Signal) => void
  // The page reads again what it shows: a gap in the stream may have lost a signal.
  onReconnect: () => void
  onState: (state: LiveState) => void
}

/*
 * What the connection hears from one stream, which `deps.open` is given and its stream calls,
 * never before `open` has returned:
 * - `opened`: the stream opened, the first time and after each reconnect;
 * - `dropped`: it dropped and the browser is reconnecting it;
 * - `closed`: it is closed for good, so a new one must replace it (calling it twice is harmless);
 * - `signal`: a signal arrived on a channel;
 * - `subscribed`: the server answered a subscribe of `channel`, from the connection's own ask or
 *   from the library's after a reconnect.
 */
export type StreamEvents = {
  opened: () => void
  dropped: () => void
  closed: () => void
  signal: (channel: string, signal: Signal) => void
  subscribed: (channel: string, accepted: boolean) => void
}

/*
 * One stream. `subscribe` is asked of an open stream only, once for each channel at each open (a
 * stream that subscribes again after a reconnect by itself answers that through `subscribed`, and
 * the ask does nothing more); `unsubscribe` is for a channel released while others stay; `close`
 * ends the stream, and the server forgets its channels with it. The calls for one channel may
 * come in any order and at any time, a channel released and followed again at once included: the
 * stream makes the server's state match the last call, and answers each `subscribe` through
 * `subscribed` (`shared/ui/live_subscriptions.ts`).
 */
export type LiveStream = {
  subscribe: (channel: string) => void
  unsubscribe: (channel: string) => void
  close: () => void
}

export type LiveConnectionDeps = {
  // A new random `uid`: each stream the connection makes calls it once.
  uid: () => string
  open: (uid: string, events: StreamEvents) => LiveStream
  // Runs `run` after `delayMs`; returns the call that cancels it.
  schedule: (run: () => void, delayMs: number) => () => void
}

type Follower = { handlers: ChannelHandlers; state: LiveState | null }

type ChannelPhase = 'waiting' | 'asked' | 'live' | 'failed'

type Channel = {
  followers: Set<Follower>
  phase: ChannelPhase
  // A failure was seen since this channel's last answer, so the page owes itself a read.
  owesRead: boolean
}

// Where the stream is: before its first open, open, or down or waiting to be replaced.
type StreamStatus = 'connecting' | 'open' | 'retrying'

export type LiveConnection = {
  // Follows `channel` until the returned function is called, which is harmless to call twice.
  follow: (channel: string, handlers: ChannelHandlers) => () => void
}

export function createLiveConnection(deps: LiveConnectionDeps): LiveConnection {
  const channels = new Map<string, Channel>()
  let stream: LiveStream | null = null
  // Told apart so that what a stream we have dropped still says is ignored.
  let generation = 0
  let status: StreamStatus = 'connecting'
  let failures = 0
  let cancelRenewal: (() => void) | null = null

  function stateOf(channel: Channel): LiveState {
    if (status !== 'open') return status
    if (channel.phase === 'live') return 'live'
    if (channel.phase === 'failed') return 'failed'
    // Open again, but this channel's subscribe after the gap is not answered yet.
    return channel.owesRead ? 'retrying' : 'connecting'
  }

  function tell(channel: Channel) {
    const state = stateOf(channel)
    for (const follower of [...channel.followers]) {
      if (follower.state === state) continue
      follower.state = state
      follower.handlers.onState(state)
    }
  }

  function tellAll() {
    for (const channel of channels.values()) tell(channel)
  }

  // The stream is down: every channel owes its page a read once it is subscribed again.
  function down() {
    status = 'retrying'
    for (const channel of channels.values()) channel.owesRead = true
    tellAll()
  }

  function start(replacing: boolean) {
    generation += 1
    const mine = generation
    status = replacing ? 'retrying' : 'connecting'
    const current = () => mine === generation
    stream = deps.open(deps.uid(), {
      opened: () => {
        if (!current() || !stream) return
        status = 'open'
        failures = 0
        for (const [name, channel] of channels) {
          channel.phase = 'asked'
          stream.subscribe(name)
        }
        tellAll()
      },
      dropped: () => {
        if (current()) down()
      },
      closed: () => {
        if (!current()) return
        // Nothing more this stream says counts, and its answers are no longer awaited.
        generation += 1
        stream?.close()
        stream = null
        down()
        failures += 1
        cancelRenewal = deps.schedule(() => {
          cancelRenewal = null
          if (channels.size > 0) start(true)
        }, renewDelay(failures))
      },
      signal: (name, signal) => {
        if (!current()) return
        for (const follower of [...(channels.get(name)?.followers ?? [])]) {
          follower.handlers.onSignal(signal)
        }
      },
      subscribed: (name, accepted) => {
        const channel = channels.get(name)
        /*
         * An answer that arrives while the stream is down answers nothing: the next open asks
         * every channel again, and the read the page is owed waits for that answer, which comes
         * after the subscribe that follows the gap.
         */
        if (!current() || status !== 'open' || !channel) return
        channel.phase = accepted ? 'live' : 'failed'
        tell(channel)
        if (!channel.owesRead) return
        channel.owesRead = false
        for (const follower of [...channel.followers]) follower.handlers.onReconnect()
      },
    })
  }

  // The last channel is gone: close the stream, forget any wait and start from the beginning.
  function shutDown() {
    generation += 1
    cancelRenewal?.()
    cancelRenewal = null
    stream?.close()
    stream = null
    status = 'connecting'
    failures = 0
  }

  function follow(name: string, handlers: ChannelHandlers) {
    const follower: Follower = { handlers, state: null }
    let channel = channels.get(name)
    if (!channel) {
      channel = { followers: new Set(), phase: 'waiting', owesRead: false }
      channels.set(name, channel)
      if (stream && status === 'open') {
        channel.phase = 'asked'
        stream.subscribe(name)
      }
    }
    channel.followers.add(follower)
    // A first channel starts the stream, unless one is waiting to be replaced.
    if (!stream && !cancelRenewal) start(false)
    tell(channel)

    let released = false
    return () => {
      if (released) return
      released = true
      const held = channels.get(name)
      if (!held) return
      held.followers.delete(follower)
      if (held.followers.size > 0) return
      channels.delete(name)
      if (channels.size === 0) shutDown()
      else stream?.unsubscribe(name)
    }
  }

  return { follow }
}
