import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { InvariantViolation } from '#exceptions/programming_errors'
import { mediaPublicUrl } from '#config/storefront'
import { takeShopMessagePoint } from '#controllers/support/chat_limits'
import { closedQuery, listRequest, oneOf } from '#controllers/support/cursor'
import { sellerActor } from '#controllers/support/http'
import { markConversationRead } from '#modules/messaging/actions/mark_read'
import { markShopConversationUnread } from '#modules/messaging/actions/mark_shop_unread'
import { sendShopMessage } from '#modules/messaging/actions/send_shop_message'
import { setConversationBlock } from '#modules/messaging/actions/set_conversation_block'
import { setShopChatEmails } from '#modules/messaging/actions/set_shop_chat_emails'
import {
  conversationMessage,
  conversationMessages,
  shopConversations,
} from '#modules/messaging/queries'
import { assertChatOpen } from '#modules/platform/settings'
import { assertShopGate, assertShopPermission } from '#modules/shops/permissions'
import { shopMessageJson, shopMessageWithItemJson } from '#transformers/messaging/message_json'
import { shopConversationJson } from '#transformers/messaging/shop_conversation_json'
import {
  MARK_READ_MEMBERS,
  SEND_MESSAGE_MEMBERS,
  SET_EMAILS_STOPPED_MEMBERS,
  markReadValidator,
  readMessageContent,
  sendMessageValidator,
  setEmailsStoppedValidator,
} from '#validators/messaging/conversation_validators'
import { assertKnownMembers } from '#validators/support/strict_keys'

// `filter` of the list: every conversation, or the unread: a customer message newer than `shop_read_at`, or a mark.
const CONVERSATION_FILTERS = ['all', 'unread'] as const

