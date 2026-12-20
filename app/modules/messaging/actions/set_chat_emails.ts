import db from '@adonisjs/lucid/services/db'
import { hmacKeys } from '#config/crypto'
import { DomainError } from '#exceptions/domain_error'
import { verifyStopLink } from '#modules/messaging/domain/chat_link'

/*
 * `setChatEmails` (docs/06 §13.8 "Stopping the emails"; 07 §3.8 "Chat's emailed links" and its
 * residuals; 04a §14.4 "Locks", §14.9; 02 J-21, J-22; chat part C4): the press on the page of the
 * stop link in a reply email. The token is the whole credential, as the link of an unsubscribe
 * page is, so this has no caller: no session, no browser, no chat switch. The controller has
 * checked the call limit, the query and the members.
 *
 * - A customer's token, `c.{conversation_id}.{sig}`, sets or clears `customer_emails_stopped_at`
 *   of that one conversation, so the emails about that one chat stop and no other chat's. The
 *   column goes with the conversation into an account (`adoptGuestConversations` leaves it).
 * - A shop's token, `s.{shop_id}.{sig}`, sets or clears `stopped_at` of the shop's row of
 *   `shop_chat_emails` (04a §14.9), made by the first press when the shop has none yet: one stop
 *   for every chat email of the shop, to its owner and its contact address together. It touches
 *   no conversation, and the customers' emails go on.
 * - Whatever the token does not name is untouched, and a stop token opens no chat: it gives no
 *   access, and an open token verifies as no stop token, so it stops nothing.
 *
 * One statement, atomic by itself, so no transaction. It takes one row: the conversation's, or the
 * shop's `shop_chat_emails` row; making the shop's row takes a key-share lock on the `shops` row
 * through its foreign key too, which no chat transaction ever locks any stronger (04a §14.4). The
 * check of a reply email takes the conversation and then the shop's row. A press holds neither
 * while it waits for the other, since it takes one row only, so the two cannot wait for each
 * other. A press that finds the state it asks for writes nothing, but for a shop's first press,
 * which makes its row (04a §14.9): the first time of a stop stays, and a repeat is one state
 * (06 §7.7, not ⚷). The statement also answers whether the conversation
 * or the shop exists at all, so a token for one that is gone is the 404 of any unknown token.
 *
 * Nothing but the state is changed: no message, no read time, no `customer_emailed_at` or
 * `emailed_at`, no count of the emails to an unproved address and no proof of an address. A
 * restart sends nothing by itself; the next message does (the check of
 * `messaging.message_waiting`). No signal is sent, no job and no log line, and no audit row: the
 * link says which chat or shop, not who pressed it.
 */

// The statements are fixed text, one per side: the state asked for is a binding, never a column name.
const SET_CUSTOMER = `WITH moved AS (
  UPDATE conversations
     SET customer_emails_stopped_at = CASE WHEN ?::boolean THEN now() END
   WHERE id = ? AND (customer_emails_stopped_at IS NOT NULL) <> ?::boolean
  RETURNING id)
SELECT EXISTS (SELECT 1 FROM conversations WHERE id = ?) AS found`

const SET_SHOP = `WITH moved AS (
  INSERT INTO shop_chat_emails (shop_id, stopped_at)
  SELECT id, CASE WHEN ?::boolean THEN now() END FROM shops WHERE id = ?
  ON CONFLICT (shop_id) DO UPDATE SET stopped_at = EXCLUDED.stopped_at
   WHERE (shop_chat_emails.stopped_at IS NOT NULL) <> ?::boolean
  RETURNING shop_id)
SELECT EXISTS (SELECT 1 FROM shops WHERE id = ?) AS found`

export type SetChatEmailsCommand = { token: string; stopped: boolean }

export async function setChatEmails(command: SetChatEmailsCommand): Promise<{ stopped: boolean }> {
  const { token, stopped } = command
  const target = verifyStopLink(hmacKeys.chatLink.release(), token)
  if (!target) throw new DomainError('NOT_FOUND')

  const result =
    target.side === 'customer'
      ? await db.rawQuery(SET_CUSTOMER, [
          stopped,
          target.conversationId,
          stopped,
          target.conversationId,
        ])
      : await db.rawQuery(SET_SHOP, [stopped, target.shopId, stopped, target.shopId])
  if (result.rows[0]?.found !== true) throw new DomainError('NOT_FOUND')
  return { stopped }
}
