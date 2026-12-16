import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { InvariantViolation } from '#exceptions/programming_errors'
import { mediaPublicUrl } from '#config/storefront'
import { closedQuery, invalidParameter, listRequest, textFilter } from '#controllers/support/cursor'
import { markConversationRead } from '#modules/messaging/actions/mark_read'
import { sendMessage } from '#modules/messaging/actions/send_message'
import { startConversation } from '#modules/messaging/actions/start_conversation'
import {
  conversationMessage,
  conversationMessages,
  myConversations,
} from '#modules/messaging/queries'
import { assertChatOpen } from '#modules/platform/settings'
import { customerConversationJson } from '#transformers/messaging/customer_conversation_json'
import { itemCardJson } from '#transformers/messaging/item_card_json'
import { messageJson } from '#transformers/messaging/message_json'
import {
  MARK_READ_MEMBERS,
  SEND_MESSAGE_MEMBERS,
  START_CONVERSATION_MEMBERS,
  markReadValidator,
  sendMessageValidator,
  startConversationValidator,
  startItem,
  startItemMembers,
} from '#validators/messaging/conversation_validators'
import { assertKnownMembers, assertKnownObjectMembers } from '#validators/support/strict_keys'

// A shop's slug as a filter, in any case (the openapi `shop_slug` pattern); a well-formed slug of no shop matches nothing.
const SHOP_SLUG_FILTER = /^[A-Za-z0-9-]{3,40}$/

/*
 * The customer's side of chat (docs/06 §13.8; 01 FR-SHOP-015, 02 J-21; chat part C2), in a route
 * group without `auth` (start/routes/api_v1/customer.ts): without a signed-in user each call
 * answers 401 `UNAUTHENTICATED` from here, so chat part C3 can admit guests on the same paths.
 * Every call takes a point of `api_user` from the API limits middleware when a user is signed in
 * (06 §9.1). The order of checks of 06 §13.8 on a write: the signed-in user (401); the chat
 * switch, read uncached (503 `PROVIDER_UNAVAILABLE`, "Chat is paused."); the query string and
 * the body (422); then the action's own: the shop by its slug, in any status, or the
 * conversation in the caller's scope (404); a retry; then for `startConversation` the shop's
 * status (404) and the item (422, 404), and for `sendMessage` the conversation's shop (403
 * `SHOP_NOT_ACTIVE`). A refused call writes nothing and sends no signal.
 *
 * Neither write is ⚷ (06 §7.7): a `client_message_id` that the conversation already holds answers
 * 200 with the first message and writes and sends nothing else, before the shop's status or the
 * item is checked, so a retry answers as its first call did. No answer carries the author's
 * user: a message is `messageJson`.
 *
 * - `startConversation`: 201 `{ data: { conversation_id, message } }` for a new conversation,
 *   200 for the customer's newest one with the shop, reused. The message is the one just written,
 *   or, for a repeat, the first.
 * - `sendMessage`: 201 `{ data: message }`, or 200 with the first message for a repeat.
 *
 * The reads check neither the chat switch nor the shop's status (06 §13.8), so a customer reads
 * what was written while chat is paused and after the shop is suspended or closed. Each
 * conversation is found with `customer_user_id` in the query itself, and another customer's
 * answers 404 with the body of an unknown ID (T-SEC-006). Both lists are cursor lists (06 §6.2):
 * a query parameter outside the closed list, a `limit` outside 1 to 100 and a cursor another list
 * or other filters made are 400 `INVALID_QUERY_PARAMETER`.
 *
 * - `listMyConversations`: the caller's conversations, newest message first, 20 a page, with
 *   `shop_slug` keeping one shop's (the chat window opens the customer's newest conversation with
 *   a shop through it); a malformed slug is 400, a well-formed one of no shop gives an empty list.
 *   Each is a `CustomerConversation`, with the item card read live.
 * - `listConversationMessages`: one conversation's messages and cards, newest first, 30 a page, a
 *   cursor leading to older ones. Each is a `ConversationMessage`; an order card links the
 *   customer's `/account/orders/{orderNumber}`.
 * - `markConversationRead`: the body is `{ last_message_id }`; 204. The order of checks is the
 *   writes' (06 §13.8): the user (401), the chat switch (503), the body (422), then the action's
 *   own: the conversation in the customer's scope (404) and the message, which must belong to it
 *   (422). It is never refused because of the shop's status (ruling R10).
 */
