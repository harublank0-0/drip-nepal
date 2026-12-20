import type { HttpContext } from '@adonisjs/core/http'
import { InvariantViolation } from '#exceptions/programming_errors'
import {
  admitChatCaller,
  chatCustomerOf,
  renewChatCookie,
  setChatCookie,
} from '#controllers/support/chat_customer'
import { closedQuery } from '#controllers/support/cursor'
import { requestChatCode, type CodeBrowser } from '#modules/messaging/actions/request_chat_code'
import { verifyChatCode } from '#modules/messaging/actions/verify_chat_code'
import { chatTokenHash, newChatToken } from '#modules/messaging/queries'
import { assertChatOpen } from '#modules/platform/settings'
import {
  REQUEST_CHAT_CODE_MEMBERS,
  VERIFY_CHAT_CODE_MEMBERS,
  refuseSignedIn,
  requestChatCodeValidator,
  verifyChatCodeValidator,
} from '#validators/messaging/chat_code_validators'
import { assertKnownMembers } from '#validators/support/strict_keys'

/*
 * Chat's email code (docs/06 §13.8 "Email codes", §9.1; 07 §3.2, §3.8; 02 J-22; chat part C3): a
 * guest asks for a 6-digit code by email (`requestChatCode`) and enters it in another browser
 * (`verifyChatCode`), and every guest conversation under that address then opens there. Both
 * routes are in the customer's chat group without `auth` (start/routes/api_v1/customer.ts), as
 * guests use them, and their paths end in `code` and `code/verify`, which no conversation's path
 * can match, since `{conversationId}` takes the UUID matcher. A guest takes its call limit first
 * thing (`admitChatCaller`: `chat_guest`, or `chat_guest_ip` when no known browser is named, 429),
 * and a signed-in user takes `api_user` from the API limits middleware and none of the code's
 * three limits, which the action takes (`requestChatCode`).
 *
 * - `requestChatCode`: the call limit (429), the chat switch, read uncached (503
 *   `PROVIDER_UNAVAILABLE`, "Chat is paused."), a signed-in user's 422 `not_allowed` on `email`
 *   whatever the rest holds, 401 for a caller with no well-formed `dn_chat` cookie with a fresh
 *   one set and nothing written (the client sends the request once more, 07 §3.2), the query
 *   string and the body (422), then the action: its three limits (429) and the transaction. A
 *   well-formed cookie that no row holds is enough, and gets its row there. The answer is 202
 *   `{ data: { status: 'sent_if_known' } }`, the same for every address, and it renews the cookie
 *   with the same token, whether or not chats exist for the address, so neither says anything
 *   about them. A refusal renews nothing.
 * - `verifyChatCode`: the call limit (429), 401 for a caller with no signed-in user and no known
 *   browser, which sets no cookie, the chat switch (503), a signed-in user's 422 `not_allowed`
 *   as above, the query string and the body (422: a malformed `code` is `regex`), then the action
 *   (422 `code_incorrect` for every code that does not work). The answer is 200
 *   `{ data: { verified: true } }`, and it renews the cookie.
 */
export default class ChatCodesController {
  async requestChatCode(ctx: HttpContext) {
    const caller = await admitChatCaller(ctx)
    await assertChatOpen()
    if (caller.customer?.kind === 'user') refuseSignedIn()
    // No well-formed cookie: a fresh one with the 401, and the client asks once more.
    if (!caller.customer && caller.token === null) {
      setChatCookie(ctx, newChatToken())
      chatCustomerOf(caller)
    }
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), REQUEST_CHAT_CODE_MEMBERS)
    const input = await ctx.request.validateUsing(requestChatCodeValidator)

    // A guest here holds a well-formed token: a known browser's, or one that no row holds yet.
    const token = caller.token
    const tokenHash = chatTokenHash(token)
    if (token === null || !tokenHash) {
      throw new InvariantViolation('the chat token of a request for a code is malformed')
    }
    const browser: CodeBrowser =
      caller.customer?.kind === 'guest'
        ? { kind: 'guest', visitorId: caller.customer.visitorId }
        : { kind: 'new_guest', tokenHash }
    await requestChatCode({
      browser,
      email: input.email,
      ip: ctx.request.ip(),
      requestId: ctx.request.id() ?? null,
    })

    // A known browser's cookie is renewed, and a browser whose row this request made gets its own back.
    if (caller.customer) await renewChatCookie(ctx, caller)
    else setChatCookie(ctx, token)
    return ctx.response.accepted({ data: { status: 'sent_if_known' as const } })
  }

  async verifyChatCode(ctx: HttpContext) {
    const caller = await admitChatCaller(ctx)
    const customer = chatCustomerOf(caller)
    await assertChatOpen()
    if (customer.kind === 'user') refuseSignedIn()
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), VERIFY_CHAT_CODE_MEMBERS)
    const input = await ctx.request.validateUsing(verifyChatCodeValidator)

    await verifyChatCode({ visitorId: customer.visitorId, email: input.email, code: input.code })
    await renewChatCookie(ctx, caller)
    return { data: { verified: true as const } }
  }
}
