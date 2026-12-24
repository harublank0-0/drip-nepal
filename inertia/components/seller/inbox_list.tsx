import { useEffect, useRef, useState } from 'react'
import { Link } from '@adonisjs/inertia/react'
import { ImageIcon, MessageCircleIcon } from 'lucide-react'
import { clockTime, dayKey, describeDay, todayKey } from '@shared/ui/chat_thread'
import {
  rowTag,
  withFirstPage,
  withMore,
  withOpenRow,
  type ConversationList,
  type InboxFilter,
  type ShopConversation,
} from '@shared/ui/inbox'
import { previewOf } from '@shared/ui/thread_photos'
import { client } from '~/client'
import { apiCall } from '~/lib/api'
import { t } from '~/lib/chat_text'
import { PENDING_BUTTON } from '~/lib/forms'
import { cn } from '~/lib/utils'
import { Button } from '~/components/ui/button'
import { EmptyState } from '~/components/common/empty_state'
import { ItemCard } from '~/components/chat/item_card'
import { GuestTag } from '~/components/seller/guest_tag'

/*
 * The shop's conversations, newest message first, beside the open one (docs/08 §2.5, §3.1 "Chat",
 * §4.3 `InboxList`, §6.3, §7.2, §9.1; 02 J-21; chat part C2). Its props are the
 * list's first page (`conversations`, each what `listShopConversations` answers, and `next`, the
 * cursor of the next page) as the page's props give it, read again by the layout's reload on every
 * signal. The list holds what the page gave it plus the older pages the member loaded with "Load
 * more", which that reload never drops while it reaches them and an older answer never replaces
 * (`withFirstPage`, `withMore`, T-UI-071): another filter is another list, so the page keys this
 * component by its filter. The open conversation's own row (`openRow`, the page's `conversation`)
 * refreshes the row the list holds for it (`withOpenRow`), since a read mark moves no row into the
 * first page: a conversation read from a loaded page loses its dot, and under Unread leaves the list.
 *
 * - Each row is one link to its conversation (`/seller/{shopSlug}/messages/{conversationId}`, the
 *   filter kept), so the whole row is the one press target, 44 px or more. It shows the customer's
 *   display name ("Ram T."; never an email or a phone, 07 §5.2 rule 5) with the tag "Guest" beside
 *   it when a guest typed it (`customer.is_guest`), the first words of the last message, or "Photo"
 *   or "{count} photos" after an image icon for a message of photos alone (chat part C5, T-UI-079,
 *   `previewOf`), bold while unread, its time, a crimson dot while unread, and the latest card's photo
 *   or order number, or the tag "From the cart" or "From checkout" when it has none. The visit keeps
 *   this component's state and its scroll, so opening a conversation never loses the pages loaded.
 * - The row's accessible name is its content, with no `aria-label`, so it always holds the visible
 *   words (WCAG 2.5.3): the name, "Guest" for a guest, "unread" in visually hidden words when it is,
 *   the tag, the thumbnail's text (an order's number as "Order {number}", or a title shown as text),
 *   the preview, or the photo line, and the time ("Ram T., unread From the cart Is M true to size?
 *   10:42 am"), in that order whatever the order on screen (a grid places them), so the dot is not the
 *   only sign (WCAG 1.4.1); the dot and the photo line's icon are hidden from a screen reader. The
 *   open conversation's row is `aria-current="page"`.
 * - All and Unread are links that set `filter` in the URL (08 §7.2), Unread with the count of
 *   unread conversations, `chat.shop_unread`; they replace the history entry and keep the open
 *   conversation. "Load more" reads the next page (`listShopConversations` with the cursor, a read
 *   of the page's own, never a seller's activity); a failed read says so on the button.
 * - The list scrolls in its own region next to the thread (08 §6.3).
 */
function timeLabel(iso: string) {
  const day = describeDay(dayKey(iso), todayKey())
  if (day.kind === 'today') return clockTime(iso)
  if (day.kind === 'yesterday') return t('chat.thread.yesterday')
  return day.text
}

