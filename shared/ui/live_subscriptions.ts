import type { Signal } from './live_connection.js'

/*
 * The subscribes and unsubscribes of one live-update stream, in the order the connection asks for
 * them (docs/09 §13.12 rules 2 to 5; chat part C2; `T-UI-073`). Pure, so a test hands it a model
 * of the library instead of the library: `inertia/lib/live_client.ts` hands it the real
 * `Transmit` of `@adonisjs/transmit-client`.
 *
 * Why it exists. The library's `Subscription` is one object per channel with a state of its own
 * [Verified-repo `@adonisjs/transmit-client` 1.1.0 `src/subscription.ts`, `src/transmit.ts`]:
 * `create()` sends nothing for one that is already created, and `delete()` sends nothing for one
 * that is not created yet, so a call made while the other is still in flight does nothing; when a
 * `delete()` is accepted the object is marked deleted and leaves the client's map, so the
 * client's next `subscription(channel)` is a new object, and a signal is looked up in that map,
 * so a handler on the old object hears nothing. A channel released and followed again on the same
 * stream would therefore wait for an answer that never comes, or be subscribed on the server with
 * nothing listening. So the calls for one channel never overlap: each waits for the one before it,
 * and each looks at what is wanted when its turn comes, not when it was asked for.
 *
 * What the stream says in the end is what the last call asked for:
 * - `subscribe`: the server holds the channel for this stream, and the connection hears one
 *   answer (`events.subscribed`) for it. An answer comes from the library's own request, which this
 *   module is told of (`requestSent`, `requestAnswered`), or, when the channel is already
 *   subscribed and no request is on its way, from this module at once.
 * - `unsubscribe`: the server no longer holds it, and no handler is left on the channel.
 * - Nothing is asked of a stream that is down or closed: the connection asks every channel again
 *   at the next open, and a library call made while the stream is down would wait, polling every
 *   100 ms, for ever when it never opens.
 */

// What this module uses of the library's `Subscription`.
export type LibrarySubscription = {
  readonly isCreated: boolean
  create: () => Promise<void>
  delete: () => Promise<void>
  onMessage: <T>(handler: (message: T) => void) => () => void
}

// What it uses of the library's `Transmit`: the object for a channel, the same one until a delete is accepted.
export type LibraryClient = { subscription: (channel: string) => LibrarySubscription }

export type ChannelEvents = {
  signal: (channel: string, signal: Signal) => void
  subscribed: (channel: string, accepted: boolean) => void
}

export type ChannelSubscriber = {
  subscribe: (channel: string) => void
  unsubscribe: (channel: string) => void
  // The stream opened (true) or dropped or closed (false), as the source says it.
  setConnected: (connected: boolean) => void
  // The library sent a subscribe request for `channel`, and its answer: whoever asked for it.
  requestSent: (channel: string) => void
  requestAnswered: (channel: string, accepted: boolean) => void
  // The stream is closed for good: whatever is still queued does nothing.
  close: () => void
}

type Slot = {
  // What the last call asked for.
  wanted: boolean
  // The library's object that carries this channel's handler, and the call that removes it.
  subscription: LibrarySubscription | null
  stop: (() => void) | null
  // Subscribe requests of the library that are not answered yet.
  inflight: number
  // The calls of this channel, one after the other.
  tail: Promise<void>
}

export function createChannelSubscriber(
  client: LibraryClient,
  events: ChannelEvents
): ChannelSubscriber {
  const slots = new Map<string, Slot>()
  let connected = false
  let closed = false

  // Brings the library's state of one channel to what is wanted now.
  async function settle(channel: string, slot: Slot) {
    if (closed) return
    if (!slot.wanted) {
      const held = slot.subscription
      slot.stop?.()
      slot.stop = null
      slot.subscription = null
      if (held) await held.delete()
      return
    }
    if (!connected) return
    const subscription = client.subscription(channel)
    if (slot.subscription !== subscription) {
      slot.stop?.()
      slot.subscription = subscription
      slot.stop = subscription.onMessage<Signal>((signal) => events.signal(channel, signal))
    }
    if (!subscription.isCreated) {
      // The library sends the request, and `requestAnswered` carries its answer.
      await subscription.create()
    } else if (slot.inflight === 0) {
      // Subscribed already, and no request is on its way to answer for it.
      events.subscribed(channel, true)
    }
  }

  function ask(channel: string, wanted: boolean) {
    let slot = slots.get(channel)
    if (!slot) {
      slot = { wanted, subscription: null, stop: null, inflight: 0, tail: Promise.resolve() }
      slots.set(channel, slot)
    }
    slot.wanted = wanted
    const queued = slot
    // The library's calls do not reject; a failure of ours must not stop the calls after it.
    slot.tail = slot.tail.then(() => settle(channel, queued)).catch(() => undefined)
  }

  return {
    subscribe: (channel) => ask(channel, true),
    unsubscribe: (channel) => ask(channel, false),
    setConnected: (value) => {
      connected = value
    },
    requestSent: (channel) => {
      const slot = slots.get(channel)
      if (slot) slot.inflight += 1
    },
    requestAnswered: (channel, accepted) => {
      const slot = slots.get(channel)
      if (slot) slot.inflight = Math.max(0, slot.inflight - 1)
      events.subscribed(channel, accepted)
    },
    close: () => {
      closed = true
    },
  }
}
