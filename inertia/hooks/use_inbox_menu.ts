import { useEffect, useRef, useState } from 'react'
import { router } from '@inertiajs/react'
import type { ShopMenuItem } from '@shared/ui/chat_block'
import {
  INBOX_COMPONENT,
  shopCallShows,
  type InboxFilter,
  type ReadMarks,
  type ShopBlocks,
} from '@shared/ui/inbox'
import { client, urlFor } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { announce } from '~/lib/announce'
import { t } from '~/lib/chat_text'

/*
 * What the ⋮ menu of the seller's thread calls, and the note's "Unblock" (docs/08 §3.1 "The ⋮ menu,
 * blocks and emails in chat"; docs/09 §13.12 rules 13 and 16; docs/06 §13.8 "Blocking", "Mark as
 * unread"; chat part C6). The three calls share one mutation of their own, so a send on its way and a
 * block do not wait for each other, and the menu, the note and the dialog of "Block" share its pending
 * state and its wait. Nothing changes before an answer.
 *
 * - "Mark as unread": from the press on the thread sends no read mark, and the call waits for one that
 *   is on its way, since a mark that landed after it would take the unread away for every member
 *   (`createReadMarks`). On the 204 the page goes to the list with its filter kept, as the Back link
 *   does, and says so once the list has come. A call that fails lets the marks go on; a visit that
 *   fails does not, so the chat stays unread until it is opened again.
 * - An answer for a thread that is gone changes nothing: the page keys the thread by its conversation.
 *   Nor does the visit to the list cancel one that the member has started meanwhile: it comes after
 *   it, if the thread is still open then.
 * - What a refusal shows is `shopCallShows`; a 401 visits the sign-in page (`useApiMutation`).
 */
const WRITE_TIMEOUT_MS = 30_000

// `skipped`: another call runs, a 429 still holds them, or the thread is gone.
type CallEnd = 'done' | 'failed' | 'skipped'

export function useInboxMenu(input: {
  shopSlug: string
  conversationId: string
  filter: InboxFilter
  marks: Pick<ReadMarks, 'hold' | 'release'>
  // What an answer said of the shop's own block.
  onBlock: (change: (held: ShopBlocks) => ShopBlocks) => void
  onPaused: () => void
  // The chat is unread now: the list shows it before the visit to it has ended.
  onMarkedUnread: () => void
}) {
  const { shopSlug, conversationId, filter, marks, onBlock, onPaused, onMarkedUnread } = input
  const mutation = useApiMutation()
  const [running, setRunning] = useState<ShopMenuItem | null>(null)
  const [failed, setFailed] = useState(false)
  const inFlight = useRef(false)

  // Whether the thread is still on the page, whether a visit of the member's own runs, and what
  // waits for its end.
  const mounted = useRef(false)
  const leaving = useRef(false)
  const afterVisit = useRef<(() => void) | null>(null)
  useEffect(() => {
    mounted.current = true
    const offStart = router.on('start', (event) => {
      if (!event.detail.visit.async) leaving.current = true
    })
    const offFinish = router.on('finish', (event) => {
      // An interrupted one has made way for the member's next visit, whose end counts.
      if (event.detail.visit.async || event.detail.visit.interrupted) return
      leaving.current = false
      const next = afterVisit.current
      afterVisit.current = null
      if (mounted.current) next?.()
    })
    return () => {
      mounted.current = false
      offStart()
      offFinish()
    }
  }, [])

  // The filter and the row as they are when the answer comes: both can change while the call runs.
  const latest = useRef({ filter, onMarkedUnread })
  useEffect(() => {
    latest.current = { filter, onMarkedUnread }
  })

  async function call(item: ShopMenuItem, send: () => Promise<unknown>): Promise<CallEnd> {
    if (inFlight.current || mutation.retryIn > 0) return 'skipped'
    inFlight.current = true
    setFailed(false)
    setRunning(item)
    const outcome = await mutation.run(send)
    inFlight.current = false
    setRunning(null)
    if (outcome === null || !mounted.current) return 'skipped'
    if (outcome.ok) return 'done'
    const shows = shopCallShows('offline' in outcome ? 'offline' : outcome.problem)
    if (shows === 'paused') onPaused()
    // `wait` is the button's own time (`retryIn`), and the sign-in page is on its way.
    if (shows === 'failed') setFailed(true)
    return 'failed'
  }

  const request = { params: { shopSlug, conversationId }, timeout: WRITE_TIMEOUT_MS }

  // Both say whether it was done, so the thread can close its dialog or say it.
  async function block(): Promise<boolean> {
    const end = await call('block', () => client.request('blockShopConversation', request))
    if (end === 'done') onBlock((held) => ({ ...held, own: true }))
    return end === 'done'
  }

  async function unblock(): Promise<boolean> {
    const end = await call('unblock', () => client.request('unblockShopConversation', request))
    if (end === 'done') onBlock((held) => ({ ...held, own: false }))
    return end === 'done'
  }

  async function markUnread() {
    const end = await call('mark_unread', async () => {
      await marks.hold()
      return client.request('markShopConversationUnread', request)
    })
    if (end === 'failed') marks.release()
    if (end !== 'done') return
    latest.current.onMarkedUnread()
    if (leaving.current) afterVisit.current = toList
    else toList()
  }

  function toList() {
    router.get(
      urlFor('seller.messages', { shopSlug }),
      latest.current.filter === 'unread' ? { filter: 'unread' } : {},
      {
        preserveState: true,
        preserveScroll: true,
        onSuccess: (page) => {
          if (page.component === INBOX_COMPONENT) announce(t('chat.inbox.marked_unread'))
        },
      }
    )
  }

  return {
    // The call that runs, and whether the items and the buttons wait for it or for a 429.
    running,
    waiting: mutation.pending || mutation.retryIn > 0,
    retryIn: mutation.retryIn,
    // "That didn't work. …", until the next press or until the dialog that shows it is closed.
    failed,
    clearFailure: () => setFailed(false),
    block,
    unblock,
    markUnread,
  }
}
