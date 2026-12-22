import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { usePage } from '@inertiajs/react'
import { XIcon } from 'lucide-react'
import type { Data } from '@generated/data'
import type { CustomerMenuItem, WindowNote } from '@shared/ui/chat_block'
import { canAttach } from '@shared/ui/chat_photos'
import { entryKey, plainClick, type ChatEntry } from '@shared/ui/chat_thread'
import {
  announcesNotice,
  focusAfterStep,
  heldAfter,
  type Held,
  type WindowChange,
} from '@shared/ui/guest_chat'
import { useChatConversation, type GuestNotice } from '~/hooks/use_chat_conversation'
import { announce } from '~/lib/announce'
import { t } from '~/lib/chat_text'
import { Button } from '~/components/ui/button'
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle } from '~/components/ui/sheet'
import { Skeleton } from '~/components/ui/skeleton'
import { UnblockButton } from '~/components/chat/block_note'
import { ChatMenu } from '~/components/chat/chat_menu'
import { Composer } from '~/components/chat/composer'
import { ContinueChat } from '~/components/chat/continue_chat'
import { FailureAlert } from '~/components/chat/failure_alert'
import { GuestDetails } from '~/components/chat/guest_details'
import { ContinueLink, SignInLink, TrackLink } from '~/components/chat/guest_links'
import { ItemCard } from '~/components/chat/item_card'
import { MessageList } from '~/components/chat/message_list'
import { composerPhotos } from '~/components/chat/photo_attachments'
import { UnconfirmedEmail } from '~/components/chat/unconfirmed_email'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'

/*
 * One conversation with one shop, over the page (docs/08 §3.1 "Chat", §4.3 `ChatWindow`, §9.1;
 * docs/09 §13.12; 02 J-21; chat part C2). This module, its message list, composer, item card and
 * the `chat.json` catalog are the chunk `ChatLauncher` loads on its first press; no page imports
 * it. The launcher owns the history entry and Back (rule 10), what happens when the window closes,
 * and the focus it returns to, so the window only asks: `onDismiss` for Escape and the close
 * button, `onFollow(href)` for a link (a card, a link in a message, sign-in), and `restoreFocus`.
 *
 * A modal dialog named "Chat with {shop name}" on the `Sheet`: a full-screen sheet below `md`, a
 * panel on the right from `md`, at most 28rem wide. Focus moves in on opening: to the message
 * field when it can send (once the chat has loaded), else to the heading. Clicking outside does
 * not close it, so a typed message is not lost by a stray click.
 *
 * Its states: loading; empty (a new chat: the composer, and what the question is about); signed
 * out ("Sign in to chat with {shop name}", with sign-in and sign-up links that come back to the
 * page, for a page whose user's session has ended); a failed read with "Try again"; chat paused
 * and a shop that is not `active` (the messages stay, the composer is a note); a failed send
 * ("Not sent. Try again", the text kept). What it reads, writes and follows is
 * `useChatConversation`.
 *
 * On a page without a user the window is a guest's (chat part C3; docs/08 §3.1 "The guest's steps
 * in the chat window"; T-UI-075): the composer shows first, "Send" with no conversation opens
 * step 2 (`GuestDetails`) and "Chatted with us before? Continue that chat" steps 3 and 4
 * (`ContinueChat`). Each step takes the place of the messages and the composer in this same
 * dialog, under the same header, and its heading takes the focus. In steps 2 to 4 Escape is the
 * steps' (it goes one step back, or waits for a request on its way), registered by `Conversation`
 * for the dialog to ask first; anywhere else it closes the window. The unsent question and its
 * `client_message_id` go to the launcher (`held`, `onHold`) and come back with it.
 *
 * Photos (chat part C5; docs/08 §3.1 "Photos in chat"): "Add photos" and the strip of a message's
 * photos are in the composer only while its chat exists (`canAttach`): not on a new chat, in a
 * guest's steps, after a chat is dropped, nor under a text that takes the composer's place. The
 * photos that were ready go to the launcher with the text and come back with it.
 *
 * The ⋮ menu (chat part C6; docs/08 §3.1 "The ⋮ menu, blocks and emails in chat"; T-UI-080) stands
 * in the header, left of the close button, only while a chat is on the screen: `Conversation` draws
 * it into the header's place for it (`menuSlot`), so it is there with the messages and gone with
 * them. A block takes the composer's place as chat paused does. What a call of the menu left (a
 * failure, a wait, "Get a code") stands above the composer or the note.
 */
