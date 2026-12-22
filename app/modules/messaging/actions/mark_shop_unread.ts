import { DomainError } from '#exceptions/domain_error'
import { conversationInScope, shopInboxChannel } from '#modules/messaging/queries'
import { broadcastAfterCommit } from '#modules/platform/live'
import { withTx } from '#modules/platform/tx'

/*
 * `markShopConversationUnread` (docs/06 §13.8 "Mark as unread" and "Signals"; 04a §14.4; 02 J-21;
 * chat part C6, proposed): a member lets the shop come back to a chat. The controller has checked
 * the permission and the gate, then the chat switch, the query and the body. No block and no shop
 * status beyond the gate is asked for, since the mark is the shop's own.
 *
 * It sets `shop_marked_unread_at` and nothing else. `shop_read_at` stays, so the customer keeps
 * "Seen", and the customer is told of nothing: the signal `{ type: 'unread', conversation_id }`
 * goes after the commit to the shop's inbox channel alone, and no job is sent. The shop's next
 * read mark or message there clears it (`markConversationRead`, `appendMessage`).
 *
 * In one transaction the shop's conversation is locked, else 404 `NOT_FOUND` with the body of an
 * unknown ID (T-SEC-001). A chat that is marked already is not written again and sends nothing.
 */
const MARK_UNREAD = `UPDATE conversations SET shop_marked_unread_at = clock_timestamp()
   WHERE id = ? AND shop_marked_unread_at IS NULL
  RETURNING id`

export type MarkShopConversationUnreadCommand = { shopId: string; conversationId: string }

export async function markShopConversationUnread(
  command: MarkShopConversationUnreadCommand
): Promise<void> {
  const { shopId, conversationId } = command
  await withTx(async (trx) => {
    const conversation = await conversationInScope({ shopId }, conversationId, {
      client: trx,
      lock: true,
    })
    if (!conversation) throw new DomainError('NOT_FOUND')
    const result = await trx.rawQuery(MARK_UNREAD, [conversation.id])
    if (result.rows.length === 0) return
    broadcastAfterCommit(trx, shopInboxChannel(shopId), {
      type: 'unread',
      conversation_id: conversation.id,
    })
  })
}
