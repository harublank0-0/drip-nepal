import { MessageCircleIcon } from 'lucide-react'
import {
  clockTime,
  dayKey,
  describeDay,
  todayKey,
  type CustomerConversation,
} from '@shared/ui/chat_thread'
import { t } from '~/lib/chat_text'
import { cn } from '~/lib/utils'
import { ChatLauncher } from '~/components/chat/chat_launcher'
import { ItemCard } from '~/components/chat/item_card'

/*
 * The customer's conversations as rows, newest message first (docs/08 §2.4 `/messages`, §3.1
 * "Chat", §4.3 `ChatLauncher`, §9.1; 02 J-21 step 8; chat part C2). Each row is one
 * `ChatLauncher` of the row variant, so the whole row is the one press target: it opens the
 * conversation in the chat window over the page and gives focus back to the row when the window
 * closes. It holds the shop's name, the last message's first words, its time, an unread dot and the
 * latest item card's thumbnail (or a speech bubble when the conversation has no card), and nothing
 * in it is a link or a button, so nothing is nested in the press target.
 *
 * The row's accessible name is made here and handed over as `label`: the shop's name, "unread" in
 * words when a shop message is unread, the preview and the time, so a screen reader hears what the
 * eye sees and the dot is not the only sign (WCAG 1.4.1, 2.5.3); the dot itself is hidden from it.
 * An unread row also has its preview in bold. The shop's page (`shop.url`) does not exist yet, so
 * the shop's name is text and never a link.
 *
 * The time is the Kathmandu clock time of today's messages, "Yesterday", else the date, as the
 * thread's day lines say it (`describeDay`, `clockTime`). `onOpenChange` is the page's way to hear
 * that a window opened or closed.
 */
function timeLabel(iso: string) {
  const day = describeDay(dayKey(iso), todayKey())
  if (day.kind === 'today') return clockTime(iso)
  if (day.kind === 'yesterday') return t('chat.thread.yesterday')
  return day.text
}

// What a screen reader hears for the row: who, unread or not, the first words and when.
function rowName(conversation: CustomerConversation, time: string) {
  const shop = conversation.shop.name
  return [
    conversation.unread ? t('chat.list.shop_unread', { shop }) : shop,
    conversation.last_message_preview,
    time,
  ]
    .filter((part): part is string => part !== null && part !== '')
    .join('. ')
}

function Row({
  conversation,
  onOpenChange,
}: {
  conversation: CustomerConversation
  onOpenChange: (open: boolean) => void
}) {
  const time = timeLabel(conversation.last_message_at)
  return (
    <li>
      <ChatLauncher
        entry={{
          conversationId: conversation.id,
          shopSlug: conversation.shop.slug,
          shopName: conversation.shop.name,
        }}
        variant="row"
        label={rowName(conversation, time)}
        onOpenChange={onOpenChange}
        className="hover:bg-muted flex w-full items-center gap-3 rounded-lg border p-3"
      >
        <span className="shrink-0">
          {conversation.latest_item ? (
            <ItemCard item={conversation.latest_item} variant="thumb" />
          ) : (
            <span className="bg-muted text-muted-foreground flex h-12 w-10 items-center justify-center rounded-md">
              <MessageCircleIcon aria-hidden="true" className="size-4" />
            </span>
          )}
        </span>
        <span className="block min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className="truncate text-base font-semibold">{conversation.shop.name}</span>
            <time
              dateTime={conversation.last_message_at}
              className="text-muted-foreground shrink-0 text-xs tabular-nums"
            >
              {time}
            </time>
          </span>
          {conversation.last_message_preview ? (
            <span
              className={cn(
                'mt-0.5 line-clamp-2 block text-sm break-words',
                conversation.unread ? 'text-foreground font-semibold' : 'text-muted-foreground'
              )}
            >
              {conversation.last_message_preview}
            </span>
          ) : null}
        </span>
        {conversation.unread ? (
          <span
            aria-hidden="true"
            className="bg-primary size-2.5 shrink-0 rounded-full forced-color-adjust-none forced-colors:bg-[Highlight]"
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
  return (
    <ul className="flex flex-col gap-3">
      {conversations.map((conversation) => (
        <Row key={conversation.id} conversation={conversation} onOpenChange={onOpenChange} />
      ))}
    </ul>
  )
}
