import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { InvariantViolation } from '#exceptions/programming_errors'
import { mediaPublicUrl } from '#config/storefront'
import {
  admitChatCaller,
  chatCardReader,
  chatCustomerOf,
  clearChatCookie,
  freshCookieThen401,
  heldChatTokenHash,
  renewChatCookie,
  sessionOrderNumbers,
  setChatCookie,
} from '#controllers/support/chat_customer'
import { takeCustomerMessagePoint } from '#controllers/support/chat_limits'
import { closedQuery, invalidParameter, listRequest, textFilter } from '#controllers/support/cursor'
import { forgetChatVisitor } from '#modules/messaging/actions/forget_chat_visitor'
import { markConversationRead } from '#modules/messaging/actions/mark_read'
import { sendMessage } from '#modules/messaging/actions/send_message'
import { setConversationBlock } from '#modules/messaging/actions/set_conversation_block'
import { setConversationEmails } from '#modules/messaging/actions/set_conversation_emails'
import {
  startConversation,
  type StartConversationCommand,
} from '#modules/messaging/actions/start_conversation'
import { chatTokenHash, conversationMessages, myConversations } from '#modules/messaging/queries'
import { clientNetwork } from '#modules/platform/rate_limits'
import { assertChatOpen, chatEnabled } from '#modules/platform/settings'
import { customerConversationJson } from '#transformers/messaging/customer_conversation_json'
import { itemCardJson } from '#transformers/messaging/item_card_json'
import { messageJson } from '#transformers/messaging/message_json'
import {
  MARK_READ_MEMBERS,
  SEND_MESSAGE_MEMBERS,
  SET_EMAILS_STOPPED_MEMBERS,
  START_CONVERSATION_MEMBERS,
  START_GUEST_MEMBERS,
  assertNoGuest,
  guestSent,
  markReadValidator,
  readMessageContent,
  sendMessageValidator,
  setEmailsStoppedValidator,
  startConversationGuestValidator,
  startConversationValidator,
  startItem,
  startItemMembers,
} from '#validators/messaging/conversation_validators'
import { assertKnownMembers, assertKnownObjectMembers } from '#validators/support/strict_keys'

// A shop's slug as a filter, in any case (the openapi `shop_slug` pattern); a well-formed slug of no shop matches nothing.
const SHOP_SLUG_FILTER = /^[A-Za-z0-9-]{3,40}$/

