import { useMemo, useRef, useState } from 'react'
import { Head } from '@inertiajs/react'
import type { ChatMessage } from '@shared/ui/chat_thread'
import type { InboxFilter, ShopConversation } from '@shared/ui/inbox'
import type { InertiaProps } from '~/types'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'
import { InboxList } from '~/components/seller/inbox_list'
import { InboxThread, ThreadPlaceholder } from '~/components/seller/inbox_thread'
import { StoppedEmails } from '~/components/seller/stopped_emails'

/*
 * `/seller/{shopSlug}/messages` and `/seller/{shopSlug}/messages/{conversationId}` (docs/08 §2.5
 * `seller/messages`, §3.1 "Chat", §4.3 `InboxList`, `InboxThread`, §6.3, §7.2; 02 J-21; chat part C2),
 * rendered in the browser in the seller layout. Its props are the list's
 * first page (`conversations`, `next_cursor`, and the `filter` the server read from the URL) and,
 * with a conversation ID, that conversation's own row (`conversation`) and its newest messages
 * (`messages`, newest first, and the cursor of older ones), all what the operations answer
 * (app/controllers/seller/messaging/messages_controller.ts). Nothing here follows a live channel:
 * the seller layout does, on every seller page, and its background reload brings these props
 * again, which the list and the thread merge into what they hold (T-UI-071), so the pages the
 * member loaded, the text they are typing and their place in the page stay.
 *
 * - From `lg` the list and the open conversation sit side by side; below it one shows at a time,
 *   the thread with a Back link to the list. With no conversation open a note takes the thread's
 *   place from `lg`. The heading is the page's `<h1>` and takes focus after a visit (`tabIndex={-1}`;
 *   `useHeadingFocus`, 08 §9.1); below `lg` it is hidden visually while a thread shows, but stays for
 *   a screen reader and for the focus.
 * - The page fills the layout's scrolling pane (`h-full`), so neither the list nor the thread scrolls
 *   the pane: each scrolls in its own region, and the composer stays in view (08 §6.3).
 * - A conversation is its own thread, keyed by its ID, and a filter its own list, keyed by the
 *   filter, so another conversation or another filter starts again; a visit between them keeps the
 *   page's state (`preserveState`), so the loaded pages and the list's scroll stay.
 * - While the shop's chat emails are stopped (`emails_stopped`; chat part C6) a line under the
 *   heading says so, with the button that turns them back on (`StoppedEmails`); below `lg` it hides
 *   while a thread shows, as the heading does.
 * - After "Mark as unread" the conversation's row in the list is unread at once, also one on a page
 *   that "Load more" brought, which the visit to the list does not read again.
 */
type Props = InertiaProps<{
  filter: InboxFilter
  conversations: ShopConversation[]
  next_cursor: string | null
  conversation: ShopConversation | null
  messages: { items: ChatMessage[]; next_cursor: string | null } | null
  emails_stopped: boolean
}>

export default function SellerMessages({
  filter,
  conversations,
  next_cursor: next,
  conversation,
  messages,
  emails_stopped: emailsStopped,
  current_shop: current,
  chat,
}: Props) {
  const heading = useRef<HTMLHeadingElement>(null)
  // The row that "Mark as unread" was answered for; the next one the props bring speaks for itself.
  const [markedUnread, setMarkedUnread] = useState<ShopConversation | null>(null)
  const openRow = useMemo(
    () =>
      conversation !== null && conversation === markedUnread
        ? { ...conversation, unread: true }
        : conversation,
    [conversation, markedUnread]
  )
  if (!current) return null
  // The server gives both or neither: a conversation and its newest messages.
  const thread = conversation !== null && messages !== null ? { conversation, messages } : null
  const open = thread !== null
  return (
    <>
      <Head title={t('seller.messages.page_title', { name: current.name })} />
      <div className="flex h-full min-h-80 flex-col gap-3">
        <h1
          ref={heading}
          tabIndex={-1}
          className={cn(
            'font-heading shrink-0 text-2xl font-semibold tracking-tight outline-none md:text-3xl',
            open && 'max-lg:sr-only'
          )}
        >
          {t('seller.messages.heading')}
        </h1>
        {emailsStopped && chat.enabled ? (
          <StoppedEmails
            shopSlug={current.slug}
            heading={heading}
            className={cn(open && 'max-lg:hidden')}
          />
        ) : null}
        <div className="bg-card grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)] overflow-hidden rounded-lg border lg:grid-cols-[20rem_minmax(0,1fr)]">
          <InboxList
            key={filter}
            shopSlug={current.slug}
            filter={filter}
            conversations={conversations}
            next={next}
            openRow={openRow}
            unread={chat.shop_unread ?? 0}
            className={cn('lg:border-r', open && 'max-lg:hidden')}
          />
          {thread !== null ? (
            <InboxThread
              key={thread.conversation.id}
              shopSlug={current.slug}
              shopStatus={current.status}
              chatEnabled={chat.enabled}
              filter={filter}
              conversation={thread.conversation}
              messages={thread.messages}
              onMarkedUnread={() => setMarkedUnread(thread.conversation)}
            />
          ) : (
            <ThreadPlaceholder className="max-lg:hidden" />
          )}
        </div>
      </div>
    </>
  )
}
