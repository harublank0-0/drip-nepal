import { DomainError } from '#exceptions/domain_error'
import type { MessageAuthorSide } from '#modules/messaging/domain/vocabularies'
import {
  conversationChannel,
  conversationInScope,
  shopInboxChannel,
  type ConversationScope,
} from '#modules/messaging/queries'
import { broadcastAfterCommit } from '#modules/platform/live'
import { withTx } from '#modules/platform/tx'

/*
 * A read mark (`markConversationRead` and `markShopConversationRead`; docs/06 §13.8 "Read marks";
 * 04a §14.4; 01 FR-SHOP-015, 02 J-21; chat part C2): one side of a conversation has seen it up to a
 * message. The caller, the customer's controller or the shop's, has checked what its own side
 * needs: the signed-in user or the guest browser, or the permission and the gate, then the chat
 * switch (503) and the body (422). `scope` is the caller's: the customer's own conversations
 * (`whereCustomer`, a user's account or a guest browser's), or the conversations of the shop
 * resolved from the path, and it names the side whose mark moves. The action checks no
 * shop status (ruling R10): a mark changes only its reader's own state, and refusing it would
 * leave a dot unread for good; the shop's gate, `messages_view`, is its controller's.
 *
 * In one transaction:
 *
 * 1. The conversation in `scope`, locked (`SELECT … FOR UPDATE`, `conversationInScope`), else 404
 *    `NOT_FOUND` with the body of an unknown ID: another customer's or another shop's
 *    conversation is not told apart from a missing one (T-SEC-006, T-SEC-046, T-SEC-001). A
 *    conversation can change hands (a guest's chats move into an account, a verified owner takes
 *    one over, 07 §4.6), so the scope is checked under the lock that the rest of the transaction
 *    keeps: a caller that lost the conversation meanwhile waits for the row and then finds
 *    nothing, and the mark writes nothing, whether or not it would have moved.
 * 2. `lastMessageId` must be a message or card of this conversation, else 422 `VALIDATION_FAILED`
 *    on `last_message_id`, and nothing changes. The answer is the same for a message of another
 *    conversation and for an unknown ID, so it reveals nothing.
 * 3. One conditional `UPDATE` moves the side's `customer_read_at` or `shop_read_at` to that
 *    message's own `created_at`, in SQL so that the microseconds survive, and only when that is
 *    later than the mark now: never backwards, and never to "now", so a message that arrived after
 *    the page drew stays unread. The row is locked since step 1, and one conversation has one
 *    read state per side, so any member's mark is the shop's.
 * 4. The shop's mark also clears a mark as unread (`shop_marked_unread_at`; docs/06 §13.8 "Mark
 *    as unread"; chat part C6), whether or not the read time moved. The customer's never touches it.
 * 5. When the read mark moved, `{ type: 'read', conversation_id }` goes after the commit to both
 *    channels. When only the shop's mark as unread was cleared, it goes to the shop's inbox channel
 *    alone, since the customer is not told of that mark. A mark that changed nothing, and a refused
 *    one, send nothing.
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

const CLEAR_SHOP_MARK = `UPDATE conversations SET shop_marked_unread_at = NULL
   WHERE id = ? AND shop_marked_unread_at IS NOT NULL
  RETURNING id`

export type MarkConversationReadCommand = {
  scope: ConversationScope
  conversationId: string
  lastMessageId: string
}

export async function markConversationRead(command: MarkConversationReadCommand): Promise<void> {
  const side: MessageAuthorSide = 'customer' in command.scope ? 'customer' : 'shop'

  await withTx(async (trx) => {
    const conversation = await conversationInScope(command.scope, command.conversationId, {
      client: trx,
      lock: true,
    })
    if (!conversation) throw new DomainError('NOT_FOUND')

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

    const result = await trx.rawQuery(MOVE_READ[side], [
      command.lastMessageId,
      command.conversationId,
    ])
    const moved = result.rows.length > 0
    let cleared = false
    if (side === 'shop') {
      const mark = await trx.rawQuery(CLEAR_SHOP_MARK, [command.conversationId])
      cleared = mark.rows.length > 0
    }
    if (!moved && !cleared) return

    const signal = { type: 'read', conversation_id: command.conversationId }
    broadcastAfterCommit(trx, shopInboxChannel(conversation.shopId), signal)
    if (moved) broadcastAfterCommit(trx, conversationChannel(command.conversationId), signal)
  })
}
