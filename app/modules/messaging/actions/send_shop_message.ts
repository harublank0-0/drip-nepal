import { DomainError } from '#exceptions/domain_error'
import { appendMessage } from '#modules/messaging/internal/messages'
import { withTx } from '#modules/platform/tx'

/*
 * `sendShopMessage` (docs/06 §13.8; 04a §14.5; 01 FR-SHOP-015, 02 J-21; 07 §4.4; chat part C2):
 * a member of the shop answers a customer in one of the shop's conversations. Not ⚷ (06 §7.7):
 * the `client_message_id` makes a retry safe. The controller has checked the permission
 * (`shop.messages.reply`), the gate (`messages_reply`: the shop is `active`), the chat switch and
 * the body, and holds the shop from the seller context, never from input; in one transaction this
 * action checks and writes, in this order:
 *
 * 1. The conversation is the shop's own, found by its ID and `shop_id` in the query itself, else
 *    404 `NOT_FOUND` with the body of an unknown ID (T-SEC-001). `shop_id` never changes, so a
 *    plain read before the lock is enough. Another shop's conversation is the same miss as an
 *    unknown one, and nothing is written for either.
 * 2. `appendMessage` writes under the conversation's row lock, as the shop's side with the
 *    member as author: a `client_message_id` the conversation already holds answers the first
 *    message (`created` false) and writes and sends nothing else; a new message moves
 *    `last_message_at`, `last_shop_message_at` and `shop_read_at` to its `created_at`, which turns
 *    the customer's `unread` true, and registers the signals on both channels after the commit.
 *
 * The author is stored (`author_user_id`, which `conversation_messages_author_check` requires on
 * the shop's side; a guest's message has none) but never answered or signalled (07 §5.2). No shop
 * row is read or locked here (04a §14.4 "Locks"): the gate is the controller's, from the seller
 * context of the request, as every seller operation's is.
 *
 * The controller reads the message to answer it.
 */
export type SendShopMessageCommand = {
  shopId: string
  authorUserId: string
  conversationId: string
  clientMessageId: string
  body: string
  // The request that made the call, for the check of a reply email (docs/09 §7.4).
  requestId?: string | null
}

export async function sendShopMessage(
  command: SendShopMessageCommand
): Promise<{ created: boolean; messageId: string }> {
  return withTx(async (trx) => {
    const conversation: { id: string; shop_id: string } | null = await trx
      .from('conversations')
      .where({ id: command.conversationId, shop_id: command.shopId })
      .select('id', 'shop_id')
      .first()
    if (!conversation) throw new DomainError('NOT_FOUND')

    return appendMessage(
      trx,
      { id: conversation.id, shopId: conversation.shop_id },
      {
        side: 'shop',
        authorUserId: command.authorUserId,
        clientMessageId: command.clientMessageId,
        body: command.body,
        requestId: command.requestId,
      }
    )
  })
}
