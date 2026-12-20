import type { HttpContext } from '@adonisjs/core/http'
import { clearChatCookie, heldChatTokenHash } from '#controllers/support/chat_customer'
import { adoptGuestConversations } from '#modules/messaging/actions/adopt_guest_conversations'
import { forgetChatVisitor } from '#modules/messaging/actions/forget_chat_visitor'
import { errorLogFields } from '#modules/platform/log_fields'

/*
 * What a sign-in and a confirmation do about chat (docs/07 §3.2 "Cleared at sign-in", §4.6 "A
 * guest's chats move into the account"; docs/06 §13.3 `logIn`, `confirmEmail`; docs/09 §3.5; 04a
 * §14.4 "Locks"; chat part C3). HTTP layer only: `identity` may not import `messaging` (docs/09
 * §2.2), so the controllers call these, as `logIn` calls `mergeGuestCartAtSignIn` for the cart.
 * Neither step ever fails the call that made it, and each runs whatever the other did.
 *
 * - `adoptGuestChatsAtSignIn`, for `logIn` only, after `startSession` and the cart's merge: the
 *   answer clears the `dn_chat` cookie, always, whoever signs in, whatever `chat_enabled` says and
 *   whether or not the request held a cookie; a request with a well-formed cookie has the
 *   browser's `chat_visitors` row deleted, in a transaction of its own (`forgetChatVisitor`);
 *   then the guest chats under the account's verified email move into it (`adoptGuestChats`).
 *   `confirmEmail` and `resetPassword` sign nobody in and leave the cookie alone.
 * - `adoptGuestChats`, for `confirmEmail` on every 200, and the last step of the above: the guest
 *   conversations under the account's verified email move into the account, in a transaction of
 *   its own (`adoptGuestConversations`), whichever browser started them. `chat_enabled` is not
 *   looked at: a move is no chat write, and one skipped while chat is off would wait for another
 *   sign-in.
 *
 * A step that throws is logged and the call goes on: one line, `chat.browser_forget_failed` or
 * `chat.move_failed`, with the error's class and SQLSTATE and no value, at `warn` for a lost lock
 * race (lock timeout 55P03, deadlock 40P01) and at `error` for anything else, so a broken step
 * shows. The logger is bound to the request ID. A failed delete leaves the row, and nothing
 * tries it again; a failed move is made at the next sign-in or confirmation.
 */

// What a step fails with when it only lost a race: a lock timeout and a deadlock.
const LOST_RACE_SQL_STATES: ReadonlySet<string> = new Set(['55P03', '40P01'])

function logFailure(
  ctx: HttpContext,
  event: 'chat.browser_forget_failed' | 'chat.move_failed',
  message: string,
  error: unknown
) {
  const fields = { event, ...errorLogFields(error) }
  if (fields.sql_state !== null && LOST_RACE_SQL_STATES.has(fields.sql_state)) {
    ctx.logger.warn(fields, message)
  } else {
    ctx.logger.error(fields, message)
  }
}

async function forgetChatBrowser(ctx: HttpContext) {
  clearChatCookie(ctx)
  const hash = heldChatTokenHash(ctx)
  if (!hash) return
  try {
    await forgetChatVisitor(hash)
  } catch (error) {
    logFailure(
      ctx,
      'chat.browser_forget_failed',
      'the guest chat browser was not forgotten at sign-in',
      error
    )
  }
}

export async function adoptGuestChats(ctx: HttpContext, userId: string) {
  try {
    await adoptGuestConversations(userId)
  } catch (error) {
    logFailure(ctx, 'chat.move_failed', 'the guest chats were not moved into the account', error)
  }
}

export async function adoptGuestChatsAtSignIn(ctx: HttpContext, userId: string) {
  await forgetChatBrowser(ctx)
  await adoptGuestChats(ctx, userId)
}
