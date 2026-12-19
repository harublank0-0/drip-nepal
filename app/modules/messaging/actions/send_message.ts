import { DomainError } from '#exceptions/domain_error'
import { InvariantViolation } from '#exceptions/programming_errors'
import type { ChatCustomer } from '#modules/messaging/domain/chat_customer'
import { appendMessage } from '#modules/messaging/internal/messages'
import {
  conversationInScope,
  conversationMessage,
  type ConversationMessageRow,
} from '#modules/messaging/queries'
import { withTx } from '#modules/platform/tx'
import { shopIsActive } from '#modules/shops/queries'

/*
 * `sendMessage` (docs/06 §13.8; 04a §14.5; 01 FR-SHOP-015, 02 J-21; chat part C2): a customer, a
 * signed-in user or a guest browser (chat part C3), writes in their own conversation. Not ⚷
 * (06 §7.7): the `client_message_id` makes a retry safe. The controller has checked the customer,
 * the chat switch and the body; in one transaction this action checks, in this order:
 *
 * 1. The conversation is the caller's own, found by its ID and `whereCustomer` in the query
 *    itself and locked (`SELECT … FOR UPDATE`), else 404 `NOT_FOUND` with the body of an unknown
 *    ID (T-SEC-006, T-SEC-046). A conversation can change hands (a guest's chats move into an
 *    account, a verified owner takes one over, 07 §4.6), so the scope is checked under the lock
 *    that every later step keeps: a caller that lost the conversation meanwhile waits for the
 *    row and then finds nothing, and nothing is written or sent.
 * 2. A retry: a message of the conversation with this `client_message_id` is the answer
 *    (`created` false), and nothing is written or sent, even when the shop has stopped being
 *    `active` since the first call (06 §13.8).
 * 3. Its shop is `active`, else 403 `SHOP_NOT_ACTIVE` with no `shop_status` or
 *    `suspension_mode`, which a customer may not learn. The shop row is read, not locked
 *    (04a §14.4 "Locks": no chat action locks a `shops` row).
 * 4. `appendMessage` writes under the same row lock: a new message moves `last_message_at`,
 *    `last_customer_message_at` and `customer_read_at` to its `created_at` and registers the
 *    signals. A guest's message has no author user.
 *
 * The action answers the message, read in the same transaction and so under the lock, which the
 * controller shapes: a conversation that leaves the caller after the commit does not turn the
 * answer into an error, since the message was written while it was theirs.
 */
export type SendMessageCommand = {
  customer: ChatCustomer
  conversationId: string
  clientMessageId: string
  body: string
}

export async function sendMessage(
  command: SendMessageCommand
): Promise<{ created: boolean; message: ConversationMessageRow }> {
  const scope = { customer: command.customer }
  return withTx(async (trx) => {
    const conversation = await conversationInScope(scope, command.conversationId, {
      client: trx,
      lock: true,
    })
    if (!conversation) throw new DomainError('NOT_FOUND')

    const answer = async (messageId: string, created: boolean) => {
      const message = await conversationMessage(scope, conversation.id, messageId, {
        client: trx,
      })
      if (!message) throw new InvariantViolation('the message just written was not found')
      return { created, message }
    }

    const repeated: { id: string } | null = await trx
      .from('conversation_messages')
      .where({ conversation_id: conversation.id, client_message_id: command.clientMessageId })
      .select('id')
      .first()
    if (repeated) return answer(repeated.id, false)
    if (!(await shopIsActive(conversation.shopId, trx))) throw new DomainError('SHOP_NOT_ACTIVE')

    const written = await appendMessage(trx, conversation, {
      side: 'customer',
      authorUserId: command.customer.kind === 'user' ? command.customer.userId : null,
      clientMessageId: command.clientMessageId,
      body: command.body,
    })
    return answer(written.messageId, written.created)
  })
}