// `listShopConversations` takes `cursor` and `filter` in its query, which its generated type leaves
// out (the controller reads the query itself), so the arguments are a variable: only a literal is
// checked for members the type lacks.
function listConversations(
  shopSlug: string,
  filter: InboxFilter,
  cursor: string,
  signal: AbortSignal
) {
  const args = { params: { shopSlug }, query: { filter, cursor }, signal, timeout: 15_000 }
  return apiCall(() => client.request('listShopConversations', args))
}

function Row({
  row,
  shopSlug,
  filter,
  open,
}: {
  row: ShopConversation
  shopSlug: string
  filter: InboxFilter
  open: boolean
}) {
  const time = timeLabel(row.last_message_at)
  const preview = previewOf(row)
  const name = row.customer.display_name
  const tagKey = rowTag(row)
  const tag =
    tagKey === null
      ? null
      : tagKey === 'cart'
        ? t('chat.inbox.tag_cart')
        : t('chat.inbox.tag_checkout')
  return (
    <li className="border-b last:border-b-0">
      <Link
        route="seller.messages.conversation"
        routeParams={{ shopSlug, conversationId: row.id }}
        qs={filter === 'unread' ? { filter } : undefined}
        preserveState
        preserveScroll
        aria-current={open ? 'page' : undefined}
        className={cn(
          'hover:bg-muted focus-visible:outline-ring grid min-h-14 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 px-3 py-2.5',
          'focus-visible:outline-2 focus-visible:-outline-offset-2',
          open && 'bg-muted'
        )}
      >
        {/* The tags wrap under the name when they do not fit beside it, so they never squeeze it. */}
        <span className="col-start-2 row-start-1 flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 self-baseline">
          <span className="max-w-full truncate text-sm font-semibold">{name}</span>
          {row.customer.is_guest ? <GuestTag /> : null}
          {row.unread ? <span className="sr-only">{t('chat.inbox.unread')}</span> : null}
          {tag ? (
            <span className="text-muted-foreground shrink-0 rounded border px-1 text-[0.625rem]">
              {tag}
            </span>
          ) : null}
        </span>
        <span className="col-start-1 row-span-2 row-start-1 shrink-0">
          {row.latest_item ? (
            <ItemCard item={row.latest_item} variant="thumb" />
          ) : (
            <span
              aria-hidden="true"
              className="bg-muted text-muted-foreground flex h-12 w-10 items-center justify-center rounded-md"
            >
              <MessageCircleIcon className="size-4" />
            </span>
          )}
        </span>
        {preview === null ? null : (
          <span
            className={cn(
              'col-start-2 row-start-2 mt-0.5 line-clamp-2 block text-xs break-words',
              !row.unread && 'col-span-2',
              row.unread ? 'text-foreground font-semibold' : 'text-muted-foreground'
            )}
          >
            {preview.kind === 'photos' ? (
              <>
                <ImageIcon aria-hidden="true" className="mr-1 inline size-3 align-text-bottom" />
                {t('chat.list.photos', { count: preview.count })}
              </>
            ) : (
              preview.text
            )}
          </span>
        )}
        <time
          dateTime={row.last_message_at}
          className="text-muted-foreground col-start-3 row-start-1 shrink-0 self-baseline text-xs tabular-nums"
        >
          {time}
        </time>
        {row.unread ? (
          <span
            aria-hidden="true"
            className="bg-primary col-start-3 row-start-2 size-2.5 shrink-0 justify-self-end rounded-full forced-color-adjust-none forced-colors:bg-[Highlight]"
          />
        ) : null}
      </Link>
    </li>
  )
}

const PILL = [
  'inline-flex min-h-11 items-center rounded-full border px-4 text-sm lg:min-h-9',
  'hover:bg-muted focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2',
  'aria-[current=true]:bg-foreground aria-[current=true]:text-background',
  'aria-[current=true]:border-foreground aria-[current=true]:hover:bg-foreground',
].join(' ')

