import { useEffect, useState } from 'react'
import { router } from '@inertiajs/react'
import { createListRefresh } from '@shared/ui/list_refresh'

/*
 * What the customer's Messages page does to stay current without following a channel (docs/09
 * §13.12 rule 1; docs/08 §2.4; chat part C2): it reads its own props and the shared `chat` prop
 * again when its tab is shown again, and when a chat window has closed (the page tells it with
 * `windowChanged`, from `ChatLauncher`'s `onOpenChange`). `createListRefresh` decides when
 * (`shared/ui/list_refresh.ts`, T-UI-071); this only does the read.
 *
 * Nothing is read unless the page is still the list's (`/messages`, with or without a cursor): a
 * window can close through a jump in history to another URL, or a followed link or a visit can end
 * elsewhere, and a reload then would read the other page's URL. The refresher is stopped when the
 * page unmounts, so a read queued behind a running one never starts for a page that is going away,
 * and started again when it mounts, which is what React's StrictMode (mount, unmount, mount)
 * needs.
 *
 * The read is an Inertia partial reload of the page's own URL, so a later page by cursor stays the
 * page shown, the page keeps its component, its state and its scroll, and a row keeps its place in
 * the document and the focus that returned to it. It is `async`, Inertia's background visit, so it
 * never cancels a visit the user started and is cancelled with the page it belongs to, and it shows
 * no progress bar. It carries `X-Poll: 1` because the page sent it by itself (docs/09 §13.12 rule
 * 7; docs/07 §3.4). The shared `chat` prop is in it, so the account tab's dot follows.
 */
const READ = ['conversations', 'next_cursor', 'chat']
const LIST_PATH = '/messages'

export function useListRefresh() {
  const [refresh] = useState(() =>
    createListRefresh({
      reload: (done) => {
        // Not the list's address any more (a jump in history, a visit that ended elsewhere): read nothing.
        if (window.location.pathname !== LIST_PATH) {
          done()
          return
        }
        router.reload({
          only: READ,
          headers: { 'X-Poll': '1' },
          async: true,
          onFinish: () => done(),
        })
      },
    })
  )

  useEffect(() => {
    refresh.start()
    const onChange = () => {
      if (document.visibilityState === 'visible') refresh.shown()
    }
    document.addEventListener('visibilitychange', onChange)
    return () => {
      document.removeEventListener('visibilitychange', onChange)
      refresh.stop()
    }
  }, [refresh])

  return refresh
}
