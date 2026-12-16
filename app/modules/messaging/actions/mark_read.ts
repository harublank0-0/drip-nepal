import { DomainError } from '#exceptions/domain_error'
import type { MessageAuthorSide } from '#modules/messaging/domain/vocabularies'
import { conversationChannel, shopInboxChannel } from '#modules/messaging/queries'
import { broadcastAfterCommit } from '#modules/platform/live'
import { withTx } from '#modules/platform/tx'

/*
 * A read mark (`markConversationRead` and `markShopConversationRead`; docs/06 §13.8 "Read marks";
 * 04a §14.4; 01 FR-SHOP-015, 02 J-21; chat part C2): one side of a conversation has seen it up to a
 * message. The caller, the customer's controller or the shop's, has already found the conversation
 * in its own scope (`customerConversation`, `conversationInScope`: 404 for another's, which the
 * caller must answer before it comes here, since this action holds no user or shop) and has
 * checked what its own side needs: the signed-in user, the permission and the gate, the chat
 * switch (503) and the body (422). It is never refused because of the shop's status (ruling R10):
 * a mark changes only its reader's own state, and refusing it would leave a dot unread for good.
 *
 * In one transaction:
 *
 * 1. `lastMessageId` must be a message or card of this conversation, else 422 `VALIDATION_FAILED`
 *    on `last_message_id`, and nothing changes. The answer is the same for a message of another
 *    conversation and for an unknown ID, so it reveals nothing.
 * 2. One conditional `UPDATE` moves the side's `customer_read_at` or `shop_read_at` to that
 *    message's own `created_at`, in SQL so that the microseconds survive, and only when that is
 *    later than the mark now: never backwards, and never to "now", so a message that arrived after
 *    the page drew stays unread. The statement takes the conversation's row lock itself, and one
 *    conversation has one read state per side, so any member's mark is the shop's.
 * 3. Only when the mark moved, `{ type: 'read', conversation_id }` goes after the commit to both
 *    channels. A mark that did not move, and a refused one, send nothing.
 */

// The statements are fixed text, one per side: no column name is ever built from a value.
const MOVE_READ: Record<MessageAuthorSide, string> = {
  customer: `UPDATE conversations c
     SET customer_read_at = m.created_at
    FROM conversation_messages m
   WHERE m.id = ? AND m.conversation_id = c.id AND c.id = ?
     AND (c.customer_read_at IS NULL OR c.customer_read_at < m.created_at)
  RETURNING c.shop_id`,
  shop: `UPDATE conversations c
     SET shop_read_at = m.created_at
    FROM conversation_messages m
   WHERE m.id = ? AND m.conversation_id = c.id AND c.id = ?
     AND (c.shop_read_at IS NULL OR c.shop_read_at < m.created_at)
  RETURNING c.shop_id`,
}

export type MarkConversationReadCommand = {
  side: MessageAuthorSide
  conversationId: string
  lastMessageId: string
}

export async function markConversationRead(command: MarkConversationReadCommand): Promise<void> {
  await withTx(async (trx) => {
    const message: { id: string } | null = await trx
      .from('conversation_messages')
      .where({ id: command.lastMessageId, conversation_id: command.conversationId })
      .select('id')
      .first()
    if (!message) {
      throw new DomainError('VALIDATION_FAILED', {
        detail: 'Some fields need attention.',
        errors: [
          {
            field: 'last_message_id',
            code: 'invalid',
            message: 'This is not a message of this conversation.',
          },
        ],
      })
    }

    const result = await trx.rawQuery(MOVE_READ[command.side], [
      command.lastMessageId,
      command.conversationId,
    ])
    const moved: { shop_id: string } | undefined = result.rows[0]
    if (!moved) return

    const signal = { type: 'read', conversation_id: command.conversationId }
    broadcastAfterCommit(trx, shopInboxChannel(moved.shop_id), signal)
    broadcastAfterCommit(trx, conversationChannel(command.conversationId), signal)
  })
}
