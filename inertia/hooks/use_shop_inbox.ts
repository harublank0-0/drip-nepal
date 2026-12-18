import { useEffect, useRef } from 'react'
import { router, usePage } from '@inertiajs/react'
import { reloadProps } from '@shared/ui/inbox'
import { createReloadQueue, type ReloadQueue } from '@shared/ui/reload_queue'
import { useLiveChannel } from '~/hooks/use_live_channel'

/*
 * The seller layout's one live connection (docs/08 §2.5 "Messages in the seller area"; docs/09
 * §13.12 rules 1, 7 and 8; docs/07 §3.4; chat part C2): it follows the shop's inbox channel on every
 * seller page while the shared prop `chat.shop_channel` names one, and on a signal or a reconnect
 * reads again, with one Inertia partial reload carrying `X-Poll: 1`: of the shared `chat` prop on
 * every seller page, which moves the sidebar's count and the title's "(n) ", and, on the Messages
 * page, of that page's own props too (`reloadProps`: the list, the open conversation's messages
 * and its row). The channel's name is the server's: the browser never builds it, since no seller
 * prop holds the shop's ID. The Messages page follows no channel of its own; it only draws the
 * props this reload brings.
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
    const made = createReloadQueue({
      reload: (done) => {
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
          onFinish: () => done(),
        })
        return () => cancel()
      },
    })
    queue.current = made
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

  return live
}