/*
 * The shop's side of chat (docs/06 §13.8; 07 §4.4, §4.5, §5.2; 01 FR-SHOP-015, 02 J-21; chat part
 * C2). Routes in start/routes/api_v1/seller.ts, named by their operationIds, behind `auth` and
 * `seller_context`, which answers another shop's slug, or a caller who is not the shop's owner or
 * an active member, with the 404 of an unknown one (T-SEC-001). Each takes a point of `api_user`
 * (06 §9.1). Every one checks `shop.messages.reply` first (403 `FORBIDDEN` for a `catalog_editor`
 * and a `viewer`), then its status gate (07 §4.4): `messages_view` on the two reads, on the read
 * mark, on the block, on the mark as unread and on the email switch, the
 * `member` column's rule, so a `suspended` shop still reads its chats,
 * clears the unread dots (a mark changes only the shop's own read state, ruling R10) and blocks,
 * and `messages_reply` on `sendShopMessage`, `active` only (403 `SHOP_NOT_ACTIVE`). On a write the
 * chat switch comes next, read uncached (503 `PROVIDER_UNAVAILABLE`, "Chat is paused."), then the
 * query string and the body (400, 422), on `sendShopMessage` the member's limits on messages (429,
 * chat part C6, `takeShopMessagePoint`), then the conversation in the shop's scope (404); a refused
 * call writes nothing and sends no signal. The reads check no switch, so the shop reads what was
 * written while chat is paused.
 *
 * What the shop sees (07 §5.2 rules 3 and 5): the customer as `customer.display_name` ("Ram T.",
 * or the name a guest typed, as typed) with `customer.is_guest`, and never their email, user ID,
 * phone, address or other orders, nor a guest's browser or whether their email is verified, and no
 * answer or signal carries the user ID of a member, which `shopMessageJson` and the signals leave
 * out. A message of the customer's side says whether it was written as a guest (`written_as_guest`):
 * without an author in a conversation that has an account, so before a guest's chat moved into
 * one. An order card links `/seller/{shopSlug}/orders/{shopOrderNumber}`, with the shop's current
 * slug.
 *
 * Every conversation ID is first found with `shop_id` in the query itself, from the seller
 * context and never from input: `conversationMessages`, `sendShopMessage`,
 * `markConversationRead` and `setConversationBlock` each do it in their own read, so a message of
 * another shop's conversation never reaches a write. Another shop's conversation answers 404 with
 * the body of an unknown ID on every operation that names one.
 *
 * - `listShopConversations`: the shop's conversations, newest message first, 20 a page, with
 *   `filter` `all` (the default) or `unread`. Each is a `ShopConversation`, with the item card read
 *   live. The parameter list is closed: any other parameter or value, a `limit` outside 1 to 100
 *   and a cursor another list or other filters made are 400 `INVALID_QUERY_PARAMETER`.
 * - `listShopConversationMessages`: one conversation's messages and cards, newest first, 30 a
 *   page, a cursor leading to older ones. Each is a `ShopConversationMessage`.
 * - `sendShopMessage`: `{ client_message_id, body?, photo_ids? }`, a text, 1 to 5 photos of the
 *   shop's side or both (chat part C5, `readMessageContent`); 201 `{ data: message }`, a
 *   `ShopConversationMessage` whose `written_as_guest` is false, with its photos at the shop's own
 *   addresses, or 200 with the first message for a `client_message_id` the conversation already
 *   holds, which writes and sends nothing else and looks at no photo. A photo that cannot be sent
 *   is 422 `photo_unavailable` on its `photo_ids.<index>`, every failing index in request order,
 *   with nothing written. A chat that either side has blocked is 403 `CHAT_BLOCKED` with
 *   `blocked_by`, after a repeat and before the photos (chat part C6). Not ⚷ (06 §7.7).
 * - `markShopConversationRead`: `{ last_message_id }`; 204. Any member's mark is the shop's, and
 *   it only moves forward. A message of another conversation is 422 on `last_message_id`.
 * - `blockShopConversation`, `unblockShopConversation` (chat part C6, proposed): no body, or `{}`;
 *   204, a repeat too. The block is of this one conversation and any member's is the shop's. The
 *   answer does not say whom it follows, and nothing here names the customer's other chats, where a
 *   write of theirs is refused as well.
 * - `markShopConversationUnread` (chat part C6, proposed): no body, or `{}`; 204, a repeat too. The
 *   chat is unread for every member until the next read mark or message of the shop, and the
 *   customer is not told.
 * - `setShopChatEmails` (chat part C6, proposed): `{ stopped }`; 200 `{ data: { stopped } }`. It
 *   names no conversation: every chat email of this shop stops or starts, and a change is audited
 *   with the member.
 */
export default class ShopConversationsController {
  // listShopConversations
  async listShopConversations(ctx: HttpContext) {
    assertShopPermission(ctx.shop, 'shop.messages.reply')
    assertShopGate(ctx.shop, 'messages_view')
    const filter = oneOf(ctx, 'filter', CONVERSATION_FILTERS, 'all') ?? 'all'
    const list = listRequest(ctx, {
      sort: 'last_message_desc',
      keyKind: 'timestamp',
      parameters: ['filter'],
      filters: { filter },
      defaultLimit: 20,
    })
    const page = await shopConversations({
      shopId: ctx.shop.id,
      unreadOnly: filter === 'unread',
      limit: list.limit,
      seek: list.seek,
    })
    return {
      data: page.items.map((row) => shopConversationJson(row, ctx.shop.slug, mediaPublicUrl)),
      meta: list.meta(page.last),
    }
  }

  // listShopConversationMessages
  async listShopConversationMessages(ctx: HttpContext) {
    assertShopPermission(ctx.shop, 'shop.messages.reply')
    assertShopGate(ctx.shop, 'messages_view')
    const conversationId: string = ctx.params.conversationId
    const list = listRequest(ctx, {
      sort: 'created_desc',
      keyKind: 'timestamp',
      parameters: [],
      filters: { conversation_id: conversationId.toLowerCase() },
      defaultLimit: 30,
    })
    const page = await conversationMessages({ shopId: ctx.shop.id }, conversationId, {
      limit: list.limit,
      seek: list.seek,
    })
    if (!page) throw new DomainError('NOT_FOUND')
    const reader = { side: 'shop', shopSlug: ctx.shop.slug } as const
    return {
      data: page.items.map((row) => shopMessageWithItemJson(row, reader, mediaPublicUrl)),
      meta: list.meta(page.last),
    }
  }

