import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { router } from '@inertiajs/react'
import { MessageCircleIcon } from 'lucide-react'
import type { ChatEntry } from '@shared/ui/chat_thread'
import { announce } from '~/lib/announce'
import { t } from '~/lib/i18n'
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
 * It owns what the window must not: the history entry and Back. Opening adds one entry
 * (`history.pushState` with the current state and URL), so Back has something to take. Inertia
 * answers every `popstate` by restoring the page from its history state with a new key, which
 * remounts the page and loses a half-filled delivery form, so while the window is open a
 * `popstate` listener in the capture phase closes it and stops the event reaching Inertia.
 * Closing by the button or Escape calls `history.back()` to drop the entry and meets the same
 * `popstate`. A link followed inside the window closes it first and drops the entry, and only
 * then visits, so Back from the new page returns to the page under the window. [Assumption: a
 * capture listener on `window` runs before Inertia's, checked in a browser with C2's screens.]
 *
 * Focus returns to the button that opened the window, or to the page's `<h1>` when that button
 * is gone (the buy bar hides once the page's own button is in view); not after a link, whose
 * visit moves focus to the new page's heading (§9.1).
 */
const loadWindow = () => import('~/components/chat/chat_window')
const ChatWindow = lazy(loadWindow)

// A `popstate` that never comes (the entry was already gone) must not leave the window open.
const BACK_FALLBACK_MS = 400

type Opened = { entry: ChatEntry; origin: string; returnTo: string }

export function ChatLauncher({
  entry,
  variant,
  label,
  className,
}: {
  entry: ChatEntry
  variant: 'button' | 'icon' | 'link'
  // The words of the button or link, or the name of the icon; a default from `common.json` without it.
  label?: string
  className?: string
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [opened, setOpened] = useState<Opened | null>(null)
  const [loading, setLoading] = useState(false)
  // Whether the window's history entry is still the current one, what runs after it closed, and
  // the wait for the `popstate` that closes it.
  const onStack = useRef(false)
  const after = useRef<(() => void) | null>(null)
  const waiting = useRef<number | null>(null)
  const following = useRef(false)
  const mounted = useRef(false)
  const isOpen = opened !== null

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const finish = useCallback(() => {
    if (waiting.current !== null) {
      window.clearTimeout(waiting.current)
      waiting.current = null
    }
    onStack.current = false
    setOpened(null)
    const run = after.current
    after.current = null
    run?.()
  }, [])

  useEffect(() => {
    if (!isOpen) return
    const onPop = (event: PopStateEvent) => {
      event.stopImmediatePropagation()
      finish()
    }
    window.addEventListener('popstate', onPop, true)
    return () => window.removeEventListener('popstate', onPop, true)
  }, [isOpen, finish])

  // Closes the window by dropping its history entry; `then` runs once it is gone.
  function dismiss(then?: () => void) {
    if (waiting.current !== null) {
      // Already closing: the second ask only adds what to do after.
      if (then) after.current = then
      return
    }
    after.current = then ?? null
    if (!onStack.current) {
      finish()
      return
    }
    onStack.current = false
    window.history.back()
    waiting.current = window.setTimeout(finish, BACK_FALLBACK_MS)
  }

  function open() {
    if (loading || isOpen) return
    setLoading(true)
    void loadWindow().then(
      () => {
        // The page changed while the chunk loaded: there is nothing to open over.
        if (!mounted.current) return
        window.history.pushState(window.history.state, '', window.location.href)
        onStack.current = true
        following.current = false
        setOpened({
          entry,
          origin: window.location.origin,
          returnTo: `${window.location.pathname}${window.location.search}`,
        })
        setLoading(false)
      },
      () => {
        setLoading(false)
        announce(t('common.chat.open_failed'), 'assertive')
      }
    )
  }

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
          className
        )}
      >
        <MessageCircleIcon aria-hidden="true" className="size-5" />
      </button>
    )
  } else if (variant === 'link') {
    control = (
      <button
        ref={trigger}
        type="button"
        onClick={open}
        aria-haspopup="dialog"
        aria-busy={loading || undefined}
        className={cn(
          'text-link focus-visible:outline-ring inline-flex min-h-11 items-center text-left text-sm',
          'underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2',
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