export type ChatWindowProps = {
  entry: ChatEntry
  // The site's origin and the page's own address (path and query), read when the window opened.
  origin: string
  returnTo: string
  // The text typed and not sent that the launcher kept from an earlier window, and where this one keeps its own.
  held: Held | null
  onHold: (held: Held | null) => void
  // Changes what the launcher keeps, also after this window has closed (a request outlives it): the
  // launcher is code-free, so the rule (`heldAfter`) is applied here and it only stores the result.
  onAmend: (update: (held: Held | null) => Held | null) => void
  // The chats changed (a message was sent, a shop message was marked read, an email code opened a
  // guest's chats): told also after this window has closed, since a request outlives it. The
  // launcher reads the header's `chat` prop again for it.
  onChats: () => void
  onDismiss: () => void
  onFollow: (href: string) => void
  restoreFocus: () => void
}

export default function ChatWindow({
  entry,
  origin,
  returnTo,
  held,
  onHold,
  onAmend,
  onChats,
  onDismiss,
  onFollow,
  restoreFocus,
}: ChatWindowProps) {
  const user = usePage<Data.SharedProps>().props.user
  const signedIn = Boolean(user)
  // A signed-in customer whose email is not confirmed has no guest chats yet (docs/08 §2.4).
  const unconfirmed = user !== null && !user.email_verified
  // What the window tells the launcher: a message was sent, or a start was answered.
  const onChange = useCallback(
    (change: WindowChange) => onAmend((current) => heldAfter(current, change)),
    [onAmend]
  )
  const heading = useRef<HTMLHeadingElement>(null)
  // The place of the ⋮ menu in the header, once it is there.
  const [menuSlot, setMenuSlot] = useState<HTMLDivElement | null>(null)
  // A guest's step takes Escape before the dialog does; the conversation below registers how.
  const escapeRef = useRef<(() => boolean) | null>(null)
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onDismiss()
      }}
    >
      <SheetContent
        side="right"
        showCloseButton={false}
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          heading.current?.focus()
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          restoreFocus()
        }}
        onInteractOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => {
          if (escapeRef.current?.()) event.preventDefault()
        }}
        className="data-[side=right]:md:max-w-[28rem] data-[side=right]:sm:max-w-none data-[side=right]:h-dvh data-[side=right]:w-full data-[side=right]:border-l-0 data-[side=right]:md:border-l gap-0 p-0 data-[side=right]:md:w-[28rem]"
      >
        <SheetHeader className="h-14 shrink-0 flex-row items-center justify-between gap-2 border-b py-0 pr-2 pl-4">
          <SheetTitle ref={heading} tabIndex={-1} className="truncate text-base font-semibold">
            {t('chat.window.title', { shop: entry.shopName })}
          </SheetTitle>
          <div className="flex shrink-0 items-center">
            <div ref={setMenuSlot} className="contents" />
            <SheetClose asChild>
              <Button type="button" variant="ghost" size="icon" className="size-11">
                <XIcon aria-hidden="true" />
                <span className="sr-only">{t('chat.window.close')}</span>
              </Button>
            </SheetClose>
          </div>
        </SheetHeader>
        <Conversation
          key={entryKey(entry)}
          entry={entry}
          signedIn={signedIn}
          unconfirmed={unconfirmed}
          held={held}
          onHold={onHold}
          onChange={onChange}
          onChats={onChats}
          origin={origin}
          returnTo={returnTo}
          onFollow={onFollow}
          heading={heading}
          menuSlot={menuSlot}
          escapeRef={escapeRef}
        />
      </SheetContent>
    </Sheet>
  )
}

const NOTE = {
  paused: 'chat.composer.paused',
  shop_inactive: 'chat.composer.shop_inactive',
  own: 'chat.block.own_shop',
  other: 'chat.block.by_shop',
} as const

// What takes the composer's place, as the composer's note: all are drawn by `Composer`, so it moves
// the focus to them as it does for chat paused (an order's also has a link under it, and a block of
// the customer's own "Unblock").
function noteText(note: WindowNote | null, shop: string): string | null {
  if (note === null) return null
  if (note === 'order_lost') return t('chat.guest.order_lost')
  if (note === 'not_for_sale') return t('chat.guest.not_for_sale', { shop })
  return t(NOTE[note])
}