/*
 * The customer's side of chat (docs/06 §13.8; 01 FR-SHOP-015, 02 J-21; chat part C2), in a route
 * group without `auth` (start/routes/api_v1/customer.ts), so guests use the same paths (chat part
 * C3). The caller is a `ChatCustomer`: the signed-in user, whatever cookie the browser holds, or
 * with no user the guest browser that the `dn_chat` cookie names (`admitChatCaller`); with neither,
 * each call answers 401 `UNAUTHENTICATED` from here. A signed-in user takes a point of `api_user`
 * from the API limits middleware (06 §9.1), and a guest one of `chat_guest`, or of `chat_guest_ip`
 * when no known browser is named, first thing here (429 `RATE_LIMITED`). The order of checks of 06
 * §13.8 on a write: the caller, its limit (429), then the 401, which a start that sends `guest`
 * moves behind the chat switch (below); the chat switch, read uncached (503 `PROVIDER_UNAVAILABLE`,
 * "Chat is paused."); the query string (400) and the body (422); on the two message writes the
 * limits on messages (429, chat part C6, `takeCustomerMessagePoint`), before anything the request
 * names is looked up; then the action's own, which for a guest's write into a conversation it
 * reaches begins with that conversation's own limit (429, `chat_message_chat`): the shop by
 * its slug, in any status, or the conversation in the caller's scope (404); a retry; then for
 * `startConversation` the shop's status (404), the item (422, 404), for a start that would create a
 * conversation its guest's contact (422 `required` on `guest`) and then the photos (chat part C5:
 * every photo is refused, 422 `photo_unavailable`, since the first message is text only), for a
 * guest with `guest` and no conversation to reuse the two start limits, or for a signed-in user
 * with none the one of an account (429), taken before the
 * transaction, and, in it, a block and then the photos of a start that reuses the conversation, as
 * `sendMessage`'s are checked; and for `sendMessage` the conversation's shop (403
 * `SHOP_NOT_ACTIVE`), a block (403 `CHAT_BLOCKED` with `blocked_by`, chat part C6) and then the
 * photos (422 `photo_unavailable` on each failing `photo_ids.<index>`, with the text not written
 * and no chat taken over). A refused call writes nothing and sends no signal. A guest's write that
 * succeeds renews the `dn_chat` cookie and moves the browser's `last_seen_at`, at most once a day
 * (`renewChatCookie`, 07 §3.2); a refused one and a read renew nothing.
 *
 * Neither write is ⚷ (06 §7.7): a `client_message_id` that the conversation already holds answers
 * 200 with the first message and writes and sends nothing else, before the shop's status or the
 * item is checked, so a retry answers as its first call did. No answer carries the author's
 * user: a message is `messageJson`.
 *
 * - `startConversation`: 201 `{ data: { conversation_id, message } }` for a new conversation,
 *   200 for the customer's newest one with the shop, reused. The message is the one just written,
 *   or, for a repeat, the first, as the action read it. A guest sends `guest` (`{ name, email,
 *   age_confirmed }`), which a signed-in user may not (422 `not_allowed`), and is let through
 *   whenever it is not null, so a browser that holds a well-formed cookie that no row names yet
 *   can start a conversation, which makes its row, while one that sends none is 401, before the
 *   chat switch and the body. A start with `guest` from a browser with no well-formed cookie is
 *   401 too, but behind the chat switch, and with a fresh token cookie: nothing is written, and
 *   the client sends the same start once more, with the cookie (07 §3.2). The guest's cookie is
 *   renewed once the start has answered, and never for a refusal. The order cards of a guest's
 *   start and read are checked and linked against the order numbers of its session
 *   (`sessionOrderNumbers`).
 * - `sendMessage`: `{ client_message_id, body?, photo_ids? }`, a text, 1 to 5 photos or both
 *   (chat part C5, `readMessageContent`); 201 `{ data: message }`, or 200 with the first message for a
 *   repeat, which answers with its photos before any photo is looked at. A message answers its
 *   photos with the addresses of the reader's own view operation (`messageJson`).
 * - `closeGuestChats`: 204, for a guest who closes their chats on this device (docs/06 §13.8
 *   "Closing chats on a device"; 07 §3.2 "Cleared by the guest"). It needs no caller and no chat
 *   switch, unlike the operations above: it takes the call limit (429) and nothing else, deletes the
 *   `chat_visitors` row that the request's own cookie names, with its email codes, and only then
 *   clears the cookie, so a delete that fails answers its error (409 for a lost lock) with the row
 *   and the cookie kept. A caller without a well-formed cookie, with a cookie that no row holds, a
 *   signed-in user and a request while chat is off all get the same 204 and the same clearing line.
 *
 * The reads check neither the chat switch nor the shop's status (06 §13.8), so a customer reads
 * what was written while chat is paused and after the shop is suspended or closed. Each
 * conversation is found with the customer's rule, `whereCustomer`, in the query itself, and
 * another customer's, or another guest browser's, answers 404 with the body of an unknown ID
 * (T-SEC-006, T-SEC-046). Both lists are cursor lists (06 §6.2):
 * a query parameter outside the closed list, a `limit` outside 1 to 100 and a cursor another list
 * or other filters made are 400 `INVALID_QUERY_PARAMETER`.
 *
 * - `listMyConversations`: the caller's conversations, newest message first, 20 a page, with
 *   `shop_slug` keeping one shop's (the chat window opens the customer's newest conversation with
 *   a shop through it); a malformed slug is 400, a well-formed one of no shop gives an empty list.
 *   Each is a `CustomerConversation`, with the item card read live. It is the chat window's first
 *   call: from a caller with no user and no well-formed `dn_chat` it answers 401 and sets a fresh
 *   token cookie with it, and writes no row (07 §3.2), while chat is on as the pages' cached switch
 *   says (`chatEnabled`); a call refused for its limit sets none, and so does a paused chat.
 * - `listConversationMessages`: one conversation's messages and cards, newest first, 30 a page, a
 *   cursor leading to older ones. Each is a `ConversationMessage`; an order card links the
 *   reader's own page for it (`/account/orders/{orderNumber}` for an account's order,
 *   `/track/{orderNumber}` for a guest order that this browser's session lists), or nothing.
 * - `markConversationRead`: the body is `{ last_message_id }`; 204. The order of checks is the
 *   writes' (06 §13.8): the caller's limit (429) and the customer (401), the chat switch (503),
 *   the body (422), then the action's own: the conversation in the customer's scope (404) and the
 *   message, which must belong to it (422). It is never refused because of the shop's status
 *   (ruling R10).
 * - `blockConversation`, `unblockConversation` (chat part C6, proposed): no body, or `{}`; 204. The
 *   order of checks is the writes' too: the caller's limit (429) and the customer (401), the chat
 *   switch (503), the query (400) and the body (422), then the conversation in the customer's scope
 *   (404). The block is of the shop: it is set, or lifted, in every conversation with that shop that
 *   the caller reaches. No shop status is asked, and a repeat is the same 204. A guest's renews the
 *   cookie, as any write of theirs.
 * - `setConversationEmails` (chat part C6, proposed): `{ stopped }`; 200 `{ data: { stopped } }`.
 *   The writes' order of checks. It stops or starts the emails about this one conversation, the
 *   state that the link in an email sets too, and takes nothing over. A guest starts them again only
 *   from a browser that has shown it holds the address, else 403 `EMAIL_NOT_VERIFIED`. A guest's
 *   renews the cookie.
 */
