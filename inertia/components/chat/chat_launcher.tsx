import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { router } from '@inertiajs/react'
import { MessageCircleIcon } from 'lucide-react'
import { toast } from 'sonner'
import type { BackHold } from '@shared/ui/back_guard'
import type { ChatEntry } from '@shared/ui/chat_thread'
import { createChatReads, createOpenOnce } from '@shared/ui/chat_reads'
import type { Held } from '@shared/ui/guest_chat'
import { backGuard } from '~/lib/back_guard'
import { t } from '~/lib/i18n'
import { readChat } from '~/lib/read_chat'
import { cn } from '~/lib/utils'

export type { ChatEntry } from '@shared/ui/chat_thread'

/*
 * Every chat entry point (docs/08 §3.1 "Chat", §4.3 `ChatLauncher`; docs/09 §13.12 rules 9 and
 * 10; chat part C2): the Chat button in the shop links, the icon in the phone's buy bar, the link
 * of the cart and of the delivery step. It is the only chat module a storefront or account page
 * imports, and it imports nothing heavier than a button: its words are in `common.json`, and the
 * window (`chat_window.tsx`, with its message list, composer, item card, `chat.json` and the live
 * client) is a chunk loaded on its first press, so a visitor who never opens a chat downloads
 * none of it (T-UI-012). The caller decides whether to render it (`chatEntryVisible`, T-UI-072).
 *
 * It owns what the window must not: Back. While the window is open it holds the back guard
 * (`inertia/lib/back_guard.ts`, rules in `shared/ui/back_guard.ts`), which adds one history entry
 * (the page's own state and URL again) and takes the `popstate` of Back, of the close button and
 * of Escape before Inertia can hear it. Inertia answers every `popstate` by restoring the page
 * from its history state with a new key, which remounts the page and loses a half-filled delivery
 * form; and a listener added when the window opens would run after Inertia's, since the browser
 * runs the listeners of `window` in the order they were added, so the guard's listener is added in
 * the entry file before Inertia starts. Closing by the button or Escape asks the guard to drop the
 * entry. A link followed inside the window closes it first and drops the entry, and only then
 * visits, so Back from the new page returns to the page under the window. If the launcher unmounts
 * while the window is open (the buy bar hides, the checkout moves on to its review step), the
 * entry is dropped all the same, and a visit to another URL that something else starts lets go of
 * Back and closes the window.
 *
 * Focus returns to the button that opened the window, or to the page's `<h1>` when that button
 * is gone (the buy bar hides once the page's own button is in view); not after a link, whose
 * visit moves focus to the new page's heading (§9.1).
 *
 * The `text` variant, the link-looking button of the cart and of the delivery step, is not called
 * `link`: that is a `Button` variant that sets text in `--primary`, and T-UI-003 reads the name.
 *
 * The `row` variant is the Messages page's (`/messages`, docs/08 §2.4): one button that holds the
 * row's content, which the page draws as `children`, and takes its accessible name from that
 * content, never from an `aria-label`, which would replace the visible text and so fail WCAG 2.5.3
 * (Label in Name). It adds only that branch and `onOpenChange` here, and no import (the one new
 * name is a type), so a storefront page downloads a few bytes more for it, no new module, and the
 * page gets the window's open, focus and Back logic as the other variants do. `onOpenChange(open)`
 * tells the page when a window has opened and when it has closed, which the Messages page needs to
 * read its list again once the window is gone, after the guard has dropped its history entry:
 * `finish` is where both end, so it is called there, a tick later, once the event that ended the
 * window is over, in every case where the launcher is still mounted (a followed link or a visit to
 * another URL included, which may fail or be cancelled and leave the page where it was), and when
 * the launcher unmounts with its window open, so the page never believes a window is open for
 * ever. What to do about it is the page's: the Messages page reads only if it is still the list's
 * URL.
 *
 * It also keeps what was typed and not sent, with the `client_message_id` of that text, for as
 * long as the page stays open (chat part C3; docs/08 §3.1 "What each step keeps"; docs/09 §13.12
 * rule 9): the window reports it as it changes and gets it back when it opens again from this
 * launcher, so a question is not lost when the window is closed on a phone by Back, and a message
 * whose answer was lost is never posted twice. A request outlives its window: a message that is
 * written after Back drops its text here (`amend`), and a start that is still running is kept as
 * one, so the reopened window waits out a 429 to it as rule 14 asks. A signed-in customer's text is
 * kept the same way. It is held in memory only, never written to storage, and goes with the page;
 * the name, the email and the code of a guest's steps are not kept at all. Its type is imported as
 * a type and the rules are applied in the window's chunk, so this module downloads none of it.
 *
 * It also keeps the header's "Messages" link true (chat part C3; docs/08 §2.2, §2.7; docs/09 §13.12
 * rule 12): the window tells it when the chats changed (`onChats`: a message was sent, a shop
 * message was marked read, or an email code opened a guest's chats), and when the window has closed
 * the launcher reads the shared `chat` prop again, once (`readChat`), and not when nothing changed.
 * A change that is told after the window has closed, the answer to a request that outlived it, is
 * read at once. A window that closes to follow a link reads nothing, and the `row` variant never
 * does: the Messages page reads its own list.
 *
 * `openOnMount` (chat part C4; docs/08 §3.1 "The pages of chat's emails"; docs/09 §13.12 rule 14)
 * opens the window by itself, once, as a press would, for the row of the chat that an emailed link
 * has just opened: the list gives it to the row of that chat while it holds the chat to open, and
 * forgets that after it has drawn. Back, the focus and the close are the press's own. This launcher
 * acts on the first time it is true and never again (`createOpenOnce`), so a window that has
 * closed opens nothing; a row that comes back is a new launcher, and the list, which has forgotten
 * the chat to open, gives it no `openOnMount`.
 */