const MENU_TEXT = {
  stop_emails: 'chat.emails.stop_customer',
  start_emails: 'chat.emails.start',
  block: 'chat.menu.block_shop',
  unblock: 'chat.menu.unblock_shop',
} as const satisfies Record<CustomerMenuItem, string>

// What the empty chat says: a new chat, or why a guest's chat is not here.
function emptyText(notice: GuestNotice | null, shop: string): string {
  if (notice === 'lost') return t('chat.guest.lost')
  if (notice === 'lost_row') return t('chat.guest.lost_row')
  if (notice === 'no_chat') return t('chat.guest.no_chat', { shop })
  if (notice === 'no_chat_row') return t('chat.code.no_chat_row', { shop })
  return t('chat.thread.empty', { shop })
}

function Conversation({
  entry,
  signedIn,
  unconfirmed,
  held,
  onHold,
  onChange,
  onChats,
  origin,
  returnTo,
  onFollow,
  heading,
  menuSlot,
  escapeRef,
}: {
  entry: ChatEntry
  signedIn: boolean
  unconfirmed: boolean
  held: Held | null
  onHold: (held: Held | null) => void
  onChange: (change: WindowChange) => void
  onChats: () => void
  origin: string
  returnTo: string
  onFollow: (href: string) => void
  heading: RefObject<HTMLHeadingElement | null>
  menuSlot: HTMLElement | null
  escapeRef: RefObject<(() => boolean) | null>
}) {
  const chat = useChatConversation(entry, { signedIn, held, onHold, onChange, onChats })
  const { guest, menu } = chat
  const photoIdBase = useId()
  const field = useRef<HTMLTextAreaElement>(null)
  const focused = useRef(false)
  // The composer, or the text in its place: where the focus goes when a step leaves one behind.
  const footer = useRef<HTMLDivElement>(null)
  const lastStep = useRef(guest.step)
  const wantsField = useRef(false)

  // Once the chat can take a message, focus moves from the heading to the field, if it is still there.
  const canWrite = chat.phase === 'ready' && chat.note === null
  useEffect(() => {
    if (!canWrite || focused.current) return
    focused.current = true
    const active = document.activeElement
    if (active === heading.current || active === document.body) field.current?.focus()
  }, [canWrite, heading])

  // Escape belongs to the steps 2 to 4: the dialog asks for it first (`onEscapeKeyDown`).
  useEffect(() => {
    escapeRef.current = guest.escape
    return () => {
      escapeRef.current = null
    }
  })

  // A window opened from a row of `/messages` has no question to send: it has no composer when its chat is gone.
  const rowGone = chat.notice === 'lost_row' || chat.notice === 'no_chat_row'

  // Back at the question (after Back, the first message or the right code) the step that had the
  // focus is gone: the message field has it again, or the text that took the composer's place, or,
  // with no composer, the window's heading.
  useEffect(() => {
    const from = lastStep.current
    lastStep.current = guest.step
    const back = focusAfterStep({
      from,
      to: guest.step,
      note: chat.note !== null,
      composer: !rowGone,
    })
    if (back === 'note') footer.current?.querySelector<HTMLElement>('[tabindex="-1"]')?.focus()
    else if (back === 'heading') heading.current?.focus()
    else if (back === 'field') wantsField.current = true
    if (wantsField.current && canWrite && guest.step === 'question') {
      wantsField.current = false
      field.current?.focus()
    }
  }, [guest.step, chat.note, canWrite, rowGone, heading])

  // What had the focus last, also once it is not on the page any more.
  const lastFocused = useRef<EventTarget | null>(null)
  useEffect(() => {
    const remember = (event: FocusEvent) => {
      lastFocused.current = event.target
    }
    document.addEventListener('focusin', remember)
    return () => document.removeEventListener('focusin', remember)
  }, [])

  // "Unblock" goes with its note, and ⋮ with a chat that is paused or gone: when the one that went
  // had the focus, the text or the field that stands there now takes it (docs/08 §3.1). Before the
  // paint, so that the dialog has not taken it meanwhile; a focus that is still somewhere is left.
  const hasMenu = chat.menuItems.length > 0
  const atQuestion = chat.phase === 'ready' && guest.step === 'question'
  useLayoutEffect(() => {
    const last = lastFocused.current
    if (!atQuestion || !(last instanceof HTMLElement) || last.isConnected) return
    if (rowGone) heading.current?.focus()
    else if (chat.note === null) field.current?.focus()
    else footer.current?.querySelector<HTMLElement>('[tabindex="-1"]')?.focus()
  }, [atQuestion, chat.note, hasMenu, rowGone, heading])

  // A notice that comes with its list is not read out by the list: the text is announced, politely.
  // A chat lost while it is on the screen is the one that the list's `role="log"` reads (`announcesNotice`).
  const { notice, noticeListShown } = chat
  const shopName = entry.shopName
  useEffect(() => {
    if (notice !== null && announcesNotice(noticeListShown)) {
      announce(emptyText(notice, shopName))
    }
  }, [notice, noticeListShown, shopName])

  async function send() {
    if (await chat.send()) field.current?.focus()
  }

  if (chat.phase === 'signed_out') {
    const back = encodeURIComponent(returnTo)
    return (
      <div className="flex flex-1 flex-col items-start gap-4 p-4">
        <p className="text-base font-semibold">
          {t('chat.signed_out.title', { shop: entry.shopName })}
        </p>
        <p className="text-muted-foreground text-sm">{t('chat.signed_out.body')}</p>
        <div className="flex flex-wrap gap-2">
          {[
            { href: `/login?return_to=${back}`, text: t('chat.signed_out.sign_in'), primary: true },
            {
              href: `/signup?return_to=${back}`,
              text: t('chat.signed_out.sign_up'),
              primary: false,
            },
          ].map((link) => (
            <Button
              key={link.href}
              asChild
              variant={link.primary ? 'default' : 'outline'}
              className="min-h-11 px-4"
            >
              <a
                href={link.href}
                onClick={(event) => {
                  // A new tab or a download is the browser's own, as for the cards and links in messages.
                  if (!plainClick(event)) return
                  event.preventDefault()
                  onFollow(link.href)
                }}
              >
                {link.text}
              </a>
            </Button>
          ))}
        </div>
      </div>
    )
  }

  if (chat.phase === 'loading') {
    return (
      <div role="status" aria-busy="true" className="flex flex-1 flex-col gap-3 p-4">
        <span className="sr-only">{t('chat.thread.loading')}</span>
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="ml-auto h-10 w-1/2" />
        <Skeleton className="h-10 w-3/5" />
      </div>
    )
  }

  if (chat.phase === 'failed') {
    return (
      <div className="flex flex-1 flex-col items-start gap-3 p-4">
        <p role="alert" className="text-sm">
          {t('chat.thread.load_failed')}
        </p>
        <Button type="button" variant="outline" className="min-h-11" onClick={chat.retryLoad}>
          {t('chat.thread.retry')}
        </Button>
      </div>
    )
  }

  if (guest.step === 'details') {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <GuestDetails
          kept={guest.kept}
          onKeep={(change) => guest.go({ type: 'type', change })}
          pending={chat.pending}
          retryIn={chat.retryIn}
          failure={chat.startFailure}
          busy={guest.busy}
          onBack={guest.back}
          onContinue={guest.continueChat}
          onSubmit={chat.startWithGuest}
          signIn={{ returnTo, onFollow }}
        />
      </div>
    )
  }

  if (guest.step === 'email' || guest.step === 'code') {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <ContinueChat
          step={guest.step}
          codeKind={guest.codeKind}
          email={guest.kept.email}
          onEmail={(email) => guest.go({ type: 'type', change: { email } })}
          place={{ where: 'window', returnTo, onFollow }}
          shopSlug={entry.shopSlug}
          checkOpened={chat.chatIsThere}
          onAsked={() => guest.go({ type: 'asked' })}
          onHaveCode={() => guest.go({ type: 'have_code' })}
          onUnusable={() => guest.go({ type: 'to_email' })}
          onVerified={() => void chat.openedByCode()}
          onBack={guest.back}
          onBusy={chat.setCodeBusy}
        />
      </div>
    )
  }

  const note = noteText(chat.note, entry.shopName)
  const choose: Record<CustomerMenuItem, () => void> = {
    stop_emails: () => menu.setEmails(true),
    start_emails: () => menu.setEmails(false),
    block: menu.block,
    unblock: menu.unblock,
  }
  // Photos only where the composer shows for a chat that exists (absent, not disabled).
  const attachable = canAttach({
    conversationId: chat.conversationId,
    step: guest.step,
    note: note !== null,
  })

  return (
    <>
      {menuSlot === null
        ? null
        : createPortal(
            <ChatMenu
              items={chat.menuItems.map((item) => ({
                key: item,
                label: t(MENU_TEXT[item]),
                onSelect: choose[item],
              }))}
              disabled={menu.waits}
            />,
            menuSlot
          )}
      <MessageList
        messages={chat.messages}
        viewer="customer"
        otherReadAt={chat.shopReadAt}
        label={t('chat.thread.label', { shop: entry.shopName })}
        names={{ mine: t('chat.thread.you'), theirs: entry.shopName }}
        appOrigin={origin}
        earlier={
          chat.hasEarlier ? { state: chat.earlier, onShow: () => void chat.showEarlier() } : null
        }
        onFollow={onFollow}
      >
        {chat.asking ? (
          <div className="flex flex-col py-2">
            <ItemCard item={chat.asking} />
          </div>
        ) : null}
        {chat.messages.length === 0 ? (
          <div className="flex flex-col items-center gap-1 py-4 text-center">
            <p className="text-muted-foreground text-sm">
              {emptyText(chat.notice, entry.shopName)}
            </p>
            {unconfirmed ? (
              <UnconfirmedEmail onFollow={onFollow} className="justify-center text-center" />
            ) : null}
            {chat.isGuest ? (
              <>
                {chat.notice === 'lost' || chat.notice === 'lost_row' ? (
                  <SignInLink returnTo={returnTo} onFollow={onFollow} />
                ) : null}
                <ContinueLink onClick={guest.continueChat} busy={guest.busy} />
              </>
            ) : null}
          </div>
        ) : null}
      </MessageList>
      {chat.refreshFailed ? (
        <div
          role="status"
          className="flex items-center justify-between gap-2 border-t px-4 py-1 text-sm"
        >
          <span>{t('chat.thread.refresh_failed')}</span>
          <Button type="button" variant="ghost" className="min-h-11" onClick={chat.retryRefresh}>
            {t('chat.thread.retry')}
          </Button>
        </div>
      ) : null}
      {hasMenu && (menu.notice !== null || menu.retryIn > 0) ? (
        <div className="flex flex-col items-start gap-2 border-t px-4 py-3">
          {menu.notice === 'failed' ? <FailureAlert message={t('chat.code.failed')} /> : null}
          {menu.notice === 'show_address' ? (
            <>
              <p role="alert" className="text-sm">
                {t('chat.menu.show_address')}
              </p>
              <Button
                type="button"
                variant="outline"
                aria-disabled={guest.busy || undefined}
                onClick={() => {
                  if (guest.busy) return
                  menu.clearNotice()
                  guest.continueChat()
                }}
                className="min-h-11 px-4 aria-disabled:cursor-progress aria-disabled:opacity-50"
              >
                {t('chat.menu.get_code')}
              </Button>
            </>
          ) : null}
          <RateLimitNotice seconds={menu.retryIn} />
        </div>
      ) : null}
      {rowGone ? null : (
        <div ref={footer} className="contents">
          <Composer
            value={chat.draft}
            onChange={chat.setDraft}
            onSend={() => void send()}
            label={t('chat.composer.label', { shop: entry.shopName })}
            note={note}
            noteExtra={
              chat.note === 'order_lost' ? (
                <TrackLink onFollow={onFollow} />
              ) : chat.note === 'own' ? (
                <UnblockButton
                  pending={menu.unblocking}
                  disabled={menu.waits}
                  onPress={menu.unblock}
                />
              ) : undefined
            }
            pending={chat.pending}
            failed={chat.sendFailed}
            retryIn={chat.retryIn}
            inputRef={field}
            {...composerPhotos({
              attachable,
              idBase: photoIdBase,
              photos: chat.photos,
              sending: chat.pending,
              text: chat.draft,
            })}
          />
        </div>
      )}
    </>
  )
}
