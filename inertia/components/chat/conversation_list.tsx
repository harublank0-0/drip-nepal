import { useEffect, useSyncExternalStore } from 'react'
import { ImageIcon, MessageCircleIcon } from 'lucide-react'
import {
  clockTime,
  dateText,
  dayKey,
  describeDay,
  todayKey,
  type CustomerConversation,
} from '@shared/ui/chat_thread'
import { previewOf } from '@shared/ui/thread_photos'
import { useHydrated } from '~/hooks/use_hydrated'
import { chatToOpen, forgetChatToOpen, subscribeToChatToOpen } from '~/lib/chat_to_open'
import { t } from '~/lib/chat_text'
import { cn } from '~/lib/utils'
import { ChatLauncher } from '~/components/chat/chat_launcher'
import { ItemCard } from '~/components/chat/item_card'

/*
 * The customer's conversations as rows, newest message first (docs/08 §2.4 `/messages`, §3.1
 * "Chat", §4.3 `ChatLauncher`, §9.1; 02 J-21 step 8; chat part C2). Each row is one
 * `ChatLauncher` of the row variant, so the whole row is the one press target: it opens the
 * conversation in the chat window over the page and gives focus back to the row when the window
 * closes. It holds the shop's name, the last message's first words (or "Photo" or "{count} photos"
 * after an image icon, for a message of photos alone: chat part C5, T-UI-079, `previewOf`), its time,
 * an unread dot and the latest item card's thumbnail (or a speech bubble when the conversation has no
 * card), and nothing in it is a link or a button, so nothing is nested in the press target. The
 * photo line is the one word of photos this list draws: it imports no photo component.
 *
 * The row's accessible name is its content, with no `aria-label`, so the name always holds the
 * visible words (WCAG 2.5.3): the shop's name, ", unread" in visually hidden words when a shop message
 * is unread, the thumbnail's text when it shows one (an order's number as "Order {number}", a
 * title), the preview (or the photo line; its icon is hidden) and the time, in that order whatever
 * the order on screen (a grid places them), so a screen reader hears what the eye sees and the dot
 * is not the only sign (WCAG 1.4.1). The dot is hidden from it. An unread row also has its preview in
 * bold. The shop's page (`shop.url`) does
 * not exist yet, so the shop's name is text and never a link.
 *
 * The time is the Kathmandu clock time of today's messages, "Yesterday", else the date, as the
 * thread's day lines say it (`describeDay`, `clockTime`). Both depend on the moment, and the guest's
 * Messages page renders on the server too, so a row shows its date until the page has hydrated
 * (`useHydrated`, docs/09 §13.8 rule 2); the account's page, rendered in the browser, is hydrated
 * from its first render. `onOpenChange` is the page's way to hear that a window opened or closed.
 *
 * After the press on an emailed link (chat part C4; docs/08 §3.1 "The pages of chat's emails";
 * docs/09 §13.12 rule 14) one row opens its window by itself. The chat to open is in memory
 * (`chat_to_open.ts`), and the list reads it with `useSyncExternalStore`, whose server snapshot is
 * empty, so the server render and the render that hydrates it are the same (as `useHydrated`), and
 * forgets it in an effect. The row of that chat gets `openOnMount` while the value is there; the
 * row's launcher acts on it in the same commit's effects, which run before the list's, so a list
 * read again, a row that comes back or a reload opens nothing. A chat that is not on the page
 * matches no row and opens nothing.
 */
function timeLabel(iso: string, hydrated: boolean) {
  const key = dayKey(iso)
  if (!hydrated) return dateText(key)
  const day = describeDay(key, todayKey())
  if (day.kind === 'today') return clockTime(iso)
  if (day.kind === 'yesterday') return t('chat.thread.yesterday')
  return day.text
}

function Row({
  conversation,
  hydrated,
  onOpenChange,
  openOnMount,
}: {
  conversation: CustomerConversation
  hydrated: boolean
  onOpenChange: (open: boolean) => void
  openOnMount: boolean
}) {
  const time = timeLabel(conversation.last_message_at, hydrated)
  const preview = previewOf(conversation)
  return (
    <li>
      <ChatLauncher
        entry={{
          conversationId: conversation.id,
          shopSlug: conversation.shop.slug,
          shopName: conversation.shop.name,
        }}
        variant="row"
        onOpenChange={onOpenChange}
        openOnMount={openOnMount}
        className="hover:bg-muted grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 rounded-lg border p-3"
      >
        <span className="col-start-2 row-start-1 min-w-0 self-baseline">
          <span className="block truncate text-base font-semibold">{conversation.shop.name}</span>
          {conversation.unread ? <span className="sr-only">{t('chat.list.unread')}</span> : null}
        </span>
        <span className="col-start-1 row-span-2 row-start-1 shrink-0">
          {conversation.latest_item ? (
            <ItemCard item={conversation.latest_item} variant="thumb" />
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
              'col-start-2 row-start-2 mt-0.5 line-clamp-2 block text-sm break-words',
              !conversation.unread && 'col-span-2',
              conversation.unread ? 'text-foreground font-semibold' : 'text-muted-foreground'
            )}
          >
            {preview.kind === 'photos' ? (
              <>
                <ImageIcon aria-hidden="true" className="mr-1 inline size-3.5 align-text-bottom" />
                {t('chat.list.photos', { count: preview.count })}
              </>
            ) : (
              preview.text
            )}
          </span>
        )}
        <time
          dateTime={conversation.last_message_at}
          className="text-muted-foreground col-start-3 row-start-1 shrink-0 self-baseline text-xs tabular-nums"
        >
          {time}
        </time>
        {conversation.unread ? (
          <span
            aria-hidden="true"
            className="bg-primary col-start-3 row-start-2 size-2.5 shrink-0 justify-self-end rounded-full forced-color-adjust-none forced-colors:bg-[Highlight]"
          />
        ) : null}
      </ChatLauncher>
    </li>
  )
}

export function ConversationList({
  conversations,
  onOpenChange,
}: {
  conversations: readonly CustomerConversation[]
  onOpenChange: (open: boolean) => void
}) {
  const hydrated = useHydrated()
  const toOpen = useSyncExternalStore(subscribeToChatToOpen, chatToOpen, () => null)
  // Once: the row's launcher has the value by now (child effects run first), and it is forgotten.
  useEffect(() => {
    if (toOpen !== null) forgetChatToOpen()
  }, [toOpen])
  return (
    <ul className="flex flex-col gap-3">
      {conversations.map((conversation) => (
        <Row
          key={conversation.id}
          conversation={conversation}
          hydrated={hydrated}
          onOpenChange={onOpenChange}
          openOnMount={conversation.id === toOpen}
        />
      ))}
    </ul>
  )
}
