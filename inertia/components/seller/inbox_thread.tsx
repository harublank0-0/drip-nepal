import { useEffect, useId, useRef, useState } from 'react'
import { router } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { ArrowLeftIcon } from 'lucide-react'
import { nameBeforeStop, shopMenu, type ShopMenuItem } from '@shared/ui/chat_block'
import { canAttach } from '@shared/ui/chat_photos'
import type { ChatMessage } from '@shared/ui/chat_thread'
import type { InboxFilter, ShopConversation } from '@shared/ui/inbox'
import { useInboxMenu } from '~/hooks/use_inbox_menu'
import { useInboxThread } from '~/hooks/use_inbox_thread'
import { announce } from '~/lib/announce'
import { t } from '~/lib/chat_text'
import { cn } from '~/lib/utils'
import { UnblockButton } from '~/components/chat/block_note'
import { ChatMenu } from '~/components/chat/chat_menu'
import { Composer } from '~/components/chat/composer'
import { FailureAlert } from '~/components/chat/failure_alert'
import { MessageList } from '~/components/chat/message_list'
import { composerPhotos } from '~/components/chat/photo_attachments'
import { ConfirmDialog } from '~/components/common/confirm_dialog'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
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
 *
 * With chat part C6 the header ends in the ⋮ menu (`ChatMenu`; docs/08 §3.1 "The ⋮ menu, blocks and
 * emails in chat"), absent only under "Chat is paused.": "Mark as unread", then "Block", which a
 * tier-1 dialog confirms, or "Unblock", which asks nothing. The calls are `useInboxMenu`. While a
 * block stands its note takes the composer's place, the shop's own first and with its "Unblock"
 * button. What a call was refused for stands above the composer or the note, or in the dialog while
 * that is open.
 *
 * The focus: the menu keeps it on its button, and the dialog gives it back there, or to the note when
 * the button has gone. When the button that had the focus goes, "Unblock" in the note or the ⋮ button,
 * the message field takes it, or the note that stands now.
 */
const NOTE = {
  paused: 'chat.inbox.paused',
  suspended: 'chat.inbox.suspended',
  not_active: 'chat.inbox.not_active',
  own_block: 'chat.inbox.own_block',
  other_block: 'chat.inbox.other_block',
} as const

const ITEM: Record<ShopMenuItem, () => string> = {
  mark_unread: () => t('chat.inbox.mark_unread'),
  block: () => t('chat.inbox.block'),
  unblock: () => t('chat.block.unblock'),
}

// The message field where it shows, else the note in its place.
function focusFoot(field: HTMLElement | null, foot: HTMLElement | null) {
  const target = field ?? foot?.querySelector<HTMLElement>('[role="status"]')
  target?.focus()
}

export function InboxThread({
  shopSlug,
  shopStatus,
  chatEnabled,
  filter,
  conversation,
  messages,
  onMarkedUnread,
  className,
}: {
  shopSlug: string
  shopStatus: string
  chatEnabled: boolean
  filter: InboxFilter
  conversation: ShopConversation
  // The newest page, newest first, as `listShopConversationMessages` answers it.
  messages: { items: ChatMessage[]; next_cursor: string | null }
  // "Mark as unread" was answered: the list shows it before the visit to it has ended.
  onMarkedUnread: () => void
  className?: string
}) {
  const chat = useInboxThread({ shopSlug, shopStatus, chatEnabled, conversation, messages })
  const field = useRef<HTMLTextAreaElement>(null)
  const heading = useId()
  const photoIdBase = useId()
  const name = conversation.customer.display_name
  const attachable = canAttach({ conversationId: conversation.id, note: chat.note !== null })

  const menu = useInboxMenu({
    shopSlug,
    conversationId: conversation.id,
    filter,
    marks: chat.marks,
    onBlock: chat.changeBlocks,
    onPaused: chat.pause,
    onMarkedUnread,
  })
  const [asking, setAsking] = useState(false)
  // The dialog goes with the menu, and does not come back with it.
  if (asking && chat.note === 'paused') setAsking(false)

  const options = useRef<HTMLButtonElement>(null)
  // The composer or the note, with what stands above it.
  const foot = useRef<HTMLDivElement>(null)
  // The ⋮ button or the part of the foot that has the focus, or had it when it left the page.
  const focused = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const had = focused.current
    if (had === null || had.isConnected) return
    focused.current = null
    const active = document.activeElement
    if (active === null || active === document.body) {
      focusFoot(field.current, foot.current)
    }
  }, [chat.note])

  async function send() {
    if (await chat.send()) field.current?.focus()
  }

  function ask(open: boolean) {
    menu.clearFailure()
    setAsking(open)
  }

  async function block() {
    if (await menu.block()) setAsking(false)
  }

  async function unblock() {
    if (await menu.unblock()) announce(t('chat.inbox.unblocked', { name: nameBeforeStop(name) }))
  }

  const press: Record<ShopMenuItem, () => void> = {
    mark_unread: () => void menu.markUnread(),
    block: () => ask(true),
    unblock: () => void unblock(),
  }
  const items = shopMenu({ paused: chat.note === 'paused', ownBlock: chat.ownBlock })

  return (
    <section
      aria-labelledby={heading}
      onFocus={(event) => {
        const part = event.target
        const ours = part === options.current || foot.current?.contains(part)
        focused.current = ours ? part : null
      }}
      onBlur={(event) => {
        // Taken off the page it still counts as having the focus; left by the member it does not.
        const left = event.target
        queueMicrotask(() => {
          if (left.isConnected && focused.current === left && document.activeElement !== left) {
            focused.current = null
          }
        })
      }}
      className={cn('flex min-h-0 min-w-0 flex-col', className)}
    >
      <div className="flex h-14 shrink-0 items-center gap-1 border-b pr-1 pl-1 lg:pl-4">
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
        <div className="ml-auto flex shrink-0">
          <ChatMenu
            items={items.map((item) => ({ key: item, label: ITEM[item](), onSelect: press[item] }))}
            disabled={menu.waiting}
            buttonRef={options}
          />
        </div>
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
      <div ref={foot} className="shrink-0">
        {!asking && (menu.failed || menu.retryIn > 0) ? (
          <div className="border-t px-4 py-3">
            {menu.failed ? <FailureAlert message={t('chat.code.failed')} /> : null}
            <RateLimitNotice seconds={menu.retryIn} />
          </div>
        ) : null}
        <Composer
          value={chat.draft}
          onChange={chat.setDraft}
          onSend={() => void send()}
          label={t('chat.inbox.composer_label', { name })}
          note={
            chat.note === null
              ? null
              : t(NOTE[chat.note], {
                  name: chat.note === 'own_block' ? nameBeforeStop(name) : name,
                })
          }
          noteExtra={
            chat.note === 'own_block' ? (
              <UnblockButton
                pending={menu.running === 'unblock'}
                disabled={menu.waiting}
                onPress={() => {
                  // Safari gives a pressed button no focus: with it, the field or the next note takes over.
                  foot.current?.querySelector('button')?.focus()
                  void unblock()
                }}
              />
            ) : null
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
      <ConfirmDialog
        open={asking}
        onOpenChange={ask}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (options.current !== null) options.current.focus()
          else focusFoot(field.current, foot.current)
        }}
        title={t('chat.inbox.block_title', { name })}
        consequence={t('chat.inbox.block_body')}
        confirmLabel={t('chat.inbox.block')}
        pendingLabel={t('chat.inbox.blocking')}
        destructive={false}
        pending={menu.running === 'block'}
        retryIn={menu.retryIn}
        onConfirm={() => void block()}
      >
        {menu.failed ? <FailureAlert message={t('chat.code.failed')} /> : null}
      </ConfirmDialog>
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
