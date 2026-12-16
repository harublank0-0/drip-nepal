import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { InvariantViolation } from '#exceptions/programming_errors'
import { closedQuery } from '#controllers/support/cursor'
import { sendMessage } from '#modules/messaging/actions/send_message'
import { startConversation } from '#modules/messaging/actions/start_conversation'
import { conversationMessage } from '#modules/messaging/queries'
import { assertChatOpen } from '#modules/platform/settings'
import { messageJson } from '#transformers/messaging/message_json'
import {
  SEND_MESSAGE_MEMBERS,
  START_CONVERSATION_MEMBERS,
  sendMessageValidator,
  startConversationValidator,
  startItem,
  startItemMembers,
} from '#validators/messaging/conversation_validators'
import { assertKnownMembers, assertKnownObjectMembers } from '#validators/support/strict_keys'

/*
 * The customer's side of chat (docs/06 §13.8; 01 FR-SHOP-015, 02 J-21; chat part C2), in a route
 * group without `auth` (start/routes/api_v1/customer.ts): without a signed-in user each call
 * answers 401 `UNAUTHENTICATED` from here, so chat part C3 can admit guests on the same paths.
 * Every call takes a point of `api_user` from the API limits middleware when a user is signed in
 * (06 §9.1). The order of checks of 06 §13.8 on a write: the signed-in user (401); the chat
 * switch, read uncached (503 `PROVIDER_UNAVAILABLE`, "Chat is paused."); the query string and
 * the body (422); then the action's own: the shop or the conversation in the caller's scope
 * (404), and for `sendMessage` the conversation's shop (403 `SHOP_NOT_ACTIVE`). A refused call
 * writes nothing and sends no signal.
 *
 * Neither write is ⚷ (06 §7.7): a `client_message_id` that the conversation already holds answers
 * 200 with the first message and writes and sends nothing else. No answer carries the author's
 * user: a message is `messageJson`.
 *
 * - `startConversation`: 201 `{ data: { conversation_id, message } }` for a new conversation,
 *   200 for the customer's newest one with the shop, reused. The message is the one just written,
 *   or, for a repeat, the first.
 * - `sendMessage`: 201 `{ data: message }`, or 200 with the first message for a repeat.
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
}
