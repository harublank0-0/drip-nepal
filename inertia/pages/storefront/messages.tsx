import { lazy, Suspense, useEffect, useReducer, useRef, useState } from 'react'
import { Head, usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import type { CustomerConversation } from '@shared/ui/chat_thread'
import { FIRST_STEPS, codeOpened, newChatThere, stepsAfter } from '@shared/ui/guest_chat'
import type { InertiaProps } from '~/types'
import { announce } from '~/lib/announce'
import { t } from '~/lib/chat_text'
import { TOUCH_BUTTON } from '~/lib/forms'
import { t as commonText } from '~/lib/i18n'
import { readList, useListRefresh } from '~/hooks/use_list_refresh'
import { Button } from '~/components/ui/button'
import { EmptyState } from '~/components/common/empty_state'
import { PageSeo } from '~/components/seo/page_seo'
import { ConversationList } from '~/components/chat/conversation_list'

/*
 * `/messages` for a visitor without an account (docs/08 §2.2, §2.4 "Messages for guests"; 02 J-22
 * step 8; docs/09 §13.12 rules 1 and 14; chat part C3; T-SHOP-016), `storefront/messages`:
 * rendered on the server in the storefront layout, `noindex` and never stored, with encrypted
 * history. Its props are what the account's page has, one cursor page of `listMyConversations` for
 * this browser (`conversations`, `next_cursor`, from app/controllers/storefront/messaging/
 * messages_controller.ts), and `can_close`, whether there is something to close here. It follows
 * no live channel: it reads its props again when its tab is shown again and when a chat window
 * closes (`useListRefresh`), as the account's page does, and after a right code and after its
 * chats are closed. The rows are the account page's (`ConversationList`), which shows a row's date
 * until the page has hydrated, since "Today" depends on the clock.
 *
 * What is its own, in this order below the list: "Continue an earlier chat", whose press loads the
 * email and code steps (`ContinueChat`, with the form library) and shows them in its place, "Back"
 * from the first step closing them and giving the focus back to the button; the line "Chats in
 * your account show once you sign in." with its link; and, while `can_close` is true, "Close my
 * chats on this device", whose press loads the confirmation (`CloseChatsDialog`), so the page
 * carries neither until then (T-UI-012). After a right code the steps close, the heading has the
 * focus, and the page says whether the chats are open or there are none under the email; after a
 * close it says that they are closed. Both are shown above the list and announced politely.
 *
 * A try of a code that got no answer may have been the right one, so before `ContinueChat` says
 * that a code did not work it asks the page to read its props (`opened`), and a chat that was not
 * in the list when the steps opened counts as the code's.
 */
type Props = InertiaProps<{
  conversations: CustomerConversation[]
  next_cursor: string | null
  can_close: boolean
  seo: { canonical: string }
}>

const loadSteps = () => import('~/components/chat/continue_chat')
const ContinueChat = lazy(() => loadSteps().then((module) => ({ default: module.ContinueChat })))
const CloseChatsDialog = lazy(() => import('~/components/chat/close_chats_dialog'))

// What the page says above its list after a right code or a close.
type Said = 'opened' | 'none' | 'closed'

const SAID_TEXT: Record<Said, () => string> = {
  opened: () => t('chat.code.opened'),
  none: () => t('chat.code.none'),
  closed: () => t('chat.close.done'),
}

const TEXT_LINK =
  'text-link inline-flex min-h-11 items-center underline underline-offset-4 focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2'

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
  const [said, setSaid] = useState<Said | null>(null)
  const [closeWanted, setCloseWanted] = useState(false)
  const [closeOpen, setCloseOpen] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const openButton = useRef<HTMLButtonElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const focusButton = useRef(false)
  // The chats the page listed when the steps opened: what a code that "opened" something is compared with.
  const before = useRef<readonly string[]>([])

  // The steps closed by Back: the button that opened them is back, and has the focus.
  useEffect(() => {
    if (steps.step === 'question' && focusButton.current) {
      focusButton.current = false
      openButton.current?.focus()
    }
  }, [steps.step])

  // The press loads the steps first, so a page that fails to load them says so and stays as it was.
  function openSteps() {
    if (loading) return
    setLoading(true)
    setSaid(null)
    before.current = conversations.map((conversation) => conversation.id)
    void loadSteps().then(
      () => {
        setLoading(false)
        go({ type: 'to_email' })
      },
      () => {
        setLoading(false)
        announce(commonText('common.chat.open_failed'), 'assertive')
      }
    )
  }

  // From the code step Back is the email step; from the email step it closes them.
  function back() {
    if (steps.step === 'email') focusButton.current = true
    go({ type: 'back' })
  }

  // The right code: the steps close, the heading has the focus, and the page reads what the code opened.
  function verified() {
    heading.current?.focus()
    go({ type: 'to_question' })
    setSaid(null)
    void readList().then((now) => {
      // A read that failed leaves what the code did unknown, and the code was right: the chats are open.
      const kind: Said = now === null ? 'opened' : codeOpened(now.length)
      setSaid(kind)
      announce(SAID_TEXT[kind]())
    })
  }

  // After a try of a code that got no answer: a chat there that was not there before the code is its work.
  async function opened() {
    const now = await readList()
    return now !== null && newChatThere({ before: before.current, now: now.map((row) => row.id) })
  }

  function askClose() {
    setSaid(null)
    setCloseWanted(true)
    setCloseOpen(true)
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
          {conversations.length > 0 ? (
            <p className="text-muted-foreground">{t('chat.mine.intro')}</p>
          ) : null}
        </header>
        {said === null ? null : <p className="text-sm font-medium">{SAID_TEXT[said]()}</p>}
        {conversations.length === 0 ? (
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
            conversations={conversations}
            onOpenChange={(open) => refresh.windowChanged(open)}
          />
        )}
        {next || onLaterPage ? (
          <nav className="flex gap-4" aria-label={t('chat.list.pages')}>
            {onLaterPage ? (
              <Link href="/messages" className="text-link underline underline-offset-4">
                {t('chat.list.newest')}
              </Link>
            ) : null}
            {next ? (
              <Link
                href={`/messages?cursor=${encodeURIComponent(next)}`}
                className="text-link underline underline-offset-4"
              >
                {t('chat.list.older')}
              </Link>
            ) : null}
          </nav>
        ) : null}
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
              />
            </div>
          </Suspense>
        ) : (
          <div>
            <Button
              ref={openButton}
              type="button"
              variant="outline"
              className={`${TOUCH_BUTTON} aria-busy:cursor-progress aria-busy:opacity-60`}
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
        {canClose ? (
          <div>
            <Button
              ref={closeButton}
              type="button"
              variant="outline"
              className={TOUCH_BUTTON}
              aria-haspopup="dialog"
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
              onClosed={() => {
                setSaid('closed')
                void readList()
              }}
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
