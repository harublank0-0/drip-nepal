import { useEffect, useState } from 'react'
import { router } from '@inertiajs/react'
import type { CustomerConversation } from '@shared/ui/chat_thread'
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
 * 7; docs/07 §3.4). The shared `chat` prop is in it, so the account tab's dot, or the header's
 * link and its dot, follow; so is the guest page's `can_close` (chat part C3), which the account's
 * page does not have, and a partial reload that names a prop a page does not send reads nothing
 * for it.
 */
const READ = ['conversations', 'next_cursor', 'can_close', 'chat']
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

/*
 * One read of the list for a page that waits for the answer (chat part C3): the guest's Messages
 * page reads its props after a right code, before it says that a code did not work, and once its
 * chats are closed, and needs what they then hold. It is the read above, once, without `X-Poll`
 * since the guest's own press asked for it, and it answers the conversations the page now holds,
 * or null when the read failed or the page is not the list's address.
 */
export function readList(): Promise<CustomerConversation[] | null> {
  return new Promise((resolve) => {
    if (window.location.pathname !== LIST_PATH) {
      resolve(null)
      return
    }
    let found: CustomerConversation[] | null = null
    router.reload({
      only: READ,
      async: true,
      onSuccess: (page) => {
        found = page.props.conversations as CustomerConversation[]
      },
      onFinish: () => resolve(found),
    })
  })
}
