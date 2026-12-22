import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { mediaPublicUrl } from '#config/storefront'
import {
  cursorAfter,
  listRequest,
  oneOf,
  pathWithoutRefused,
  type ListRequest,
} from '#controllers/support/cursor'
import {
  conversationMessages,
  shopChatEmailsStopped,
  shopConversation,
  shopConversations,
} from '#modules/messaging/queries'
import { chatEnabled } from '#modules/platform/settings'
import { assertShopGate, assertShopPermission } from '#modules/shops/permissions'
import { shopMessageWithItemJson } from '#transformers/messaging/message_json'
import { shopConversationJson } from '#transformers/messaging/shop_conversation_json'

// `filter` of the list, as `listShopConversations` takes it.
const CONVERSATION_FILTERS = ['all', 'unread'] as const

/*
 * The seller's Messages page, `/seller/{shopSlug}/messages[/{conversationId}]` (docs/08 §2.5
 * `seller/messages`, §3.1 "Chat", §4.3 `InboxList`, `InboxThread`; docs/07 §4.5 "Page routes", §5.2;
 * docs/09 §3.9; 02 J-21; chat part C2), behind `auth` then `seller_context` (start/routes/
 * seller.ts), rendered in the browser in the seller layout with encrypted history (config/
 * inertia.ts, docs/07 §3.11), never stored (`private, no-store`): its props hold the customers'
 * messages. GET only (ADR-0004); answering and the read marks are JSON writes from the page.
 *
 * `index` is gated as the operations that serve it (docs/07 §4.5): `shop.messages.reply`, so a
 * `catalog_editor` and a `viewer` get the 403 of the order pages, and the `messages_view` gate, so a
 * `suspended` shop still reads and a `closed` one is the same 403. No chat switch closes it, as none
 * closes the reads: with `chat_enabled` off the page still opens by its URL and reads, and the page
 * itself says "Chat is paused." in place of its composer.
 *
 * The props are what the operations answer, with the same queries and transformers (06 §2.1;
 * docs/09 §3.9), so a prop and an answer cannot drift:
 * - `filter` and `conversations` and `next_cursor`: one cursor page of `listShopConversations`, newest
 *   message first, 20 a page (the filter, `cursor` and `limit` read from the URL with the
 *   operation's own names, so a cursor of one works on the other, 08 §7.2). A parameter the list
 *   refuses is dropped by a redirect to the same page without it.
 * - with a conversation ID: `conversation`, that conversation's own `ShopConversation` row, read
 *   in the shop's scope through `messaging`'s `queries.ts`, so its name and "Seen" never depend on
 *   the list, which misses a conversation past its first page or one read under Unread; and
 *   `messages`, its newest 30 messages and cards (`items`, newest first, and `next_cursor`), as
 *   `listShopConversationMessages` answers them. Another shop's conversation and an unknown ID are
 *   the 404 page of a missing one with no data in its props (T-SEC-001); a segment that is not a
 *   UUID never reaches this controller (the route's matcher), so it is the router's 404 page.
 *   Without an ID both are null.
 * - `emails_stopped` (chat part C6): whether the shop's chat emails are stopped, with or without an
 *   ID, read by the resolved shop's ID. While chat is off (`chatEnabled`, the cache that the shared
 *   `chat` prop reads too) it is false and nothing is read, since the page's line about the emails
 *   shows only while chat is on.
 * No prop holds the customer's email, user ID, phone, address or other orders, nor a guest's
 * browser or verified email, nor a member's user ID (07 §5.2 rules 3 and 5): `shopConversationJson`
 * and `shopMessageJson` carry none of them, and a guest is the name they typed with `is_guest` true.
 */
export default class MessagesController {
  async index(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    assertShopPermission(ctx.shop, 'shop.messages.reply')
    assertShopGate(ctx.shop, 'messages_view')

    let filter: (typeof CONVERSATION_FILTERS)[number]
    let list: ListRequest
    try {
      filter = oneOf(ctx, 'filter', CONVERSATION_FILTERS, 'all') ?? 'all'
      list = listRequest(ctx, {
        sort: 'last_message_desc',
        keyKind: 'timestamp',
        parameters: ['filter'],
        filters: { filter },
        defaultLimit: 20,
      })
    } catch (error) {
      const path = pathWithoutRefused(ctx, error)
      if (path === null) throw error
      return ctx.response.redirect().toPath(path)
    }

    // The open conversation first, so another shop's ID is the 404 page before anything else is read.
    const conversationId =
      typeof ctx.params.conversationId === 'string' ? ctx.params.conversationId.toLowerCase() : null
    const open = conversationId === null ? null : await openConversation(ctx, conversationId)

    const page = await shopConversations({
      shopId: ctx.shop.id,
      unreadOnly: filter === 'unread',
      limit: list.limit,
      seek: list.seek,
    })
    return ctx.inertia.render('seller/messages', {
      filter,
      conversations: page.items.map((row) =>
        shopConversationJson(row, ctx.shop.slug, mediaPublicUrl)
      ),
      next_cursor: list.meta(page.last).next_cursor,
      conversation: open?.conversation ?? null,
      messages: open?.messages ?? null,
      emails_stopped: (await chatEnabled()) && (await shopChatEmailsStopped(ctx.shop.id)),
    })
  }
}

// The open conversation's own row and its newest messages, in the shop's scope, or the 404 of a missing one.
async function openConversation(ctx: HttpContext, conversationId: string) {
  const row = await shopConversation(ctx.shop.id, conversationId)
  const thread = row
    ? await conversationMessages({ shopId: ctx.shop.id }, conversationId, { limit: 30, seek: null })
    : null
  if (!row || !thread) throw new DomainError('NOT_FOUND')
  const reader = { side: 'shop', shopSlug: ctx.shop.slug } as const
  return {
    conversation: shopConversationJson(row, ctx.shop.slug, mediaPublicUrl),
    messages: {
      items: thread.items.map((item) => shopMessageWithItemJson(item, reader, mediaPublicUrl)),
      next_cursor: cursorAfter(
        { sort: 'created_desc', filters: { conversation_id: conversationId } },
        thread.last
      ),
    },
  }
}
