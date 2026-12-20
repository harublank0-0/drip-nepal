import { lazy, Suspense, useEffect, useReducer, useRef, useState } from 'react'
import { Head, router, usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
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
import type { InertiaProps } from '~/types'
import { announce } from '~/lib/announce'
import { t } from '~/lib/chat_text'
import { TOUCH_BUTTON } from '~/lib/forms'
import { t as commonText } from '~/lib/i18n'
import { useListRefresh, visitList } from '~/hooks/use_list_refresh'
import { Button } from '~/components/ui/button'
import { EmptyState } from '~/components/common/empty_state'
import { PageSeo } from '~/components/seo/page_seo'
import { ConversationList } from '~/components/chat/conversation_list'
import { ListPages } from '~/components/chat/list_pages'

/*
 * `/messages` for a visitor without an account (docs/08 §2.2, §2.4 "Messages for guests"; 02 J-22
 * step 8; docs/09 §13.12 rules 1 and 14; chat part C3; T-SHOP-016), `storefront/messages`:
 * rendered on the server in the storefront layout, `noindex` and never stored, with encrypted
 * history. Its props are what the account's page has, one cursor page of `listMyConversations` for
 * this browser (`conversations`, `next_cursor`, from app/controllers/storefront/messaging/
 * messages_controller.ts), and `can_close`, whether there is something to close here. It follows
 * no live channel: it reads its props again when its tab is shown again and when a chat window
 * closes, as the account's page does, and after a right code and after its chats are closed, all
 * through the one refresher (`useListRefresh`), which never reads twice at once and settles a
 * read that the page waits for with the first one that started after the call. The rows are the
 * account page's (`ConversationList`), which shows a row's date until the page has hydrated, since
 * "Today" depends on the clock.
 *
 * What is its own, in this order below the list: "Continue an earlier chat", whose press loads the
 * email and code steps (`ContinueChat`, with the form library) and then shows them in its place,
 * "Back" from the first step closing them, forgetting the email and giving the focus back to the
 * button; the line
 * "Chats in your account show once you sign in." with its link; and, while `can_close` is true,
 * "Close my chats on this device", whose press loads the confirmation (`CloseChatsDialog`) and
 * then opens it, so the page carries neither until then (T-UI-012) and a chunk that does not load
 * leaves the page as it was, with a line that says so.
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
 * with its mark. A close also cancels what had started before it, so no older answer comes after. When every ask
 * fails and the page is still the list's, it says so and offers to try again, since the code is
 * used up and the guest cannot tell that it worked.
 */
type Props = InertiaProps<{
  conversations: CustomerConversation[]
  next_cursor: string | null
  can_close: boolean
  seo: { canonical: string }
}>

const loadSteps = () => import('~/components/chat/continue_chat')
const ContinueChat = lazy(() => loadSteps().then((module) => ({ default: module.ContinueChat })))
const loadClose = () => import('~/components/chat/close_chats_dialog')
const CloseChatsDialog = lazy(loadClose)

// What the page says above its list: after a right code, after a close, when the steps or the
// confirmation did not load, or when a right code could be followed by no read.
type Said = 'opened' | 'none' | 'closed' | 'steps_failed' | 'close_failed' | 'list_failed'

const SAID_TEXT: Record<Said, () => string> = {
  opened: () => t('chat.code.opened'),
  none: () => t('chat.code.none'),
  closed: () => t('chat.close.done'),
  steps_failed: () => commonText('common.chat.open_failed'),
  close_failed: () => t('chat.close.failed'),
  list_failed: () => commonText('common.location.load_failed'),
}

// A button while its chunk loads: dimmed, and pulsing unless motion is reduced (the launcher's own).
const BUSY = 'aria-busy:cursor-progress aria-busy:opacity-60 motion-safe:aria-busy:animate-pulse'

const TEXT_LINK =
  'text-link inline-flex min-h-11 items-center underline underline-offset-4 focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2'

const idsOf = (list: readonly CustomerConversation[]) => list.map((row) => row.id)

export default function GuestMessages({
  conversations,
  next_cursor: next,
  can_close: canClose,
  seo,
}: Props) {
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
  const closeButton = useRef<HTMLButtonElement>(null)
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

  return (
    <>
      <Head title={t('chat.list.title')} />
      <PageSeo canonical={seo.canonical} noindex />
      <div className="mx-auto max-w-2xl space-y-6 py-4">
        <header className="space-y-2">
          <h1
            ref={heading}
            tabIndex={-1}
            className="font-display text-4xl leading-tight font-semibold break-words outline-none md:text-5xl"
          >
            {t('chat.list.heading')}
          </h1>
          {listed.length > 0 ? (
            <p className="text-muted-foreground">{t('chat.mine.intro')}</p>
          ) : null}
        </header>
        {said === null ? null : (
          <p className="flex flex-wrap items-center gap-x-3 text-sm font-medium">
            {SAID_TEXT[said]()}
            {said === 'list_failed' ? (
              <Link href="/messages" className={TEXT_LINK}>
                {commonText('common.location.retry')}
              </Link>
            ) : null}
          </p>
        )}
        {listed.length === 0 ? (
          <EmptyState
            display
            heading={t('chat.list.empty_heading')}
            body={t('chat.mine.empty_body')}
          >
            <Button asChild className={TOUCH_BUTTON}>
              <Link href="/">{t('chat.list.empty_action')}</Link>
            </Button>
          </EmptyState>
        ) : (
          <ConversationList
            conversations={listed}
            onOpenChange={(open) => refresh.windowChanged(open)}
          />
        )}
        <ListPages next={forgot ? null : next} onLaterPage={onLaterPage} />
        {steps.step === 'email' || steps.step === 'code' ? (
          <Suspense fallback={null}>
            <div className="rounded-lg border">
              <ContinueChat
                step={steps.step}
                codeKind={steps.codeKind}
                email={steps.kept.email}
                onEmail={(email) => go({ type: 'type', change: { email } })}
                place={{ where: 'messages' }}
                checkOpened={opened}
                onAsked={() => go({ type: 'asked' })}
                onHaveCode={() => go({ type: 'have_code' })}
                onUnusable={() => go({ type: 'to_email' })}
                onVerified={verified}
                onBack={back}
                headingLevel="h2"
              />
            </div>
          </Suspense>
        ) : (
          <div>
            <Button
              ref={openButton}
              type="button"
              variant="outline"
              className={`${TOUCH_BUTTON} ${BUSY}`}
              aria-busy={loading || undefined}
              onClick={openSteps}
            >
              {t('chat.code.email_heading')}
            </Button>
          </div>
        )}
        <p className="flex flex-wrap items-center gap-x-2 text-sm">
          {t('chat.mine.sign_in')}
          <Link href={`/login?return_to=${encodeURIComponent('/messages')}`} className={TEXT_LINK}>
            {t('chat.guest.sign_in')}
          </Link>
        </p>
        {closable ? (
          <div>
            <Button
              ref={closeButton}
              type="button"
              variant="outline"
              className={`${TOUCH_BUTTON} ${BUSY}`}
              aria-haspopup="dialog"
              aria-busy={closeLoading || undefined}
              onClick={askClose}
            >
              {t('chat.close.button')}
            </Button>
          </div>
        ) : null}
        {closeWanted ? (
          <Suspense fallback={null}>
            <CloseChatsDialog
              open={closeOpen}
              onOpenChange={setCloseOpen}
              opener={closeButton}
              onClosed={closed}
              afterClosed={() => {
                heading.current?.focus()
                announce(SAID_TEXT.closed())
              }}
            />
          </Suspense>
        ) : null}
      </div>
    </>
  )
}
