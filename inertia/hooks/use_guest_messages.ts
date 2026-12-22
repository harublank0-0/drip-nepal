import { useEffect, useReducer, useRef, useState } from 'react'
import { router, usePage } from '@inertiajs/react'
import type { CustomerConversation } from '@shared/ui/chat_thread'
import {
  FIRST_STEPS,
  codeOpened,
  lineStands,
  listAfterCode,
  newChatThere,
  stepsAfter,
} from '@shared/ui/guest_chat'
import { freshAfter } from '@shared/ui/list_refresh'
import { announce } from '~/lib/announce'
import { t } from '~/lib/chat_text'
import { t as commonText } from '~/lib/i18n'
import { useListRefresh, visitList } from '~/hooks/use_list_refresh'

/*
 * What the guest's Messages page holds and does (docs/08 §2.4 "Messages for guests"; docs/09 §13.12
 * rules 1 and 14; chat part C3; T-SHOP-016); `storefront/messages` draws it. The page follows no
 * live channel: it reads its props again when its tab is shown again and when a chat window
 * closes, as the account's page does, and after a right code and after its chats are closed, all
 * through the one refresher (`useListRefresh`), which never reads twice at once and settles a
 * read that the page waits for with the first one that started after the call.
 *
 * After a right code the steps close and forget the email, the heading has the focus, and the page
 * says whether the chats are open or there are none under the email; after a close it says that
 * they are closed. Both are shown above the list and announced politely, and the line goes when a
 * later read brings another list (another tab closed the chats, or opened some). A page left on
 * a borrowed device must show nothing of the chats: at the 204 it forgets them by itself (no rows,
 * no close button, no steps, no email) until a read that started after the close has succeeded
 * (`freshAfter`), so a read that failed, an older one answering last, or the 404 page while chat
 * is off cannot leave them on the screen.
 *
 * A try of a code that got no answer may have been the right one, so before `ContinueChat` says
 * that a code did not work it asks the page to read its props (`opened`), and a chat that was not
 * in the list when the steps opened counts as the code's. After a right code the page reads the
 * list, again, and visits `/messages`, until one brings it; on a later page of the list it makes
 * one visit to the first page, where the chat that the code opened, the newest, is
 * (`listAfterCode`). That loop belongs to the page as it was: it stops, and says nothing, once
 * the page is left, the chats are closed or the guest starts a visit of their own (`generation`),
 * and only a visit ends the forgetting by itself, a read does it through the refresher's listener,
 * with its mark. A close also cancels what had started before it, so no older answer comes after.
 * When every ask fails and the page is still the list's, it says so and offers to try again, since
 * the code is used up and the guest cannot tell that it worked.
 */

// What the page says above its list: after a right code, after a close, when the steps or the
// confirmation did not load, or when a right code could be followed by no read.
type Said = 'opened' | 'none' | 'closed' | 'steps_failed' | 'close_failed' | 'list_failed'

export const SAID_TEXT: Record<Said, () => string> = {
  opened: () => t('chat.code.opened'),
  none: () => t('chat.code.none'),
  closed: () => t('chat.close.done'),
  steps_failed: () => commonText('common.chat.open_failed'),
  close_failed: () => t('chat.close.failed'),
  list_failed: () => commonText('common.location.load_failed'),
}

const idsOf = (list: readonly CustomerConversation[]) => list.map((row) => row.id)

