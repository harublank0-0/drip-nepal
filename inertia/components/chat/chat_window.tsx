import { useEffect, useRef, type RefObject } from 'react'
import { usePage } from '@inertiajs/react'
import { XIcon } from 'lucide-react'
import type { Data } from '@generated/data'
import { entryKey, plainClick, type ChatEntry } from '@shared/ui/chat_thread'
import { useChatConversation } from '~/hooks/use_chat_conversation'
import { t } from '~/lib/chat_text'
import { Button } from '~/components/ui/button'
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle } from '~/components/ui/sheet'
import { Skeleton } from '~/components/ui/skeleton'
import { Composer } from '~/components/chat/composer'
import { ItemCard } from '~/components/chat/item_card'
import { MessageList } from '~/components/chat/message_list'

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
 * page; chat part C3 puts the guest's sheet here); a failed read with "Try again"; chat paused
 * and a shop that is not `active` (the messages stay, the composer is a note); a failed send
 * ("Not sent. Try again", the text kept). What it reads, writes and follows is
 * `useChatConversation`.
 */
export type ChatWindowProps = {
  entry: ChatEntry
  // The site's origin and the page's own address (path and query), read when the window opened.
  origin: string
  returnTo: string
  onDismiss: () => void
  onFollow: (href: string) => void
  restoreFocus: () => void
}

export default function ChatWindow({
  entry,
  origin,
  returnTo,
  onDismiss,
  onFollow,
  restoreFocus,
}: ChatWindowProps) {
  const signedIn = Boolean(usePage<Data.SharedProps>().props.user)
  const heading = useRef<HTMLHeadingElement>(null)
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
        className="data-[side=right]:md:max-w-[28rem] data-[side=right]:sm:max-w-none data-[side=right]:h-dvh data-[side=right]:w-full data-[side=right]:border-l-0 data-[side=right]:md:border-l gap-0 p-0 data-[side=right]:md:w-[28rem]"
      >
        <SheetHeader className="h-14 shrink-0 flex-row items-center justify-between gap-2 border-b py-0 pr-2 pl-4">
          <SheetTitle ref={heading} tabIndex={-1} className="truncate text-base font-semibold">
            {t('chat.window.title', { shop: entry.shopName })}
          </SheetTitle>
          <SheetClose asChild>
            <Button type="button" variant="ghost" size="icon" className="size-11">
              <XIcon aria-hidden="true" />
              <span className="sr-only">{t('chat.window.close')}</span>
            </Button>
          </SheetClose>
        </SheetHeader>
        <Conversation
          key={entryKey(entry)}
          entry={entry}
          signedIn={signedIn}
          origin={origin}
          returnTo={returnTo}
          onFollow={onFollow}
          heading={heading}
        />
      </SheetContent>
    </Sheet>
  )
}

const NOTE = {
  paused: 'chat.composer.paused',
  shop_inactive: 'chat.composer.shop_inactive',
} as const

function Conversation({
  entry,
  signedIn,
  origin,
  returnTo,
  onFollow,
  heading,
}: {
  entry: ChatEntry
  signedIn: boolean
  origin: string
  returnTo: string
  onFollow: (href: string) => void
  heading: RefObject<HTMLHeadingElement | null>
}) {
  const chat = useChatConversation(entry, signedIn)
  const field = useRef<HTMLTextAreaElement>(null)
  const focused = useRef(false)

  // Once the chat can take a message, focus moves from the heading to the field, if it is still there.
  const canWrite = chat.phase === 'ready' && chat.closed === null
  useEffect(() => {
    if (!canWrite || focused.current) return
    focused.current = true
    const active = document.activeElement
    if (active === heading.current || active === document.body) field.current?.focus()
  }, [canWrite, heading])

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

  return (
    <>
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
          <p className="text-muted-foreground py-4 text-center text-sm">
            {t('chat.thread.empty', { shop: entry.shopName })}
          </p>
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
      <Composer
        value={chat.draft}
        onChange={chat.setDraft}
        onSend={() => void send()}
        label={t('chat.composer.label', { shop: entry.shopName })}
        note={chat.closed === null ? null : t(NOTE[chat.closed])}
        pending={chat.pending}
        failed={chat.sendFailed}
        retryIn={chat.retryIn}
        inputRef={field}
      />
    </>
  )
}
