import { useEffect, useRef, useState } from 'react'
import type { LiveState, Signal } from '@shared/ui/live_connection'

/*
 * Follows one live-update channel while the component is mounted (docs/09 §13.12 rule 1; docs/08
 * §4.3; ADR-0021; chat part C2). Only the chat window and the seller layout use it.
 *
 * It loads `~/lib/live_client`, and with it `@adonisjs/transmit-client`, with a dynamic import
 * on its first use, so a page that never follows a channel carries neither, and the server
 * render, which runs no effect, never touches them. The tab has one connection however many
 * components follow channels, and it closes with the last one (`shared/ui/live_connection.ts`).
 *
 * `onSignal` gets each signal of the channel: IDs and fixed words only, so the page reads what
 * changed through the API. `onReconnect` asks the page to read again what it shows, because a
 * signal sent while the stream was down is lost: it runs after the stream reconnected or was
 * replaced and the channel is followed again, and not after the first open. The hook never reads
 * anything itself. What a page reads by itself is a poll and must say so, so that it never
 * refreshes `seller_seen_at`: a JSON API read is never user-initiated, and a partial reload of
 * Inertia props carries `X-Poll: 1` (docs/09 §13.12 rule 7; docs/07 §3.4).
 *
 * The state is `connecting` until the channel has been answered, `live` while it is followed,
 * `retrying` while the stream is down or waiting to be replaced, and `failed` after a refused
 * subscribe, when the hook also calls `onReconnect` each time the tab is shown again. With no
 * channel (`null`) nothing is followed and the state is `connecting`.
 *
 * The handlers may change on every render: the latest ones are called, and the channel follows
 * only `channel`.
 */
type Handlers = { onSignal: (signal: Signal) => void; onReconnect: () => void }

export function useLiveChannel(channel: string | null, handlers: Handlers): LiveState {
  // The state is kept with its channel, so a state of the channel before is never shown for this one.
  const [report, setReport] = useState<{ channel: string; state: LiveState } | null>(null)
  const latest = useRef(handlers)
  useEffect(() => {
    latest.current = handlers
  })

  useEffect(() => {
    if (channel === null) return
    let stopped = false
    let release: (() => void) | undefined
    void import('~/lib/live_client')
      .then(({ followChannel }) => {
        if (stopped) return
        release = followChannel(channel, {
          onSignal: (signal) => latest.current.onSignal(signal),
          onReconnect: () => latest.current.onReconnect(),
          onState: (state) => setReport({ channel, state }),
        })
      })
      // The chunk did not load, as when the network is gone: the page reads when it is shown again.
      .catch(() => {
        if (!stopped) setReport({ channel, state: 'failed' })
      })
    return () => {
      stopped = true
      release?.()
    }
  }, [channel])

  const state = report?.channel === channel ? report.state : 'connecting'

  // A refused subscribe is not retried until the stream next opens, so the page reads when its tab is shown again.
  useEffect(() => {
    if (state !== 'failed') return
    const onShown = () => {
      if (document.visibilityState === 'visible') latest.current.onReconnect()
    }
    document.addEventListener('visibilitychange', onShown)
    return () => document.removeEventListener('visibilitychange', onShown)
  }, [state])

  return state
}
