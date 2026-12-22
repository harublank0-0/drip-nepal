import type { QueryClientContract } from '@adonisjs/lucid/types/database'

/*
 * The two states that stop a reply email (docs/06 §13.8 "Stopping the emails"; 04a §14.4, §14.9;
 * chat parts C4 and C6): `customer_emails_stopped_at` of one conversation, and `stopped_at` of a
 * shop's row of `shop_chat_emails`. The link in an email (`setChatEmails`) and the switches inside
 * chat (`setConversationEmails`, `setShopChatEmails`) set them with these statements, so what one
 * stops the other starts. The caller has settled whose conversation or shop it is: a signed token,
 * a conversation locked in the caller's scope, or the seller context.
 *
 * Each is one statement, and writes nothing when the state is the one asked for, so the first time
 * of a stop stays. A shop without a row gets one, also when the emails go already (04a §14.9).
 */

/*
 * The statements are fixed text, one per side: the state asked for is a binding, never a column name.
 *
 * Whether the conversation exists, and its state, are read by the lock and not by a second look at
 * the table. The press on a stop link holds no lock before this, so it may wait here for the
 * clean-up that deletes the chat (04a §14.4), and a plain read in the same statement would still
 * see the row that is gone.
 */
const SET_CUSTOMER = `WITH chat AS MATERIALIZED (
  SELECT id, customer_emails_stopped_at IS NOT NULL AS stopped
    FROM conversations
   WHERE id = ?
     FOR NO KEY UPDATE),
moved AS (
  UPDATE conversations c
     SET customer_emails_stopped_at = CASE WHEN ?::boolean THEN now() END
    FROM chat
   WHERE c.id = chat.id AND chat.stopped <> ?::boolean
  RETURNING c.id)
SELECT EXISTS (SELECT 1 FROM chat) AS found`

/*
 * `changed` compares the row before and after (`old` of a first insert is all null, which is "not
 * stopped"), so a row made only to say that the emails go is no change. It is true in one of two
 * calls at once, since the second waits for the first's row.
 */
const SET_SHOP = `WITH moved AS (
  INSERT INTO shop_chat_emails (shop_id, stopped_at)
  SELECT id, CASE WHEN ?::boolean THEN now() END FROM shops WHERE id = ?
  ON CONFLICT (shop_id) DO UPDATE SET stopped_at = EXCLUDED.stopped_at
   WHERE (shop_chat_emails.stopped_at IS NOT NULL) <> ?::boolean
  RETURNING (old.stopped_at IS NOT NULL) <> (new.stopped_at IS NOT NULL) AS changed)
SELECT EXISTS (SELECT 1 FROM shops WHERE id = ?) AS found,
       COALESCE((SELECT changed FROM moved), false) AS changed`

// Answers whether the conversation exists.
export async function setCustomerEmailsStopped(
  client: QueryClientContract,
  conversationId: string,
  stopped: boolean
): Promise<boolean> {
  const result = await client.rawQuery(SET_CUSTOMER, [conversationId, stopped, stopped])
  return result.rows[0]?.found === true
}

// Answers whether the shop exists, and whether this call changed the state.
export async function setShopEmailsStopped(
  client: QueryClientContract,
  shopId: string,
  stopped: boolean
): Promise<{ found: boolean; changed: boolean }> {
  const result = await client.rawQuery(SET_SHOP, [stopped, shopId, stopped, shopId])
  return { found: result.rows[0]?.found === true, changed: result.rows[0]?.changed === true }
}
