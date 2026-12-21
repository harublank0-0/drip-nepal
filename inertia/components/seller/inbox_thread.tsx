import { useId, useRef } from 'react'
import { router } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { ArrowLeftIcon } from 'lucide-react'
import { canAttach } from '@shared/ui/chat_photos'
import type { ChatMessage } from '@shared/ui/chat_thread'
import type { InboxFilter, ShopConversation } from '@shared/ui/inbox'
import { useInboxThread } from '~/hooks/use_inbox_thread'
import { t } from '~/lib/chat_text'
import { cn } from '~/lib/utils'
import { Composer } from '~/components/chat/composer'
import { MessageList } from '~/components/chat/message_list'
import { photoSlot } from '~/components/chat/photo_attachments'
import { GuestTag } from '~/components/seller/guest_tag'

/*
 * The open conversation of the seller's Messages page (docs/08 §2.5, §3.1 "Chat", §4.3
 * `InboxThread`, §6.3, §9.1; 02 J-21; chat part C2). Its header is the
 * customer's display name (never an email or a phone, 07 §5.2 rule 5), with the tag "Guest" beside
 * it when a guest typed it, from the page's own row for the conversation (`conversation`), and so
 * is "Seen" under the shop's last message
 * (`customer_read_at`), so neither depends on the list, which misses a conversation past its first
 * page or one read under Unread. It reuses the chat window's `MessageList` (the viewer is the shop:
 * its messages sit on the right, "Seen" is the customer's read time, "Sent as a guest" stands beside
 * the time of a message with `written_as_guest`, a day line between days, links only to this site's
 * own pages) and `Composer`, and each card is an `ItemCard`: a product card
 * links its page, an order card the shop's own order page, both from the JSON.
 *
 * What it reads, writes and marks is `useInboxThread`. The page keys this component by the
 * conversation, so the draft and everything else start again for another one. Below `lg` it takes
 * the list's place, with a Back link to the list that keeps the filter (a visit that keeps the
 * list's state); from `lg` it sits beside it. The messages scroll in their own region with the
 * composer under them, always in view, inside the layout's scrolling pane (08 §6.3).
 *
 * A note replaces the composer when the shop cannot answer: "Chat is paused." while chat is off or
 * after a 503, "This shop can't answer messages while it is suspended." for a suspended shop, and a
 * plain note for any other status (`composerNote`). It is there from the first render, so it never
 * takes the focus; one that replaces a field the member was in does.
 *
 * With chat part C5 the composer has "Add photos" and the strip of a message's photos whenever it
 * shows (`canAttach`); under a note neither does (docs/08 §3.1 "Photos in chat").
 */
const NOTE = {
  paused: 'chat.inbox.paused',
  suspended: 'chat.inbox.suspended',
  not_active: 'chat.inbox.not_active',
} as const

export function InboxThread({
  shopSlug,
  shopStatus,
  chatEnabled,
  filter,
  conversation,
  messages,
  className,
}: {
  shopSlug: string
  shopStatus: string
  chatEnabled: boolean
  filter: InboxFilter
  conversation: ShopConversation
  // The newest page, newest first, as `listShopConversationMessages` answers it.
  messages: { items: ChatMessage[]; next_cursor: string | null }
  className?: string
}) {
  const chat = useInboxThread({ shopSlug, shopStatus, chatEnabled, conversation, messages })
  const field = useRef<HTMLTextAreaElement>(null)
  const heading = useId()
  const photoIdBase = useId()
  const name = conversation.customer.display_name
  const attachable = canAttach({ conversationId: conversation.id, note: chat.note !== null })

  async function send() {
    if (await chat.send()) field.current?.focus()
  }

  return (
    <section aria-labelledby={heading} className={cn('flex min-h-0 min-w-0 flex-col', className)}>
      <div className="flex h-14 shrink-0 items-center gap-1 border-b pr-3 pl-1 lg:pl-4">
        <Link
          route="seller.messages"
          routeParams={{ shopSlug }}
          qs={filter === 'unread' ? { filter } : undefined}
          preserveState
          preserveScroll
          className="hover:bg-muted focus-visible:outline-ring flex size-11 shrink-0 items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 lg:hidden"
        >
          <ArrowLeftIcon aria-hidden="true" className="size-5" />
          <span className="sr-only">{t('chat.inbox.back')}</span>
        </Link>
        <h2 id={heading} className="truncate text-base font-semibold">
          {name}
        </h2>
        {conversation.customer.is_guest ? <GuestTag /> : null}
      </div>
      <MessageList
        messages={chat.messages}
        viewer="shop"
        otherReadAt={chat.customerReadAt}
        label={t('chat.thread.label', { shop: name })}
        names={{ mine: t('chat.thread.you'), theirs: name }}
        appOrigin={window.location.origin}
        earlier={
          chat.hasEarlier ? { state: chat.earlier, onShow: () => void chat.showEarlier() } : null
        }
        onFollow={(href) => router.visit(href)}
      />
      <Composer
        value={chat.draft}
        onChange={chat.setDraft}
        onSend={() => void send()}
        label={t('chat.inbox.composer_label', { name })}
        note={chat.note === null ? null : t(NOTE[chat.note])}
        pending={chat.pending}
        failed={chat.sendFailed}
        retryIn={chat.retryIn}
        inputRef={field}
        photos={
          attachable
            ? photoSlot({ idBase: photoIdBase, photos: chat.photos, sending: chat.pending })
            : null
        }
        gate={chat.photos.gate(chat.draft, chat.pending)}
      />
    </section>
  )
}

// What the thread's place holds while no conversation is open, from `lg` (below it the list alone shows).
export function ThreadPlaceholder({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        'text-muted-foreground flex min-h-0 flex-col items-center justify-center gap-1 p-6 text-center',
        className
      )}
    >
      <p className="text-foreground text-base font-semibold">{t('chat.inbox.pick_heading')}</p>
      <p className="text-sm">{t('chat.inbox.pick_body')}</p>
    </div>
  )
}