export function InboxList({
  shopSlug,
  filter,
  conversations,
  next,
  openRow,
  unread,
  className,
}: {
  shopSlug: string
  filter: InboxFilter
  // The first page, as the page's props give it, and the cursor of the page after it.
  conversations: ShopConversation[]
  next: string | null
  // The open conversation's own row, as the page's props give it, or null.
  openRow: ShopConversation | null
  // How many conversations are unread, `chat.shop_unread`.
  unread: number
  className?: string
}) {
  const [list, setList] = useState<ConversationList>({ filter, items: conversations, next })
  const [source, setSource] = useState({ conversations, next, openRow })
  const openId = openRow === null ? null : openRow.id
  const [more, setMore] = useState<'idle' | 'loading' | 'failed'>('idle')
  const session = useRef<AbortController | null>(null)

  useEffect(() => {
    const abort = new AbortController()
    session.current = abort
    return () => abort.abort()
  }, [])

  // The page's props were read again: they join the list as they arrive, so no render shows the list
  // without them, and the older pages stay. The first page first, then the open conversation's row.
  if (
    source.conversations !== conversations ||
    source.next !== next ||
    source.openRow !== openRow
  ) {
    const firstPageRead = source.conversations !== conversations || source.next !== next
    setSource({ conversations, next, openRow })
    setList((held) =>
      withOpenRow(
        firstPageRead ? withFirstPage(held, { filter, items: conversations, next }) : held,
        openRow
      )
    )
  }

  async function loadMore() {
    const cursor = list.next
    const signal = session.current?.signal
    if (typeof cursor !== 'string' || signal === undefined || more === 'loading') return
    setMore('loading')
    const outcome = await listConversations(shopSlug, filter, cursor, signal)
    if (signal.aborted) return
    if (!outcome.ok) {
      setMore('failed')
      return
    }
    setList((held) =>
      withMore(held, cursor, {
        items: outcome.data.data,
        next: outcome.data.meta.next_cursor,
      })
    )
    setMore('idle')
  }

  const unreadText =
    unread > 0
      ? t('chat.inbox.filter_unread_count', { count: unread })
      : t('chat.inbox.filter_unread')
  const qs = (value: InboxFilter) => (value === 'unread' ? { filter: value } : undefined)

  return (
    <section
      aria-label={t('chat.inbox.conversations')}
      className={cn('flex min-h-0 min-w-0 flex-col', className)}
    >
      <nav aria-label={t('chat.inbox.filters')} className="shrink-0 border-b p-3">
        <ul className="flex flex-wrap gap-2">
          {(['all', 'unread'] as const).map((value) => {
            const text = value === 'all' ? t('chat.inbox.filter_all') : unreadText
            const props = {
              'aria-current': filter === value ? ('true' as const) : undefined,
              'preserveState': true,
              'preserveScroll': true,
              'replace': true,
              'className': PILL,
            }
            return (
              <li key={value}>
                {openId === null ? (
                  <Link
                    route="seller.messages"
                    routeParams={{ shopSlug }}
                    qs={qs(value)}
                    {...props}
                  >
                    {text}
                  </Link>
                ) : (
                  <Link
                    route="seller.messages.conversation"
                    routeParams={{ shopSlug, conversationId: openId }}
                    qs={qs(value)}
                    {...props}
                  >
                    {text}
                  </Link>
                )}
              </li>
            )
          })}
        </ul>
      </nav>
      {list.items.length === 0 ? (
        <div className="p-3">
          <EmptyState
            heading={
              filter === 'unread'
                ? t('chat.inbox.empty_unread_heading')
                : t('chat.inbox.empty_heading')
            }
            body={
              filter === 'unread' ? t('chat.inbox.empty_unread_body') : t('chat.inbox.empty_body')
            }
          />
        </div>
      ) : (
        <ul className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {list.items.map((row) => (
            <Row
              key={row.id}
              row={row}
              shopSlug={shopSlug}
              filter={filter}
              open={row.id === openId}
            />
          ))}
          {list.next === null ? null : (
            <li className="p-3">
              <Button
                type="button"
                variant="outline"
                // Not `disabled`: it keeps the focus while more loads (08 §7.1).
                className={cn('min-h-11 w-full', PENDING_BUTTON)}
                aria-disabled={more === 'loading' || undefined}
                onClick={() => void loadMore()}
              >
                {more === 'failed' ? t('chat.inbox.more_failed') : t('chat.inbox.more')}
              </Button>
            </li>
          )}
        </ul>
      )}
    </section>
  )
}