export function useGuestMessages(input: {
  conversations: CustomerConversation[]
  canClose: boolean
  // The page's chunks of the steps and of the confirmation, loaded by a press.
  loadSteps: () => Promise<unknown>
  loadClose: () => Promise<unknown>
}) {
  const { conversations, canClose, loadSteps, loadClose } = input
  const onLaterPage = usePage().url.includes('cursor=')
  const refresh = useListRefresh()
  // The steps are the window's: `question` is "closed" here, where Back from the email step leads.
  const [steps, go] = useReducer(stepsAfter, FIRST_STEPS)
  const [loading, setLoading] = useState(false)
  const [closeLoading, setCloseLoading] = useState(false)
  const [said, setSaid] = useState<Said | null>(null)
  const [closeWanted, setCloseWanted] = useState(false)
  const [closeOpen, setCloseOpen] = useState(false)
  // The number of reads that had started when the chats were closed here; null while the page shows its props.
  const [forgotten, setForgotten] = useState<number | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const openButton = useRef<HTMLButtonElement>(null)
  const focusButton = useRef(false)
  // The chats the page listed when the steps opened: what a code that "opened" something is compared with.
  const before = useRef<readonly string[]>([])
  // What the line above the list says about the list: its chats (null: any list ends it), and the
  // number of reads that had started when it was said.
  const saidAt = useRef<{ ids: readonly string[] | null; mark: number } | null>(null)
  // The loop after a right code that is running, by number: a close, a new code and the unmounting
  // raise it, and the loop stops and says nothing when it is no longer its own.
  const generation = useRef(0)

  // After a close the page shows nothing of the chats it had: they come back only when a read that
  // started after the close has brought them, and the line goes when a read brings another list.
  useEffect(
    () =>
      refresh.onRead((read) => {
        if (read.result === null) return
        setForgotten((mark) => (mark !== null && freshAfter(mark, read) ? null : mark))
        const line = saidAt.current
        // A line about a list stands against the same chats; a line that no list belongs to goes with any list.
        if (line !== null && read.number > line.mark) {
          if (line.ids === null || !lineStands(line.ids, idsOf(read.result))) {
            saidAt.current = null
            setSaid(null)
          }
        }
      }),
    [refresh]
  )

  // A page that is left asks nothing more of a right code.
  useEffect(
    () => () => {
      generation.current += 1
    },
    []
  )

  // A visit the guest starts while the loop runs (a header link, say) is theirs: the loop stops and
  // says nothing, and does not cancel it with a visit of its own. The loop's own visit starts inside
  // the call that `settle` hands it (`ownVisit`), and a background read is not a visit of the guest's.
  const ownVisit = useRef(false)
  useEffect(
    () =>
      router.on('start', (event) => {
        if (!event.detail.visit.async && !ownVisit.current) generation.current += 1
      }),
    []
  )

  // The steps closed by Back: the button that opened them is back, and has the focus.
  useEffect(() => {
    if (steps.step === 'question' && focusButton.current) {
      focusButton.current = false
      openButton.current?.focus()
    }
  }, [steps.step])

  const forgot = forgotten !== null
  const listed = forgot ? [] : conversations
  const closable = canClose && !forgot

  // `ids` are the chats the line talks about; null is a line that no list belongs to, which a later read ends.
  function say(kind: Said, ids: readonly string[] | null) {
    saidAt.current = { ids, mark: refresh.reads() }
    setSaid(kind)
  }

  // A line that a read has nothing to say about: the next press takes it away.
  function sayAlone(kind: Said) {
    saidAt.current = null
    setSaid(kind)
  }

  function unsay() {
    saidAt.current = null
    setSaid(null)
  }

  // The press loads the steps first, so a page that fails to load them says so and stays as it was.
  function openSteps() {
    if (loading) return
    setLoading(true)
    unsay()
    before.current = idsOf(listed)
    void loadSteps().then(
      () => {
        setLoading(false)
        go({ type: 'to_email' })
      },
      () => {
        setLoading(false)
        sayAlone('steps_failed')
        announce(SAID_TEXT.steps_failed(), 'assertive')
      }
    )
  }

  // From the code step Back is the email step. From the email step it closes the steps, which then
  // forget the address: the page stays open, and the next person at a borrowed device must not find it.
  function back() {
    if (steps.step !== 'email') {
      go({ type: 'back' })
      return
    }
    focusButton.current = true
    go({ type: 'reset' })
  }

  // The right code: the steps close and forget the email, the heading has the focus, and the page reads what the code opened.
  function verified() {
    heading.current?.focus()
    go({ type: 'reset' })
    unsay()
    void settle()
  }

  async function settle() {
    generation.current += 1
    const mine = generation.current
    const answer = await listAfterCode({
      laterPage: onLaterPage,
      read: () => refresh.read(),
      visit: () => {
        ownVisit.current = true
        try {
          return visitList()
        } finally {
          ownVisit.current = false
        }
      },
      // The page was left (the unmounting, a visit of the guest's, or an address that is not the
      // list's) or the chats were closed.
      stopped: () => generation.current !== mine || window.location.pathname !== '/messages',
    })
    if (answer.kind === 'stopped') return
    if (answer.kind === 'failed') {
      // The code was right and nothing could be read: say so, with a way to try again.
      say('list_failed', null)
      announce(SAID_TEXT.list_failed())
      return
    }
    // A visit that started after the code is the page's own answer; a read ended the forgetting itself, with its mark.
    if (answer.by === 'visit') setForgotten(null)
    const kind = codeOpened(answer.list.length)
    say(kind, idsOf(answer.list))
    announce(SAID_TEXT[kind]())
  }

  // After a try of a code that got no answer: a chat there that was not there before the code is its work.
  async function opened() {
    const now = await refresh.read()
    return now !== null && newChatThere({ before: before.current, now: idsOf(now) })
  }

  // The confirmation is loaded before it is rendered: a chunk that is gone leaves the page as it was.
  function askClose() {
    if (closeLoading) return
    setCloseLoading(true)
    unsay()
    void loadClose().then(
      () => {
        setCloseLoading(false)
        setCloseWanted(true)
        setCloseOpen(true)
      },
      () => {
        setCloseLoading(false)
        sayAlone('close_failed')
        announce(SAID_TEXT.close_failed(), 'assertive')
      }
    )
  }

  // The 204: the loop of a right code stops, the steps and what they kept go, the page forgets its
  // chats, and reads to show the list as it is now. The page that was on the screen holds the chats in
  // the browser's history entry, whose key stays good until it is changed, so it is changed now.
  function closed() {
    generation.current += 1
    // Nothing that started before the close, a read or the loop's visit, may answer after it.
    router.cancelAll({ prefetch: false })
    router.clearHistory()
    go({ type: 'reset' })
    setForgotten(refresh.reads())
    say('closed', [])
    void refresh.read()
  }

  return {
    onLaterPage,
    refresh,
    steps,
    go,
    loading,
    closeLoading,
    said,
    closeWanted,
    closeOpen,
    setCloseOpen,
    heading,
    openButton,
    forgot,
    listed,
    closable,
    openSteps,
    back,
    verified,
    opened,
    askClose,
    closed,
  }
}
