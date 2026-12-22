import { openToOwner } from '#modules/messaging/internal/customer_scope'
import { withTx } from '#modules/platform/tx'

/*
 * `adoptGuestConversations` (docs/07 §4.6 "A guest's chats move into the account"; 04a §14.4
 * "Locks"; 06 §13.3 `logIn`, `confirmEmail`; 02 J-22; chat part C3): every conversation without
 * an account whose `guest_email` is the account's email, whichever browser started it, moves into
 * the account, when that email is verified. The controllers call it, after a sign-in
 * (`adoptGuestChatsAtSignIn`) and after a confirmation (`adoptGuestChats`), since `identity` may
 * not import `messaging`, and never let its failure fail either. A conversation under any other
 * address stays as it is, and an account whose email is not verified gets none until
 * `confirmEmail` makes it so. One that the shop has blocked moves only when its block follows the
 * customer, and then the block goes with it and refuses the account; any other stays where it is
 * until the block is lifted (`openToOwner`; 07 §4.6 "Whom a shop's block follows"; chat part C6).
 *
 * One transaction of its own, which runs whether or not the delete of the browser's row at
 * sign-in (`forgetChatVisitor`) did. In lock order (04a §14.4):
 *
 * 1. The conversations it will move are locked `ORDER BY id FOR UPDATE`, as the delete of a
 *    browser's row does, so two sign-ins of one account at once, or a sign-in and a confirmation,
 *    queue on the first of them and cannot deadlock (a start that goes on to the next conversation
 *    is the one other case, `startConversation` says which). A conversation that the other has
 *    moved meanwhile no longer matches once the lock is granted (`READ COMMITTED`), so each moves
 *    once, and neither does one that the shop has blocked meanwhile. The account's email and
 *    whether it is verified are read by the statement itself, never passed in, so a value read
 *    earlier cannot be stale. No `users` row is locked `FOR UPDATE`: setting `customer_user_id`
 *    makes the foreign key take `FOR KEY SHARE` on the account's row, which nothing in chat holds
 *    against it.
 * 2. One `UPDATE … FROM users` over exactly those conversations, which asks again for the
 *    verified email: `customer_user_id` is set, and the four guest columns and
 *    `started_visitor_id` are cleared (`conversations_customer_check`). The messages are not
 *    touched, so they keep their null authors, and no signal is sent: the customer's window
 *    follows its conversation by ID, and the shop's inbox changes only its customer's name.
 *
 * When the account already has a conversation with the shop, both are kept and nothing is merged.
 * It answers how many conversations moved.
 */
const LOCK_GUEST_CHATS = `SELECT c.id FROM conversations c JOIN users u ON u.id = ?
  WHERE u.email_verified_at IS NOT NULL
    AND c.customer_user_id IS NULL AND c.guest_email = u.email
    AND ${openToOwner('c')}
  ORDER BY c.id FOR UPDATE OF c`

const MOVE_GUEST_CHATS = `UPDATE conversations c
     SET customer_user_id = u.id, guest_name = NULL, guest_email = NULL, started_visitor_id = NULL,
         guest_age_confirmed_at = NULL, guest_notice_version = NULL
    FROM users u
   WHERE u.id = ? AND u.email_verified_at IS NOT NULL AND c.id = ANY(?::uuid[])
     AND c.customer_user_id IS NULL AND c.guest_email = u.email
     AND ${openToOwner('c')}
  RETURNING c.id`

export async function adoptGuestConversations(userId: string): Promise<{ moved: number }> {
  return withTx(async (trx) => {
    const locked: { rows: { id: string }[] } = await trx.rawQuery(LOCK_GUEST_CHATS, [userId])
    if (locked.rows.length === 0) return { moved: 0 }
    const moved: { rows: { id: string }[] } = await trx.rawQuery(MOVE_GUEST_CHATS, [
      userId,
      locked.rows.map((row) => row.id),
    ])
    return { moved: moved.rows.length }
  })
}
