import type { HttpContext } from '@adonisjs/core/http'
import { InvariantViolation } from '#exceptions/programming_errors'
import {
  admitChatCaller,
  freshCookieThen401,
  renewChatCookie,
  setChatCookie,
  type ChatCaller,
} from '#controllers/support/chat_customer'
import { closedQuery } from '#controllers/support/cursor'
import { openChatLink, type ChatLinkCaller } from '#modules/messaging/actions/open_chat_link'
import { setChatEmails } from '#modules/messaging/actions/set_chat_emails'
import { chatTokenHash } from '#modules/messaging/queries'
import { assertChatOpen } from '#modules/platform/settings'
import {
  OPEN_CHAT_LINK_MEMBERS,
  SET_CHAT_EMAILS_MEMBERS,
  openChatLinkValidator,
  setChatEmailsValidator,
} from '#validators/messaging/chat_link_validators'
import { assertKnownMembers } from '#validators/support/strict_keys'

/*
 * The press on the link in an email about an answer (docs/06 §13.8 "The link in an email", §9.1; 07
 * §3.2, §3.8, §4.6; 02 J-21, J-22; chat part C4). The route is in the customer's chat group without
 * `auth` (start/routes/api_v1/customer.ts), and it is a guest token route
 * (controllers/support/session.ts), so a stale sign-in goes on as a guest's.
 *
 * `openChatLink`, in this order: the call limit (429: a guest's `chat_guest`, or `chat_guest_ip`
 * when no known browser is named; a signed-in user's `api_user` in the API limits middleware); the
 * chat switch, read uncached (503 `PROVIDER_UNAVAILABLE`, "Chat is paused."); 401 for a caller with
 * no signed-in user and no well-formed `dn_chat` cookie, with a fresh one set and nothing written
 * (the client sends the press once more, 07 §3.2), which is the usual first answer where an email is
 * read; the query string (400) and the members (422); then the action: the link and whose the
 * conversation is (404, one answer for every reason). The answer is 200 `{ data: { conversation_id } }`. A
 * guest's sets or renews the cookie, with the same token; a signed-in user's sets none; a refusal
 * renews nothing.
 *
 * `setChatEmails` (docs/06 §13.8 "Stopping the emails"; 07 §3.8; 02 J-21, J-22; chat part C4), the
 * press on the stop page, is on the same route group and a guest token route too. It needs no
 * caller and no chat switch, so it answers while chat is off, signed out, signed in as anybody and
 * with any cookie or none, and it sets none. An account that may not sign in (suspended or
 * deactivated) is the one exception: its session ends first and the press is 403
 * `ACCOUNT_SUSPENDED` (07 §3.3 row 1), and the same link works at the next visit. In this order: the call limit (429: as above), the
 * query string (400) and the members (422), then the action: the stop link and the conversation or
 * shop it names (404, one answer for every reason). The answer is 200 `{ data: { stopped } }`.
 * A refusal changes nothing.
 */

// Who presses: the signed-in user, a known browser, or one whose well-formed token no row holds yet.
function callerOf(caller: ChatCaller): ChatLinkCaller {
  const { customer } = caller
  if (customer?.kind === 'user') return { kind: 'user', userId: customer.userId }
  if (customer) return { kind: 'guest', visitorId: customer.visitorId }
  const tokenHash = chatTokenHash(caller.token)
  if (!tokenHash) throw new InvariantViolation('the chat token of a press on a link is malformed')
  return { kind: 'new_guest', tokenHash }
}

export default class ChatLinksController {
  async openChatLink(ctx: HttpContext) {
    const caller = await admitChatCaller(ctx)
    await assertChatOpen()
    // No well-formed cookie: a fresh one with the 401, and the client presses once more.
    if (!caller.customer && caller.token === null) freshCookieThen401(ctx)
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), OPEN_CHAT_LINK_MEMBERS)
    const input = await ctx.request.validateUsing(openChatLinkValidator)

    const opened = await openChatLink({ token: input.token, caller: callerOf(caller) })

    // A known browser's cookie is renewed, and a browser whose row this press made gets its own back.
    if (caller.customer) await renewChatCookie(ctx, caller)
    else if (caller.token !== null) setChatCookie(ctx, caller.token)
    return { data: { conversation_id: opened.conversationId } }
  }

  async setChatEmails(ctx: HttpContext) {
    // The call limit and nothing about the caller: no user, no known browser, no cookie, no chat switch.
    await admitChatCaller(ctx)
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), SET_CHAT_EMAILS_MEMBERS)
    const input = await ctx.request.validateUsing(setChatEmailsValidator)

    return { data: await setChatEmails({ token: input.token, stopped: input.stopped }) }
  }
}
