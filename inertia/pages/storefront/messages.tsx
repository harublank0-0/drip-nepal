import { lazy, Suspense, useRef } from 'react'
import { Head } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import type { CustomerConversation } from '@shared/ui/chat_thread'
import { emptyList } from '@shared/ui/empty_list'
import type { InertiaProps } from '~/types'
import { announce } from '~/lib/announce'
import { t } from '~/lib/chat_text'
import { TOUCH_BUTTON } from '~/lib/forms'
import { t as commonText } from '~/lib/i18n'
import { SAID_TEXT, useGuestMessages } from '~/hooks/use_guest_messages'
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
 * messages_controller.ts), and `can_close`, whether there is something to close here. The page
 * only draws: what it holds, reads and says is `useGuestMessages`. The rows are the account page's
 * (`ConversationList`), which shows a row's date until the page has hydrated, since "Today" depends
 * on the clock.
 *
 * What is its own, in this order below the list: "Continue an earlier chat", whose press loads the
 * email and code steps (`ContinueChat`, with the form library) and then shows them in its place,
 * "Back" from the first step closing them, forgetting the email and giving the focus back to the
 * button; the line
 * "Chats in your account show once you sign in." with its link; and, while `can_close` is true,
 * "Close my chats on this device", whose press loads the confirmation (`CloseChatsDialog`) and
 * then opens it, so the page carries neither until then (T-UI-012) and a chunk that does not load
 * leaves the page as it was, with a line that says so.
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

// A button while its chunk loads: dimmed, and pulsing unless motion is reduced (the launcher's own).
const BUSY = 'aria-busy:cursor-progress aria-busy:opacity-60 motion-safe:aria-busy:animate-pulse'

const TEXT_LINK =
  'text-link inline-flex min-h-11 items-center underline underline-offset-4 focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2'

export default function GuestMessages({
  conversations,
  next_cursor: next,
  can_close: canClose,
  seo,
}: Props) {
  const {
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
  } = useGuestMessages({ conversations, canClose, loadSteps, loadClose })
  const closeButton = useRef<HTMLButtonElement>(null)
  // Chats closed here are gone from every page, whichever one this is.
  const empty = emptyList({ laterPage: onLaterPage && !forgot, filtered: false })

  return (
    <>
      <Head title={t('chat.list.title')} />
      <PageSeo canonical={seo.canonical} noindex />
      <div className="mx-auto max-w-2xl space-y-6 py-4">
        <header className="space-y-2">
          <h1
            ref={heading}
            tabIndex={-1}
            className="font-display text-3xl leading-tight font-semibold tracking-tight break-words outline-none md:text-4xl"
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
        {listed.length === 0 && empty === 'later_page' ? (
          // The way back is under it (`ListPages`).
          <EmptyState
            display
            heading={t('chat.list.later_heading')}
            body={t('chat.list.later_body')}
          />
        ) : listed.length === 0 ? (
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