export default class ConversationsController {
  async startConversation(ctx: HttpContext) {
    const caller = await admitChatCaller(ctx)
    const body = ctx.request.body()
    // With neither a signed-in user nor a known guest browser the start is 401, unless it sends
    // `guest`: then it may be the first start of a browser that no row names yet (06 §13.8 "Guests").
    if (!caller.customer && !guestSent(body)) chatCustomerOf(caller)
    await assertChatOpen()
    // A start with `guest` from a browser with no well-formed cookie gets a fresh one with its 401
    // and writes nothing; the client sends the same start once more, now with the cookie.
    if (!caller.customer && caller.token === null) freshCookieThen401(ctx)
    closedQuery(ctx, [])
    assertKnownMembers(body, START_CONVERSATION_MEMBERS)
    assertKnownObjectMembers(body, 'item', startItemMembers(body))

    const signedIn = caller.customer?.kind === 'user'
    let command: StartConversationCommand
    // The guest's cookie token: always the one the browser holds, since a caller with none is 401 above.
    let token: string | null = null
    if (caller.customer?.kind === 'user') {
      const input = await ctx.request.validateUsing(startConversationValidator)
      // The body's own errors come first (06 §13.8 "Order of checks on a start", step 2).
      const content = readMessageContent(input)
      assertNoGuest(body)
      command = {
        customer: caller.customer,
        guest: null,
        guestOrderNumbers: [],
        origin: null,
        shopSlug: input.shop_slug,
        entryPoint: input.entry_point,
        item: startItem(input.entry_point, input.item),
        clientMessageId: input.client_message_id,
        body: content.body,
        photoIds: content.photoIds,
        requestId: ctx.request.id() ?? null,
      }
    } else {
      assertKnownObjectMembers(body, 'guest', START_GUEST_MEMBERS)
      const input = await ctx.request.validateUsing(startConversationGuestValidator)
      const content = readMessageContent(input)
      token = caller.token
      const tokenHash = chatTokenHash(token)
      if (!tokenHash) throw new InvariantViolation('the chat token of a guest start is malformed')
      command = {
        customer: caller.customer ?? { kind: 'new_guest', tokenHash },
        guest: input.guest ? { name: input.guest.name, email: input.guest.email } : null,
        guestOrderNumbers: sessionOrderNumbers(ctx),
        origin: { tokenHash, network: clientNetwork(ctx.request.ip()) },
        shopSlug: input.shop_slug,
        entryPoint: input.entry_point,
        item: startItem(input.entry_point, input.item),
        clientMessageId: input.client_message_id,
        body: content.body,
        photoIds: content.photoIds,
        requestId: ctx.request.id() ?? null,
      }
    }

    await takeCustomerMessagePoint(command.customer, command.origin?.tokenHash ?? null)
    const result = await startConversation(command)
    // A guest's answer carries the cookie: renewed for a known browser, and set again, with the same
    // token, for one whose row this start made.
    if (!signedIn) {
      if (caller.customer) await renewChatCookie(ctx, caller)
      else if (token !== null) setChatCookie(ctx, token)
    }
    if (result.created) ctx.response.status(201)
    // A start that makes a conversation carries no photo, and one that reuses it answers the
    // reader's own addresses, a guest's as the customer's.
    const reader = { side: signedIn ? 'customer' : 'guest' } as const
    return {
      data: {
        conversation_id: result.conversationId,
        message: messageJson(result.message, null, reader),
      },
    }
  }