export default class ConversationsController {
  async startConversation(ctx: HttpContext) {
    const user = ctx.auth.user
    if (!user) throw new DomainError('UNAUTHENTICATED', { detail: 'Please log in to continue.' })
    await assertChatOpen()
    closedQuery(ctx, [])
    const body = ctx.request.body()
    assertKnownMembers(body, START_CONVERSATION_MEMBERS)
    assertKnownObjectMembers(body, 'item', startItemMembers(body))
    const input = await ctx.request.validateUsing(startConversationValidator)
    const item = startItem(input.entry_point, input.item)

    const result = await startConversation({
      userId: user.id,
      shopSlug: input.shop_slug,
      entryPoint: input.entry_point,
      item,
      clientMessageId: input.client_message_id,
      body: input.body,
    })
    const message = await conversationMessage(
      { customerUserId: user.id },
      result.conversationId,
      result.messageId
    )
    if (!message) throw new InvariantViolation('the message just written was not found')
    if (result.created) ctx.response.status(201)
    return { data: { conversation_id: result.conversationId, message: messageJson(message) } }
  }

  async sendMessage(ctx: HttpContext) {
    const user = ctx.auth.user
    if (!user) throw new DomainError('UNAUTHENTICATED', { detail: 'Please log in to continue.' })
    await assertChatOpen()
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), SEND_MESSAGE_MEMBERS)
    const input = await ctx.request.validateUsing(sendMessageValidator)

    const conversationId: string = ctx.params.conversationId
    const result = await sendMessage({
      userId: user.id,
      conversationId,
      clientMessageId: input.client_message_id,
      body: input.body,
    })
    const message = await conversationMessage(
      { customerUserId: user.id },
      conversationId,
      result.messageId
    )
    if (!message) throw new InvariantViolation('the message just written was not found')
    if (result.created) ctx.response.status(201)
    return { data: messageJson(message) }
  }

  async listMyConversations(ctx: HttpContext) {
    const user = ctx.auth.user
    if (!user) throw new DomainError('UNAUTHENTICATED', { detail: 'Please log in to continue.' })
    const shopSlug = textFilter(ctx, 'shop_slug', 40)
    if (shopSlug !== undefined && !SHOP_SLUG_FILTER.test(shopSlug)) {
      throw invalidParameter(
        'shop_slug',
        'Send a shop slug of 3 to 40 letters, digits and hyphens.'
      )
    }
    const list = listRequest(ctx, {
      sort: 'last_message_desc',
      keyKind: 'timestamp',
      parameters: ['shop_slug'],
      filters: { shop_slug: shopSlug?.toLowerCase() },
      defaultLimit: 20,
    })
    const page = await myConversations({
      customerUserId: user.id,
      shopSlug,
      limit: list.limit,
      seek: list.seek,
    })
    return {
      data: page.items.map((row) => customerConversationJson(row, mediaPublicUrl)),
      meta: list.meta(page.last),
    }
  }

  async listConversationMessages(ctx: HttpContext) {
    const user = ctx.auth.user
    if (!user) throw new DomainError('UNAUTHENTICATED', { detail: 'Please log in to continue.' })
    const conversationId: string = ctx.params.conversationId
    const list = listRequest(ctx, {
      sort: 'created_desc',
      keyKind: 'timestamp',
      parameters: [],
      filters: { conversation_id: conversationId.toLowerCase() },
      defaultLimit: 30,
    })
    const page = await conversationMessages({ customerUserId: user.id }, conversationId, {
      limit: list.limit,
      seek: list.seek,
    })
    if (!page) throw new DomainError('NOT_FOUND')
    return {
      data: page.items.map((row) =>
        messageJson(
          row,
          row.item ? itemCardJson(row.item, { side: 'customer' }, mediaPublicUrl) : null
        )
      ),
      meta: list.meta(page.last),
    }
  }

  async markConversationRead(ctx: HttpContext) {
    const user = ctx.auth.user
    if (!user) throw new DomainError('UNAUTHENTICATED', { detail: 'Please log in to continue.' })
    await assertChatOpen()
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), MARK_READ_MEMBERS)
    const input = await ctx.request.validateUsing(markReadValidator)

    await markConversationRead({
      scope: { customerUserId: user.id },
      conversationId: ctx.params.conversationId,
      lastMessageId: input.last_message_id,
    })
    return ctx.response.noContent()
  }
}
