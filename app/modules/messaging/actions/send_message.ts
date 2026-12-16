import { DomainError } from '#exceptions/domain_error'
import { appendMessage } from '#modules/messaging/internal/messages'
import { withTx } from '#modules/platform/tx'
import { shopIsActive } from '#modules/shops/queries'

/*
 * `sendMessage` (docs/06 §13.8; 04a §14.5; 01 FR-SHOP-015, 02 J-21; chat part C2): a signed-in
 * customer writes in their own conversation. Not ⚷ (06 §7.7): the `client_message_id` makes a
 * retry safe. The controller has checked the user, the chat switch and the body; in one
 * transaction this action checks, in this order:
 *
 * 1. The conversation is the caller's own, found by its ID and `customer_user_id` in the query
 *    itself, else 404 `NOT_FOUND` with the body of an unknown ID (T-SEC-006). Both columns
 *    never change, so a plain read before the lock is enough.
 * 2. A retry: a message of the conversation with this `client_message_id` is the answer
 *    (`created` false), and nothing is written or sent, even when the shop has stopped being
 *    `active` since the first call (06 §13.8).
 * 3. Its shop is `active`, else 403 `SHOP_NOT_ACTIVE` with no `shop_status` or
 *    `suspension_mode`, which a customer may not learn. The shop row is read, not locked
 *    (04a §14.4 "Locks": no chat action locks a `shops` row).
 * 4. `appendMessage` writes under the conversation's row lock: a `client_message_id` the
 *    conversation already holds answers the first message (`created` false) and writes and
 *    sends nothing else, for a first call that had not committed at step 2; a new message
 *    moves `last_message_at`, `last_customer_message_at` and `customer_read_at` to its
 *    `created_at` and registers the signals.
 *
 * The controller reads the message to answer it.
 */
export type SendMessageCommand = {
  userId: string
  conversationId: string
  clientMessageId: string
  body: string
}

export async function sendMessage(
  command: SendMessageCommand
): Promise<{ created: boolean; messageId: string }> {
  return withTx(async (trx) => {
    const conversation: { id: string; shop_id: string } | null = await trx
      .from('conversations')
      .where({ id: command.conversationId, customer_user_id: command.userId })
      .select('id', 'shop_id')
      .first()
    if (!conversation) throw new DomainError('NOT_FOUND')
    const repeated: { id: string } | null = await trx
      .from('conversation_messages')
      .where({ conversation_id: conversation.id, client_message_id: command.clientMessageId })
      .select('id')
      .first()
    if (repeated) return { created: false, messageId: repeated.id }
    if (!(await shopIsActive(conversation.shop_id, trx))) throw new DomainError('SHOP_NOT_ACTIVE')

    return appendMessage(
      trx,
      { id: conversation.id, shopId: conversation.shop_id },
      {
        side: 'customer',
        authorUserId: command.userId,
        clientMessageId: command.clientMessageId,
        body: command.body,
      }
    )
  })
}