  async sendMessage(ctx: HttpContext) {
    const caller = await admitChatCaller(ctx)
    const customer = chatCustomerOf(caller)
    await assertChatOpen()
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), SEND_MESSAGE_MEMBERS)
    const input = await ctx.request.validateUsing(sendMessageValidator)
    const content = readMessageContent(input)
    await takeCustomerMessagePoint(
      customer,
      caller.token === null ? null : chatTokenHash(caller.token)
    )

    const conversationId: string = ctx.params.conversationId
    const result = await sendMessage({
      customer,
      conversationId,
      clientMessageId: input.client_message_id,
      body: content.body,
      photoIds: content.photoIds,
      requestId: ctx.request.id() ?? null,
    })
    await renewChatCookie(ctx, caller)
    if (result.created) ctx.response.status(201)
    const reader = { side: customer.kind === 'user' ? 'customer' : 'guest' } as const
    return { data: messageJson(result.message, null, reader) }
  }

  async listMyConversations(ctx: HttpContext) {
    const caller = await admitChatCaller(ctx)
    // The chat window's first call: no user and no well-formed cookie gets one, with the 401, but
    // only while chat is on, as the pages' cached switch has it (07 §3.2).
    if (!caller.customer && caller.token === null && (await chatEnabled())) {
      freshCookieThen401(ctx)
    }
    const customer = chatCustomerOf(caller)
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
      customer,
      shopSlug,
      limit: list.limit,
      seek: list.seek,
    })
    const reader = chatCardReader(ctx, customer)
    return {
      data: page.items.map((row) => customerConversationJson(row, reader, mediaPublicUrl)),
      meta: list.meta(page.last),
    }
  }

  async listConversationMessages(ctx: HttpContext) {
    const customer = chatCustomerOf(await admitChatCaller(ctx))
    const conversationId: string = ctx.params.conversationId
    const list = listRequest(ctx, {
      sort: 'created_desc',
      keyKind: 'timestamp',
      parameters: [],
      filters: { conversation_id: conversationId.toLowerCase() },
      defaultLimit: 30,
    })
    const page = await conversationMessages({ customer }, conversationId, {
      limit: list.limit,
      seek: list.seek,
    })
    if (!page) throw new DomainError('NOT_FOUND')
    const reader = chatCardReader(ctx, customer)
    return {
      data: page.items.map((row) =>
        messageJson(row, row.item ? itemCardJson(row.item, reader, mediaPublicUrl) : null, reader)
      ),
      meta: list.meta(page.last),
    }
  }

  async markConversationRead(ctx: HttpContext) {
    const caller = await admitChatCaller(ctx)
    const customer = chatCustomerOf(caller)
    await assertChatOpen()
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), MARK_READ_MEMBERS)
    const input = await ctx.request.validateUsing(markReadValidator)

    await markConversationRead({
      scope: { customer },
      conversationId: ctx.params.conversationId,
      lastMessageId: input.last_message_id,
    })
    await renewChatCookie(ctx, caller)
    return ctx.response.noContent()
  }

  async blockConversation(ctx: HttpContext) {
    return this.setBlock(ctx, true)
  }

  async unblockConversation(ctx: HttpContext) {
    return this.setBlock(ctx, false)
  }

  // The two are one call but for the last word: the same checks, in the same order.
  private async setBlock(ctx: HttpContext, blocked: boolean) {
    const caller = await admitChatCaller(ctx)
    const customer = chatCustomerOf(caller)
    await assertChatOpen()
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), [])

    await setConversationBlock({
      scope: { customer },
      conversationId: ctx.params.conversationId,
      blocked,
    })
    await renewChatCookie(ctx, caller)
    return ctx.response.noContent()
  }

  async setConversationEmails(ctx: HttpContext) {
    const caller = await admitChatCaller(ctx)
    const customer = chatCustomerOf(caller)
    await assertChatOpen()
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), SET_EMAILS_STOPPED_MEMBERS)
    const input = await ctx.request.validateUsing(setEmailsStoppedValidator)

    const state = await setConversationEmails({
      customer,
      conversationId: ctx.params.conversationId,
      stopped: input.stopped,
    })
    await renewChatCookie(ctx, caller)
    return { data: state }
  }

  async closeGuestChats(ctx: HttpContext) {
    // The call limit, and no more: no user, no known browser and no chat switch are asked for.
    await admitChatCaller(ctx)
    // The browser is the one the cookie names, whoever is signed in: no other row, no account's chat.
    const tokenHash = heldChatTokenHash(ctx)
    if (tokenHash) await forgetChatVisitor(tokenHash)
    // Only after the delete: a failure above leaves the cookie as it was, and the guest can press again.
    clearChatCookie(ctx)
    return ctx.response.noContent()
  }
}