const loadWindow = () => import('~/components/chat/chat_window')
const ChatWindow = lazy(loadWindow)

type Opened = { entry: ChatEntry; origin: string; returnTo: string; held: Held | null }

// What a row's window tells about the chats: nothing is read for it.
const ignoreChats = () => {}

// What the chunk's load looks like while `aria-busy` is set: dimmed, pulsing unless motion is reduced.
const BUSY = 'aria-busy:cursor-progress aria-busy:opacity-60 motion-safe:aria-busy:animate-pulse'

export function ChatLauncher({
  entry,
  variant,
  label,
  className,
  children,
  onOpenChange,
  openOnMount = false,
}: {
  entry: ChatEntry
  variant: 'button' | 'icon' | 'text' | 'row'
  // The words of the button or text, or the name of the icon; a default from `common.json` without
  // it. A row takes its name from `children`.
  label?: string
  className?: string
  // What a row holds, drawn by the page. The row is one button: nothing in it may be a link or a button.
  children?: ReactNode
  // The window opened (true) or closed (false), however it closed, the launcher unmounting with
  // it open included.
  onOpenChange?: (open: boolean) => void
  // Open the window once, by itself, when this is true.
  openOnMount?: boolean
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  // The text typed and not sent, with its `client_message_id`: kept for the next window, in memory only.
  const unsent = useRef<Held | null>(null)
  const keep = useCallback((next: Held | null) => {
    unsent.current = next
  }, [])
  // A request outlives the window: what it learns later (a message that was sent) changes what is kept.
  const amend = useCallback((update: (held: Held | null) => Held | null) => {
    unsent.current = update(unsent.current)
  }, [])
  const [opened, setOpened] = useState<Opened | null>(null)
  const [loading, setLoading] = useState(false)
  // The window's hold on Back, while it is open.
  const hold = useRef<BackHold | null>(null)
  const following = useRef(false)
  const mounted = useRef(false)
  // When the page reads `chat` again: at the close of a window in which the chats changed, or at
  // once for a change told after it, and never for a page this launcher has left.
  const [reads] = useState(() => createChatReads(readChat))
  const notify = useRef(onOpenChange)
  const isOpen = opened !== null

  useEffect(() => {
    notify.current = onOpenChange
  })

  // Unmounting with the window open: the guard drops its history entry without Inertia hearing of it,
  // and the page is told the window is gone, since `finish` needs a mounted launcher and would not
  // (a page that kept a window open for ever would never read its list again). A tick later, as
  // `finish` does, and nothing of this launcher's is set.
  useEffect(() => {
    mounted.current = true
    reads.start()
    return () => {
      mounted.current = false
      reads.stop()
      const held = hold.current
      if (held === null) return
      hold.current = null
      held.abandon()
      const tell = notify.current
      window.setTimeout(() => tell?.(false), 0)
    }
  }, [reads])

  // The window is gone: Back, a jump in history, or the guard letting go.
  const finish = useCallback(() => {
    hold.current = null
    setOpened(null)
    // A tick later: this may run inside the `popstate` of Back, which a read must not start in.
    window.setTimeout(() => {
      if (!mounted.current) return
      notify.current?.(false)
      reads.closed({ leaving: following.current })
    }, 0)
  }, [reads])

  // A visit to another URL that something else starts leaves the guard holding nothing and closes the window.
  useEffect(() => {
    if (!isOpen) return
    return router.on('start', (event) => backGuard.visited(event.detail.visit.url.href))
  }, [isOpen])

  // Closes the window by dropping its history entry; `then` runs once it is gone.
  function dismiss(then?: () => void) {
    const done = () => {
      finish()
      then?.()
    }
    if (hold.current === null) done()
    else hold.current.release(done)
  }

  function open() {
    if (loading || isOpen) return
    setLoading(true)
    void loadWindow().then(
      () => {
        // The page changed while the chunk loaded: there is nothing to open over.
        if (!mounted.current) return
        const held = backGuard.hold(finish)
        // Another window holds Back already: one entry, one window.
        if (held === null) {
          setLoading(false)
          return
        }
        hold.current = held
        following.current = false
        setOpened({
          entry,
          origin: window.location.origin,
          returnTo: `${window.location.pathname}${window.location.search}`,
          held: unsent.current,
        })
        setLoading(false)
        reads.opened()
        notify.current?.(true)
      },
      () => {
        setLoading(false)
        // A toast, which is seen and announced: the icon and the row have no room for a line
        // beside them (docs/08 §8.4).
        toast.error(t('common.chat.open_failed'))
      }
    )
  }

  // `openOnMount`: the first time it is true, as a press would. `open` is the press's own, so it
  // waits for the chunk, takes Back and sets the focus back to this button when the window closes.
  const openOnce = useRef(createOpenOnce())
  const openByItself = useEffectEvent(() => open())
  useEffect(() => {
    if (openOnce.current(openOnMount)) openByItself()
  }, [openOnMount])

  function restoreFocus() {
    if (following.current) return
    const button = trigger.current
    if (button !== null && button.isConnected && button.getClientRects().length > 0) {
      button.focus()
      return
    }
    document.querySelector<HTMLElement>('#main h1')?.focus()
  }

  const shop = entry.shopName
  let control
  if (variant === 'icon') {
    control = (
      <button
        ref={trigger}
        type="button"
        onClick={open}
        aria-haspopup="dialog"
        aria-busy={loading || undefined}
        aria-label={label ?? t('common.chat.icon_name', { shop })}
        className={cn(
          'border-foreground hover:bg-muted focus-visible:outline-ring inline-flex size-11 items-center',
          'justify-center rounded-md border focus-visible:outline-2 focus-visible:outline-offset-2',
          BUSY,
          className
        )}
      >
        <MessageCircleIcon aria-hidden="true" className="size-5" />
      </button>
    )
  } else if (variant === 'row') {
    control = (
      <button
        ref={trigger}
        type="button"
        onClick={open}
        aria-haspopup="dialog"
        aria-busy={loading || undefined}
        className={cn(
          'focus-visible:outline-ring min-h-11 text-left focus-visible:outline-2',
          'focus-visible:outline-offset-2',
          BUSY,
          className
        )}
      >
        {children}
      </button>
    )
  } else if (variant === 'text') {
    control = (
      <button
        ref={trigger}
        type="button"
        onClick={open}
        aria-haspopup="dialog"
        aria-busy={loading || undefined}
        className={cn(
          'text-link underline underline-offset-4 focus-visible:outline-ring inline-flex min-h-11',
          'items-center text-left text-sm focus-visible:outline-2 focus-visible:outline-offset-2',
          BUSY,
          className
        )}
      >
        {label ?? t('common.chat.link', { shop })}
      </button>
    )
  } else {
    control = (
      <button
        ref={trigger}
        type="button"
        onClick={open}
        aria-haspopup="dialog"
        aria-busy={loading || undefined}
        className={cn(
          'border-foreground hover:bg-muted focus-visible:outline-ring inline-flex min-h-11 items-center',
          'gap-2 rounded-md border px-3 text-sm font-semibold focus-visible:outline-2',
          'focus-visible:outline-offset-2 md:min-h-9',
          BUSY,
          className
        )}
      >
        <MessageCircleIcon aria-hidden="true" className="size-4" />
        {label ?? t('common.chat.button')}
      </button>
    )
  }

  return (
    <>
      {control}
      {opened !== null ? (
        <Suspense fallback={null}>
          <ChatWindow
            entry={opened.entry}
            origin={opened.origin}
            returnTo={opened.returnTo}
            held={opened.held}
            onHold={keep}
            onAmend={amend}
            onChats={variant === 'row' ? ignoreChats : reads.changed}
            onDismiss={() => dismiss()}
            onFollow={(href) => {
              following.current = true
              dismiss(() => router.visit(href))
            }}
            restoreFocus={restoreFocus}
          />
        </Suspense>
      ) : null}
    </>
  )
}