  // sendShopMessage
  async sendShopMessage(ctx: HttpContext) {
    assertShopPermission(ctx.shop, 'shop.messages.reply')
    assertShopGate(ctx.shop, 'messages_reply')
    await assertChatOpen()
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), SEND_MESSAGE_MEMBERS)
    const input = await ctx.request.validateUsing(sendMessageValidator)
    const content = readMessageContent(input)
    const authorUserId = ctx.auth.getUserOrFail().id
    await takeShopMessagePoint(authorUserId)

    const conversationId: string = ctx.params.conversationId
    const result = await sendShopMessage({
      shopId: ctx.shop.id,
      authorUserId,
      conversationId,
      clientMessageId: input.client_message_id,
      body: content.body,
      photoIds: content.photoIds,
      requestId: ctx.request.id() ?? null,
    })
    const message = await conversationMessage(
      { shopId: ctx.shop.id },
      conversationId,
      result.messageId
    )
    if (!message) throw new InvariantViolation('the message just written was not found')
    if (result.created) ctx.response.status(201)
    // The shop's own message, which nobody wrote as a guest.
    return { data: shopMessageJson(message, null, false, ctx.shop.slug) }
  }

  // markShopConversationRead
  async markShopConversationRead(ctx: HttpContext) {
    assertShopPermission(ctx.shop, 'shop.messages.reply')
    assertShopGate(ctx.shop, 'messages_view')
    await assertChatOpen()
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), MARK_READ_MEMBERS)
    const input = await ctx.request.validateUsing(markReadValidator)

    await markConversationRead({
      scope: { shopId: ctx.shop.id },
      conversationId: ctx.params.conversationId,
      lastMessageId: input.last_message_id,
    })
    return ctx.response.noContent()
  }

  // markShopConversationUnread
  async markShopConversationUnread(ctx: HttpContext) {
    assertShopPermission(ctx.shop, 'shop.messages.reply')
    assertShopGate(ctx.shop, 'messages_view')
    await assertChatOpen()
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), [])

    await markShopConversationUnread({
      shopId: ctx.shop.id,
      conversationId: ctx.params.conversationId,
    })
    return ctx.response.noContent()
  }

  // setShopChatEmails
  async setShopChatEmails(ctx: HttpContext) {
    assertShopPermission(ctx.shop, 'shop.messages.reply')
    assertShopGate(ctx.shop, 'messages_view')
    await assertChatOpen()
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), SET_EMAILS_STOPPED_MEMBERS)
    const input = await ctx.request.validateUsing(setEmailsStoppedValidator)

    return {
      data: await setShopChatEmails(
        { shopId: ctx.shop.id, stopped: input.stopped },
        { actor: sellerActor(ctx) }
      ),
    }
  }

  // blockShopConversation
  async blockShopConversation(ctx: HttpContext) {
    return this.setBlock(ctx, true)
  }

  // unblockShopConversation
  async unblockShopConversation(ctx: HttpContext) {
    return this.setBlock(ctx, false)
  }

  // The two are one call but for the last word: the same checks, in the same order.
  private async setBlock(ctx: HttpContext, blocked: boolean) {
    assertShopPermission(ctx.shop, 'shop.messages.reply')
    assertShopGate(ctx.shop, 'messages_view')
    await assertChatOpen()
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), [])

    await setConversationBlock({
      scope: { shopId: ctx.shop.id },
      conversationId: ctx.params.conversationId,
      blocked,
    })
    return ctx.response.noContent()
  }
}
