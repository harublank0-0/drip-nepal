import { Fragment, useLayoutEffect, useRef, type MouseEvent, type ReactNode } from 'react'
import {
  clockTime,
  dayGroups,
  describeDay,
  linkSegments,
  plainClick,
  seenUnder,
  todayKey,
  writerOf,
  type ChatMessage,
} from '@shared/ui/chat_thread'
import { hasText, writerLine } from '@shared/ui/thread_photos'
import { t } from '~/lib/chat_text'
import { PENDING_BUTTON } from '~/lib/forms'
import { cn } from '~/lib/utils'
import { Button } from '~/components/ui/button'
import { ItemCard } from '~/components/chat/item_card'
import { MessagePhotos } from '~/components/chat/message_photos'

/*
 * The messages of one conversation, in the chat window and in the seller's `InboxThread`
 * (docs/08 §4.3 `MessageList`; chat part C2). It knows nothing of who reads it: `viewer` is the
 * side whose messages sit on the right, `otherReadAt` the other side's read time for "Seen",
 * `label` the region's name ("Messages with {name}"), and `onFollow` what a click on a link does.
 *
 * - Oldest first, the newest at the bottom and in view when it opens. A new message scrolls into
 *   view when the reader was already at the bottom or wrote it, and never pulls someone who
 *   scrolled up back down; "Show earlier messages" keeps the reader's place.
 * - The reader's own messages are on the right in ink with the page's colour as text
 *   (`-foreground` fill, `-background` text), the other side's on the left on `-muted` (§5.2).
 *   Side and colour are not the only signal (WCAG 1.3.1): each message starts with a visually
 *   hidden "{name} wrote:", `names.mine` for the reader's own and `names.theirs` for the other
 *   side's, so a screen reader hears who wrote it, in the log's announcement too.
 * - A day line between days ("Today", "Yesterday", else the date) and a time under each message,
 *   in Asia/Kathmandu (§11.8); "Seen" next to the time of the reader's own last message, and, on the
 *   seller's page, "Sent as a guest" next to the time of a message with `written_as_guest` (07 §5.2
 *   rule 5), in those words and no more: it claims neither that the account's holder wrote it nor
 *   that somebody else did.
 * - Text is text: React escapes it and `whitespace-pre-wrap` keeps its line breaks. Only a URL of
 *   this site's own origin, or a path on it, becomes a link, underlined in the bubble's colour
 *   (`internalLink`, docs/07 TM-11); another site, `//host` and `javascript:` stay text.
 * - Photos (chat part C5; docs/08 §3.1 "Photos in chat"; T-UI-079): a message's photos come first
 *   (`MessagePhotos`), then its text bubble, on the writer's side, with the time under both; a
 *   message of photos alone has no bubble, and its hidden writer line says that photos were sent
 *   ("{name} sent a photo:", `writerLine`) where a text's says "{name} wrote:". Their boxes are
 *   fixed before they load, so the scroll to the bottom below sees the final height.
 * - The region is a `role="log"` (read out politely, §7.4). It scrolls, so it takes the keyboard
 *   focus a scrolling region needs (§6.3).
 */
const NEAR_BOTTOM_PX = 96

