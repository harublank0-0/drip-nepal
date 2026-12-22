import { useEffect, useRef, useSyncExternalStore } from 'react'
import { router, usePage } from '@inertiajs/react'
import { CATCH_UP_EVERY_MS, readsByTimer } from '@shared/ui/chat_thread'
import { reloadProps } from '@shared/ui/inbox'
import { createReloadQueue, type ReloadQueue } from '@shared/ui/reload_queue'
import { useLiveChannel } from '~/hooks/use_live_channel'

const subscribeVisibility = (notify: () => void) => {
  document.addEventListener('visibilitychange', notify)
  return () => document.removeEventListener('visibilitychange', notify)
}
const isVisible = () => document.visibilityState === 'visible'
const serverVisible = () => true

/*
 * The way to the layout's reloads for a component of the Messages page (`readInbox`), there while the
 * layout is mounted. Written in an effect only.
 */
const reloads: { read: ((told: (read: boolean) => void) => void) | null } = { read: null }

/*
 * Asks the layout for its reload after an answer that changed what the page's props say (a block, the
 * shop's emails on again; docs/09 §13.12 rule 16; chat part C6), and says when it has ended: true once
 * a reload that started after this call has brought the page's props, false when it failed. It is one
 * reload with the signal's: they go through the same queue, one after another, so an answer that is
 * older than the call has always landed before.
 */
export function readInbox(): Promise<boolean> {
  return new Promise((resolve) => {
    if (reloads.read === null) resolve(false)
    else reloads.read(resolve)
  })
}

/*
 * The seller layout's one live connection (docs/08 §2.5 "Messages in the seller area"; docs/09
 * §13.12 rules 1, 7 and 8; docs/07 §3.4; chat part C2): it follows the shop's inbox channel on every
 * seller page while the shared prop `chat.shop_channel` names one, and on a signal or a reconnect
 * reads again, with one Inertia partial reload carrying `X-Poll: 1`: of the shared `chat` prop on
 * every seller page, which moves the sidebar's count and the title's "(n) ", and, on the Messages
 * page, of that page's own props and the shop's `current_shop` too (`reloadProps`: the list, the
 * open conversation's messages and its row, and the shop's status, which ends a refusal). The
 * channel's name is the server's: the browser never builds it, since no seller prop holds the
 * shop's ID. The Messages page follows no channel of its own; it only draws the props this reload
 * brings.
 *
 * The reload is what a page sends by itself, so it is a poll and never refreshes `seller_seen_at`
 * (docs/07 §3.4); it is `async`, Inertia's background visit, so it never cancels a visit the member
 * started and shows no progress bar; it keeps the page's state, scroll and focus (a reload does);
 * and a failed one is silent (no error modal for a request nobody asked for): the next signal, a
 * reconnect or the tab shown again reads again, and so does the first time the channel is live,
 * once, for what came between the render and the subscribe. `createReloadQueue` (T-UI-071) keeps
 * reads from overlapping, and holds them while a visit of the member's own runs, cancelling one
 * that is on its way, so an old answer never lands on the page the visit has just shown. It stops
 * with the layout.
 *
 * While the channel is not live (`failed` or `retrying`: a refused subscribe, a stream that is down
 * or cannot open) and the tab is visible, a signal is lost, so the queue is asked every 30 seconds
 * (`readsByTimer`, `CATCH_UP_EVERY_MS`), the same reload with the same `X-Poll: 1`.
 *
 * Chat part C6: the open thread and the line about the emails ask for the same reload after an answer
 * of their own (`readInbox`).
 */
export function useShopInbox(channel: string | null) {
  // The page whose props the reload asks for, as it is when the reload starts.
  const { component } = usePage()
  const current = useRef(component)
  useEffect(() => {
    current.current = component
  })

  // Made in an effect, so nothing reads a ref while the layout renders, and stopped with the layout.
  const queue = useRef<ReloadQueue | null>(null)
  useEffect(() => {
    // Who waits for a reload that has not started yet (`readInbox`).
    const waiting: ((read: boolean) => void)[] = []
    const made = createReloadQueue({
      reload: (done) => {
        const told = waiting.splice(0)
        let read = false
        let cancelled = false
        let cancel = () => {}
        router.reload({
          only: reloadProps(current.current),
          headers: { 'X-Poll': '1' },
          async: true,
          onCancelToken: (token) => {
            cancel = () => token.cancel()
          },
          onHttpException: () => false,
          onNetworkError: () => false,
          onSuccess: () => {
            read = true
          },
          onCancel: () => {
            cancelled = true
          },
          onFinish: () => {
            // One that a visit of the member's own cancelled is made again after it, for the same callers.
            if (cancelled) waiting.unshift(...told)
            else for (const tell of told) tell(read)
            done()
          },
        })
        return () => cancel()
      },
    })
    queue.current = made
    reloads.read = (told) => {
      waiting.push(told)
      made.ask()
    }
    // A visit the member started: nothing is read until it has ended.
    const offStart = router.on('start', (event) => {
      if (!event.detail.visit.async) made.hold()
    })
    const offFinish = router.on('finish', (event) => {
      if (!event.detail.visit.async) made.release()
    })
    return () => {
      offStart()
      offFinish()
      made.stop()
      queue.current = null
      reloads.read = null
      for (const tell of waiting.splice(0)) tell(false)
    }
  }, [])

  const live = useLiveChannel(channel, {
    onSignal: () => queue.current?.ask(),
    onReconnect: () => queue.current?.ask(),
  })

  // The first time the channel is live, read once more what the render may have missed: a message
  // between the page's render and the subscribe sends no signal anyone hears (docs/09 §13.12 rule 8).
  // Only then: the layout stays across visits, and a reconnect has its own read (`onReconnect`).
  const caughtUp = useRef<string | null>(null)
  useEffect(() => {
    if (live !== 'live' || channel === null || caughtUp.current === channel) return
    caughtUp.current = channel
    queue.current?.ask()
  }, [live, channel])

  const visible = useSyncExternalStore(subscribeVisibility, isVisible, serverVisible)
  const byTimer = readsByTimer({ state: live, visible, following: channel !== null })
  useEffect(() => {
    if (!byTimer) return
    const timer = window.setInterval(() => queue.current?.ask(), CATCH_UP_EVERY_MS)
    return () => window.clearInterval(timer)
  }, [byTimer])

  return live
}
