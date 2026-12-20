import { router } from '@inertiajs/react'
import { staysOnPage } from '@shared/ui/chat_reads'

/*
 * The read of the shared `chat` prop after a chat window (docs/08 §2.2, §2.7; docs/09 §13.12 rule 12;
 * chat part C3; `T-UI-072`): one Inertia partial reload of the page's own address that asks for
 * `chat` alone, in the background, with `X-Poll: 1` because the page sent it by itself (rule 7,
 * docs/07 §3.4). It keeps what the page holds: a reload keeps its state and its scroll, and none
 * of the page's own props is sent again (Inertia adds `errors` and `flash` to every partial
 * reload, and nothing here uses them), so a half-filled delivery form stays as it is.
 *
 * Nothing it brings may take the page's place. An error answer (the 404 page of a product that is
 * no longer listed or an order that is gone, a failure of the server, no network) is dropped before
 * Inertia sets it (`onHttpException`, `onNetworkError`, as the seller's inbox reads). A redirect is
 * not an error: the browser follows it and Inertia would set the page it ends on, also for a
 * background read, so a signed-in customer whose session has ended would find the sign-in page in
 * place of a half-filled form. Inertia 3.11 has no option that refuses such an answer, but it calls
 * `onBeforeUpdate` with the page it is about to set, before it sets it, and a request that is
 * cancelled there is not committed: an answer of another path cancels the background requests
 * (`cancelAll`, which leaves the visits the customer started alone), and the page stays as it was.
 */
export function readChat() {
  const from = window.location.pathname
  router.reload({
    only: ['chat'],
    headers: { 'X-Poll': '1' },
    onHttpException: () => false,
    onNetworkError: () => false,
    onBeforeUpdate: (answer) => {
      if (!staysOnPage(from, answer.url)) router.cancelAll({ sync: false, prefetch: false })
    },
  })
}
