import { hmacKeys } from '#config/crypto'
import { DomainError } from '#exceptions/domain_error'
import { adoptGuestConversations } from '#modules/messaging/actions/adopt_guest_conversations'
import { verifyChatLink } from '#modules/messaging/domain/chat_link'
import { lockKnownVisitor, makeVisitorRow } from '#modules/messaging/internal/chat_visitor'
import { openConversationTo } from '#modules/messaging/internal/customer_scope'
import { chatLinkTarget, conversationInScope } from '#modules/messaging/queries'
import { withTx } from '#modules/platform/tx'

/*
 * `openChatLink` (docs/06 §13.8 "The link in an email"; 07 §3.8 "Chat's emailed links", §4.6 "A link
 * in an email opens one chat"; 04a §14.4 "Locks", §14.8; 02 J-21, J-22; chat part C4): the press on
 * the page of the link in an email about an answer. The one conversation that the link names opens,
 * and no other. Not ⚷ (06 §7.7): a repeat leaves the one row. The controller has checked the caller,
 * the chat switch and the members.
 *
 * The link is checked before anything is read. One that does not verify or has expired, one whose
 * conversation is gone and one whose conversation is not this caller's all answer 404 `NOT_FOUND`,
 * the body of an unknown ID, with nothing written. So does a conversation that the shop has blocked
 * (07 §4.6 "Whom a shop's block follows"; chat part C6): for a guest always, and for a signed-in
 * user when the block does not follow the customer.
 *
 * - A guest, in one transaction and in lock order (04a §14.4): the browser's row, made when the
 *   cookie's token has none (a `new_guest`) and locked `FOR KEY SHARE`, else 401 when it is gone;
 *   then the conversation, opened in that browser by `openConversationTo` while it has no account,
 *   the shop has not blocked it and the link has not ended by the database's clock either. The
 *   refusal is thrown inside the transaction, so a row made for it is rolled back.
 * - A signed-in user: the conversation of their account is theirs already, and nothing is written.
 *   A guest's conversation under their verified email moves into the account first, with every chat
 *   under it, exactly as at their next sign-in (`adoptGuestConversations`, a transaction of its
 *   own). `chatLinkTarget` says which it is, so somebody else's link moves nothing. Nothing is
 *   opened in the browser: for an account's chat only the session gives access.
 *
 * No signal is sent, and nothing is logged: the link leaves this function in no error. `now` is the
 * application's clock, by which the link is checked first; a test sets it to be behind the
 * database's.
 */

// The signed-in user, a browser with a row, or one that holds a well-formed token that no row holds yet.
export type ChatLinkCaller =
  | { kind: 'user'; userId: string }
  | { kind: 'guest'; visitorId: string }
  | { kind: 'new_guest'; tokenHash: Buffer }

export type OpenChatLinkCommand = { token: string; caller: ChatLinkCaller }

async function openForUser(conversationId: string, userId: string): Promise<boolean> {
  const target = await chatLinkTarget(conversationId, userId)
  if (target?.state !== 'ready') return false
  const scope = { customer: { kind: 'user', userId } } as const
  if (await conversationInScope(scope, conversationId)) return true
  await adoptGuestConversations(userId)
  return (await conversationInScope(scope, conversationId)) !== null
}

export async function openChatLink(
  command: OpenChatLinkCommand,
  now = new Date()
): Promise<{ conversationId: string }> {
  const { token, caller } = command
  const link = verifyChatLink(hmacKeys.chatLink.release(), token, now)
  if (!link) throw new DomainError('NOT_FOUND')
  const { conversationId, expiresAt } = link

  if (caller.kind === 'user') {
    if (!(await openForUser(conversationId, caller.userId))) throw new DomainError('NOT_FOUND')
    return { conversationId }
  }

  return withTx(async (trx) => {
    if (caller.kind === 'new_guest') await makeVisitorRow(trx, caller.tokenHash)
    const visitor = await lockKnownVisitor(
      trx,
      caller.kind === 'new_guest' ? { tokenHash: caller.tokenHash } : { id: caller.visitorId },
      'key_share'
    )
    const opened = await openConversationTo(trx, {
      conversationId,
      visitorId: visitor.id,
      expiresAt,
    })
    if (!opened) throw new DomainError('NOT_FOUND')
    return { conversationId }
  })
}