export function MessageList({
  messages,
  viewer,
  otherReadAt,
  label,
  names,
  appOrigin,
  earlier = null,
  onFollow,
  children,
}: {
  // Oldest first.
  messages: readonly ChatMessage[]
  viewer: 'customer' | 'shop'
  otherReadAt: string | null
  label: string
  // Who wrote, in words: the reader's own messages ("You") and the other side's (a name).
  names: { mine: string; theirs: string }
  appOrigin: string
  // The older pages: their state, and the button's action; null when there are none.
  earlier?: { state: 'idle' | 'loading' | 'failed'; onShow: () => void } | null
  // A link followed in place; without it a link is a plain link.
  onFollow?: (href: string) => void
  // What sits after the messages inside the region (the window's "Asking about").
  children?: ReactNode
}) {
  const region = useRef<HTMLDivElement>(null)
  const place = useRef<{
    oldest: string | undefined
    newest: string | undefined
    height: number
    stuck: boolean
  }>({ oldest: undefined, newest: undefined, height: 0, stuck: true })
  // The text bubbles by message, which a closed full view gives the focus to when no photo is left to take it.
  const texts = useRef(new Map<string, HTMLElement>())

  // Keeps the reader's place: opening shows the newest, and a read that adds messages does not move the view.
  useLayoutEffect(() => {
    const node = region.current
    if (node === null) return
    const before = place.current
    const first = messages[0]
    const last = messages[messages.length - 1]
    if (before.newest === undefined) {
      if (last !== undefined) node.scrollTop = node.scrollHeight
    } else if (first?.id !== before.oldest && last?.id === before.newest) {
      node.scrollTop += node.scrollHeight - before.height
    } else if (last?.id !== before.newest && (before.stuck || last?.side === viewer)) {
      node.scrollTop = node.scrollHeight
    }
    place.current = {
      oldest: first?.id,
      newest: last?.id,
      height: node.scrollHeight,
      stuck: before.stuck,
    }
  })

  const groups = dayGroups(messages)
  const seen = seenUnder(messages, viewer, otherReadAt)
  const today = todayKey()
  const follow = (event: MouseEvent<HTMLAnchorElement>, href: string) => {
    if (onFollow === undefined || !plainClick(event)) return
    event.preventDefault()
    onFollow(href)
  }

  return (
    <div
      ref={region}
      role="log"
      aria-label={label}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrolling region is keyboard-focusable (docs/08 §6.3)
      tabIndex={0}
      onScroll={(event) => {
        const node = event.currentTarget
        place.current.stuck =
          node.scrollHeight - node.scrollTop - node.clientHeight < NEAR_BOTTOM_PX
      }}
      className="focus-visible:outline-ring min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 focus-visible:outline-2 focus-visible:-outline-offset-2"
    >
      {earlier ? (
        <div className="flex justify-center pb-3">
          <Button
            type="button"
            variant="ghost"
            // Not `disabled`: it keeps the focus while the messages load (08 §7.1).
            className={cn('min-h-11', PENDING_BUTTON)}
            aria-disabled={earlier.state === 'loading' || undefined}
            onClick={() => {
              if (earlier.state !== 'loading') earlier.onShow()
            }}
          >
            {earlier.state === 'failed'
              ? t('chat.thread.earlier_failed')
              : t('chat.thread.earlier')}
          </Button>
        </div>
      ) : null}
      <ul className="flex flex-col gap-2">
        {groups.map((group) => (
          <Fragment key={group.day}>
            <li className="text-muted-foreground py-1 text-center text-xs">
              <DayLine day={group.day} today={today} />
            </li>
            {group.indexes.map((index) => {
              const message = messages[index]
              if (message.kind === 'item') {
                return message.item ? (
                  <li key={message.id} className="flex flex-col py-1">
                    <ItemCard item={message.item} onFollow={onFollow} />
                  </li>
                ) : null
              }
              const mine = message.side === viewer
              const writer = writerOf(message.side, viewer, names)
              const line = writerLine(message)
              const text = hasText(message)
              const hasPhotos = message.photo_count > 0 || message.photos.length > 0
              const segments = linkSegments(message.body ?? '', appOrigin)
              return (
                <li
                  key={message.id}
                  className={cn('flex flex-col gap-0.5', mine ? 'items-end' : 'items-start')}
                >
                  <span className="sr-only">
                    {line.kind === 'photos'
                      ? t('chat.thread.writer_photos', { name: writer, count: line.count })
                      : t('chat.thread.writer', { name: writer })}
                  </span>
                  {hasPhotos ? (
                    <MessagePhotos
                      photos={message.photos}
                      photoCount={message.photo_count}
                      mine={mine}
                      name={writer}
                      alone={!text}
                      focusText={() => texts.current.get(message.id) ?? null}
                    />
                  ) : null}
                  {text ? (
                    <div
                      ref={(node) => {
                        if (node === null) texts.current.delete(message.id)
                        else texts.current.set(message.id, node)
                      }}
                      tabIndex={hasPhotos ? -1 : undefined}
                      className={cn(
                        'max-w-[85%] rounded-2xl px-3 py-2 text-sm leading-relaxed break-words',
                        'focus-visible:outline-ring whitespace-pre-wrap focus-visible:outline-2 focus-visible:outline-offset-2',
                        mine
                          ? 'bg-foreground text-background rounded-br-sm'
                          : 'bg-muted text-foreground rounded-bl-sm'
                      )}
                    >
                      {segments.map((segment, at) => {
                        const key = `${segments.slice(0, at).reduce((n, s) => n + s.text.length, 0)}`
                        const href = segment.href
                        return href === null ? (
                          <Fragment key={key}>{segment.text}</Fragment>
                        ) : (
                          <a
                            key={key}
                            href={href}
                            onClick={(event) => follow(event, href)}
                            className="underline underline-offset-2 hover:no-underline"
                          >
                            {segment.text}
                          </a>
                        )
                      })}
                    </div>
                  ) : null}
                  <div className="text-muted-foreground flex gap-2 text-xs">
                    <time dateTime={message.created_at}>{clockTime(message.created_at)}</time>
                    {message.written_as_guest === true ? (
                      <span>{t('chat.thread.as_guest')}</span>
                    ) : null}
                    {seen === index ? <span>{t('chat.thread.seen')}</span> : null}
                  </div>
                </li>
              )
            })}
          </Fragment>
        ))}
      </ul>
      {children}
    </div>
  )
}

// "Today", "Yesterday", else the date: the words are the catalog's, the choice is `describeDay`'s.
function DayLine({ day, today }: { day: string; today: string }) {
  const label = describeDay(day, today)
  if (label.kind === 'today') return <>{t('chat.thread.today')}</>
  if (label.kind === 'yesterday') return <>{t('chat.thread.yesterday')}</>
  return <>{label.text}</>
}
