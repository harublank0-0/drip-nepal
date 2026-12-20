import type { HttpContext } from '@adonisjs/core/http'
import { mergeGuestCartAtSignIn } from '#controllers/support/cart_session'
import { adoptGuestChatsAtSignIn } from '#controllers/support/chat_session'
import { SESSION_KEYS, endSession, startSession } from '#controllers/support/session'
import { auditIpHash } from '#modules/audit/actions/record_audit'
import { logIn } from '#modules/identity/actions/log_in'
import { revokeAllSessions } from '#modules/identity/actions/revoke_all_sessions'
import { safeReturnPath } from '#modules/identity/queries'
import { sessionUserJson } from '#transformers/identity/account_transformer'
import { assertKnownMembers } from '#validators/support/strict_keys'
import { LOG_IN_MEMBERS, logInValidator } from '#validators/identity/log_in'

/*
 * Signing in and out (docs/06 §13.3; 01 FR-IAM-003; M1 part 3). The routes
 * are in start/routes/api_v1/auth.ts, named by their operationIds.
 *
 * `logIn` runs behind `guest` (a signed-in caller gets 409 `CONFLICT`,
 * docs/09 §3.4 row 3). The identity action checks the password and the
 * account status; only then does `startSession` forget the earlier
 * sign-in's keys, call the guard's `login()` (a new session ID), put the
 * stamp and the login times and tag the new row (docs/07 §3.1, §3.2). The
 * answer's `redirect_to` is `return_to` checked by the helper of docs/07
 * TM-14, or `/`; the page navigates only to it. Active staff are sent to
 * `/mfa` first, with that path as its `return_to` (01 AC-FR-IAM-007-1, 02
 * J-04 step 6; M1 part 5), where they enrol or enter their code. After
 * `startSession`, a well-formed `dripnepal_cart` cookie has its guest cart
 * merged into the user's and is cleared, and the merge's notices wait in the
 * session for the next cart read (docs/04a §10.1, 01 AC-FR-CART-001-3; R1-S
 * part 4b; `mergeGuestCartAtSignIn`). Then chat (docs/07 §3.2 "Cleared at
 * sign-in", §4.6; chat part C3; `adoptGuestChatsAtSignIn`): the answer always
 * clears the `dn_chat` cookie and the browser's `chat_visitors` row is
 * deleted, so a guest's chats do not stay open on a shared phone, and the
 * guest chats under the account's verified email move into the account, from
 * whichever browser. Each of the two is a transaction of its own that never
 * fails the sign-in.
 *
 * `logOut` runs behind `auth`: `endSession` logs out, untags, clears and
 * regenerates the session, so the old row is deleted and the old cookie
 * finds nothing (docs/07 §3.11, AC-FR-IAM-003-6). Its 204 cannot clear the
 * browser's history; the client does (`router.clearHistory()`), and the
 * `/login` page it visits next renders with `clearHistory` too.
 *
 * `revokeAllSessions` (M1 part 4) runs behind `auth`: the identity action
 * rotates the stamp, and this session receives the new one in the same
 * request, keeping its ID and tag, so `identity.revoke_sessions` ends
 * every other session of the user and spares this one (docs/07 §3.3,
 * AC-FR-IAM-005-3).
 */
export default class SessionController {
  // logIn: 200 `{ data: { user, redirect_to } }`; one 401 for a wrong password or an unknown email.
  async logIn(ctx: HttpContext) {
    assertKnownMembers(ctx.request.body(), LOG_IN_MEMBERS)
    const input = await ctx.request.validateUsing(logInValidator)
    const result = await logIn(
      { email: input.email, password: input.password },
      {
        ip: ctx.request.ip(),
        requestId: ctx.request.id() ?? null,
        ipHash: auditIpHash(ctx.request.ip()),
      }
    )
    await startSession(ctx, result.user, result.securityStamp)
    // The guest cart of this browser joins the user's; a failed merge never fails the sign-in.
    await mergeGuestCartAtSignIn(ctx, result.user.id)
    // The browser forgets its guest chats and the ones under the account's email join it; neither
    // step fails the sign-in.
    await adoptGuestChatsAtSignIn(ctx, result.user.id)

    const returnTo = input.return_to ?? null
    const redirectTo = safeReturnPath(returnTo)
    // TM-14's detective control: the length only, never the value, which may carry a token.
    if (returnTo !== null && redirectTo === null) {
      ctx.logger.info({ return_to_length: returnTo.length }, 'auth.return_to_rejected')
    }
    const destination = redirectTo ?? '/'
    // Staff go through the TOTP challenge or enrolment first, then on to the destination.
    const redirect = !result.staff
      ? destination
      : destination === '/'
        ? '/mfa'
        : `/mfa?return_to=${encodeURIComponent(destination)}`
    return { data: { user: sessionUserJson(result.user), redirect_to: redirect } }
  }

  // revokeAllSessions: 202; this session holds the new stamp, the others end when the job runs.
  async revokeAllSessions(ctx: HttpContext) {
    assertKnownMembers(ctx.request.body(), [])
    const user = ctx.auth.getUserOrFail()
    // The account check has just compared `user.securityStamp` with the session's (docs/07 §3.3).
    const result = await revokeAllSessions(user.id, user.securityStamp, {
      requestId: ctx.request.id() ?? null,
      ipHash: auditIpHash(ctx.request.ip()),
    })
    ctx.session.put(SESSION_KEYS.securityStamp, result.securityStamp)
    return ctx.response.accepted({ data: { status: 'sessions_revoked' as const } })
  }

  // logOut: 204; the session row is gone and the cookie names a new, empty session.
  async logOut(ctx: HttpContext) {
    assertKnownMembers(ctx.request.body(), [])
    await endSession(ctx)
    return ctx.response.noContent()
  }
}
