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
 * for it. An answer that is an error (the 404 page while chat is off, a failure of the server, no
 * network) is dropped before Inertia sets it as the page (`onHttpException`, `onNetworkError`, as
 * the seller's inbox reads), so a page that was open stays as it was; the read then brought nothing.
 * What a read brought, the conversations of its answer, goes to the refresher (`done`), which
 * hands it to a page that waits for it (`ListRefresh.read`).
 */
const READ = ['conversations', 'next_cursor', 'can_close', 'chat']
const LIST_PATH = '/messages'

// The conversations of an answer, or null when the answer is another page (a sign-in, say) and holds none.
const conversationsOf = (page: { props: Record<string, unknown> }) =>
  Array.isArray(page.props.conversations)
    ? (page.props.conversations as CustomerConversation[])
    : null

export function useListRefresh() {
  const [refresh] = useState(() =>
    createListRefresh<CustomerConversation[]>({
      reload: (done) => {
        // Not the list's address any more (a jump in history, a visit that ended elsewhere): read nothing.
        if (window.location.pathname !== LIST_PATH) {
          done(null)
          return
        }
        let found: CustomerConversation[] | null = null
        router.reload({
          only: READ,
          headers: { 'X-Poll': '1' },
          async: true,
          onHttpException: () => false,
          onNetworkError: () => false,
          onSuccess: (page) => {
            found = conversationsOf(page)
          },
          onFinish: () => done(found),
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
 * A visit to the first page of the list, which keeps the page's state (the steps, the line above
 * the list) and its scroll, and answers the conversations it holds, or null when it failed. The
 * guest's page makes it where a plain read cannot say what a right code opened: after two reads
 * that failed, and on a later page of the list, where the chat that the code opened, the newest, is
 * not. An error answer is dropped before it can take the page's place, as for the read above, and
 * a page that is no longer the list's (the guest went back or followed a link) is not visited: the
 * answer is null, as for the read.
 */
export function visitList(): Promise<CustomerConversation[] | null> {
  return new Promise((resolve) => {
    if (window.location.pathname !== LIST_PATH) {
      resolve(null)
      return
    }
    let found: CustomerConversation[] | null = null
    router.visit(LIST_PATH, {
      preserveState: true,
      preserveScroll: true,
      onHttpException: () => false,
      onNetworkError: () => false,
      onSuccess: (page) => {
        found = conversationsOf(page)
      },
      onFinish: () => resolve(found),
    })
  })
}
