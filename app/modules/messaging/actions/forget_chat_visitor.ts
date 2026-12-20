import { lockVisitor } from '#modules/messaging/internal/chat_visitor'
import { withTx } from '#modules/platform/tx'

/*
 * `forgetChatVisitor` (docs/07 §3.2 "Cleared at sign-in", "Cleared by the guest"; 04a §14.4
 * "Locks", §14.6; 06 §13.3 `logIn`, §13.8 `closeGuestChats`; chat part C3): the first of the two
 * steps of a sign-in that concern chat, the delete of the browser's `chat_visitors` row by the
 * hash of the token its cookie held, and the whole of a guest's close. The controllers call it,
 * since `identity` may not import `messaging`: the sign-in (`adoptGuestChatsAtSignIn`) never lets
 * its failure fail the sign-in, and the close lets it out as its answer, with the row and the
 * cookie kept. Phones are shared, so when B signs in where A chatted as a
 * guest, A's chats must not stay open there: the row is gone, so a cookie that a late guest write
 * of A's renews names nobody, but for the two residuals of docs/07 §3.2 "Cleared at sign-in". The
 * browser's email codes go with the row, and so do the openings that links in emails have made in it
 * (`chat_visitor_openings`, chat part C4; both `ON DELETE CASCADE`), which ends the access that those
 * links gave here. Its conversations stay, with `started_visitor_id` null (`ON DELETE SET NULL`):
 * they open again for a browser that proves their email, one by one by the link in an email about
 * them, or in the account they move into (`adoptGuestConversations`). A token that no row holds is
 * nothing to forget.
 *
 * One transaction of its own, so that a failed move after it does not bring the row back. In
 * lock order (04a §14.4): the browser's row `FOR UPDATE`, which waits for a start, a send of a
 * browser with a verified email or a conversation that a link has opened, a press on such a link, a
 * request for a code and a try of the same browser, and which they wait for; then its
 * conversations, `ORDER BY id FOR UPDATE`; then the delete. The
 * conversations are locked here, in `id` order, and not left to the foreign key's `SET NULL`,
 * which would lock them in whatever order the index gives, newest message first, against a move
 * that locks the same conversations in `id` order. Neither takes a second connection.
 *
 * It answers whether a row was deleted.
 */
const LOCK_CONVERSATIONS = `SELECT id FROM conversations WHERE started_visitor_id = ? ORDER BY id FOR UPDATE`

export async function forgetChatVisitor(tokenHash: Buffer): Promise<boolean> {
  return withTx(async (trx) => {
    const visitor = await lockVisitor(trx, { tokenHash }, 'update')
    if (!visitor) return false
    await trx.rawQuery(LOCK_CONVERSATIONS, [visitor.id])
    await trx.from('chat_visitors').where('id', visitor.id).delete()
    return true
  })
}
