import { Transmit } from '@adonisjs/transmit-client'
import {
  createLiveConnection,
  type ChannelHandlers,
  type LiveStream,
  type StreamEvents,
} from '@shared/ui/live_connection'
import { createChannelSubscriber, type ChannelSubscriber } from '@shared/ui/live_subscriptions'

/*
 * The browser's live-update client (docs/09 §13.12; docs/08 §4.3; ADR-0021; chat part C2;
 * `T-UI-073`): the one place that touches `@adonisjs/transmit-client`. Everything it decides is
 * in `shared/ui/live_connection.ts`, which is tested; this file only turns the library's
 * stream, answers and hooks into the words that file knows (`StreamEvents`) and its asks into
 * library calls (`LiveStream`).
 *
 * Only `useLiveChannel` imports it, and with a dynamic import on its first use, so a page
 * carries neither this file nor the library until a chat window or the seller layout follows a
 * channel (rule 1). It must never be imported by the server render.
 *
 * What was read in the library [Verified-repo `@adonisjs/transmit-client` 1.1.0 `src/transmit.ts`]:
 * - The `uid` is drawn once by `uidGenerator` when the client is made, and goes in the query of
 *   `/__transmit/events` and in the body of every subscribe. The connection draws it, so each
 *   stream has its own (rule 3).
 * - The `EventSource` is made by `eventSourceFactory` when the client is made. The native source
 *   does not retry after an answer other than 200: it is `CLOSED` at its `error`, and the library
 *   does not notice (it counts the error as a reconnect attempt and waits for one that never
 *   comes). The library itself closes the source at the fifth failed reconnect and calls
 *   `onReconnectFailed` (`maxReconnectAttempts`, 5 by default). Both end as `closed` here, which
 *   renews the stream (rule 4).
 * - On `open` the library subscribes again, by itself, every channel it created, and says nothing
 *   about a refusal but the response: `onSubscribeFailed(response)` names no channel, and a
 *   network failure of the call is swallowed. So the library's own HTTP client is replaced
 *   (`httpClientFactory`) by one that names the channel of every subscribe it sends and reports
 *   its answer, a refusal or a failure to send alike, whoever asked for it (rule 5).
 * - A subscription asked for before the stream is open polls every 100 ms until it opens, for
 *   ever when it never does, so a channel is asked for only once `open` has fired.
 * - A `Subscription` is one object for a channel, and `create()` and `delete()` do nothing in the
 *   wrong state, so the calls of one channel are queued one after the other and judged by what is
 *   wanted when their turn comes (`shared/ui/live_subscriptions.ts`, tested against a model of
 *   the library).
 */

// The options of the library's client, and the factory of its HTTP client, which it does not export.
type TransmitOptions = ConstructorParameters<typeof Transmit>[0]
type HttpClientFactory = NonNullable<TransmitOptions['httpClientFactory']>

const SUBSCRIBE_PATH = '/__transmit/subscribe'

// Shield's `XSRF-TOKEN` cookie, which the two POST routes check as `X-XSRF-TOKEN` (docs/06 §2.5, "Pipeline").
function xsrfToken() {
  const match = /(?:^|;\s*)XSRF-TOKEN=([^;]*)/.exec(document.cookie)
  return match ? decodeURIComponent(match[1]) : ''
}

/*
 * The library's HTTP client, as it uses it: `createRequest` and `send`, nothing else. It sends the
 * CSRF header with every subscribe and unsubscribe (rule 6), and tells the channel's subscriber
 * when a subscribe is sent and how it was answered. A 400 to an unsubscribe after the stream
 * reached its age is expected and the library ignores it, as it does every refused unsubscribe.
 */
type SubscribeWatcher = {
  sent: (channel: string) => void
  answered: (channel: string, accepted: boolean) => void
}

function httpClient(baseUrl: string, uid: string, watcher: SubscribeWatcher) {
  const subscribes = new WeakMap<Request, string>()
  return {
    createRequest(path: string, body: Record<string, unknown>) {
      const request = new Request(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-XSRF-TOKEN': xsrfToken() },
        body: JSON.stringify({ uid, ...body }),
        credentials: 'include',
      })
      if (path === SUBSCRIBE_PATH && typeof body.channel === 'string') {
        subscribes.set(request, body.channel)
      }
      return request
    },
    async send(request: Request) {
      const channel = subscribes.get(request)
      if (channel !== undefined) watcher.sent(channel)
      try {
        const response = await fetch(request)
        if (channel !== undefined) watcher.answered(channel, response.ok)
        return response
      } catch (error) {
        if (channel !== undefined) watcher.answered(channel, false)
        throw error
      }
    },
  }
}

// One stream, as the connection asks for it: a library client with the `uid` the connection drew.
function openStream(uid: string, events: StreamEvents): LiveStream {
  // Set while the library's constructor runs, and right after it.
  const held: { source?: EventSource; subscriber?: ChannelSubscriber } = {}
  const transmit = new Transmit({
    baseUrl: window.location.origin,
    uidGenerator: () => uid,
    eventSourceFactory: (url, options) => {
      held.source = new EventSource(url, options)
      return held.source
    },
    httpClientFactory: ((baseUrl: string, clientUid: string) =>
      httpClient(baseUrl, clientUid, {
        sent: (channel) => held.subscriber?.requestSent(channel),
        answered: (channel, accepted) => held.subscriber?.requestAnswered(channel, accepted),
      })) as unknown as HttpClientFactory,
    onReconnectFailed: () => {
      held.subscriber?.setConnected(false)
      events.closed()
    },
  })
  const subscriber = createChannelSubscriber(transmit, events)
  held.subscriber = subscriber

  /*
   * Added after the library's own listeners, so that on `open` it has already marked itself
   * connected (a subscribe asked for before that would wait 100 ms), and on a last failed
   * reconnect it has already closed the source.
   */
  held.source?.addEventListener('open', () => {
    subscriber.setConnected(true)
    events.opened()
  })
  held.source?.addEventListener('error', () => {
    subscriber.setConnected(false)
    // A refused `events` leaves the source closed for good; any other error is a reconnect in progress.
    if (held.source?.readyState === EventSource.CLOSED) events.closed()
    else events.dropped()
  })

  return {
    subscribe: (channel) => subscriber.subscribe(channel),
    unsubscribe: (channel) => subscriber.unsubscribe(channel),
    close() {
      subscriber.close()
      transmit.close()
    },
  }
}

const connection = createLiveConnection({
  uid: () => crypto.randomUUID(),
  open: openStream,
  schedule: (run, delayMs) => {
    const timer = window.setTimeout(run, delayMs)
    return () => window.clearTimeout(timer)
  },
})

/*
 * Follows `channel` on the tab's one connection, which is made now if this is the first channel.
 * `handlers.onSignal` gets each signal (IDs and fixed words only), `onReconnect` asks the page to
 * read again what it shows, and `onState` says whether the channel is live. The returned function
 * stops following; the connection closes with the last channel.
 */
export function followChannel(channel: string, handlers: ChannelHandlers) {
  return connection.follow(channel, handlers)
}
