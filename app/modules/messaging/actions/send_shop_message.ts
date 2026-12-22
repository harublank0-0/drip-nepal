import { DomainError } from '#exceptions/domain_error'
import { assertNotBlocked } from '#modules/messaging/internal/blocks'
import { appendMessage, messageHolding } from '#modules/messaging/internal/messages'
import { claimPhotos } from '#modules/messaging/internal/message_photos'
import { conversationInScope } from '#modules/messaging/queries'
import { withTx } from '#modules/platform/tx'

/*
 * `sendShopMessage` (docs/06 §13.8; 04a §14.5; 01 FR-SHOP-015, 02 J-21; 07 §4.4; chat part C2):
 * a member of the shop answers a customer in one of the shop's conversations. Not ⚷ (06 §7.7):
 * the `client_message_id` makes a retry safe. The controller has checked the permission
 * (`shop.messages.reply`), the gate (`messages_reply`: the shop is `active`), the chat switch and
 * the body, and holds the shop from the seller context, never from input; in one transaction this
 * action checks and writes, in this order:
 *
 * 1. The conversation is the shop's own, found by its ID and `shop_id` in the query itself and
 *    locked (`SELECT … FOR UPDATE`), else 404 `NOT_FOUND` with the body of an unknown ID
 *    (T-SEC-001). Another shop's conversation is the same miss as an unknown one, and nothing is
 *    written for either. The photos of a send need the lock before they are looked at.
 * 2. A retry: a message of the conversation with this `client_message_id` is the answer
 *    (`created` false), and nothing else is written or sent, before any photo is looked at.
 * 3. No block of either side stands on this conversation (chat part C6; `assertNotBlocked`), else
 *    403 `CHAT_BLOCKED`, whose `blocked_by` is the shop's own block when both stand. It was read
 *    with the row's lock, as the customer's send reads it. A block on another chat of the same
 *    customer is not asked for: the shop may still write in this one, and is not told of the other.
 * 4. The photos the message names (chat part C5; `claimPhotos`): each must be of this conversation
 *    and the shop's side, not sent yet, `ready` and in time, else 422 `photo_unavailable` on its
 *    `photo_ids.<index>`, every failing index in request order, with nothing written.
 * 5. `appendMessage` writes under the conversation's row lock, as the shop's side with the
 *    member as author: a new message moves `last_message_at`, `last_shop_message_at` and
 *    `shop_read_at` to its `created_at`, which turns the customer's `unread` true, attaches its
 *    photos in the order given, and registers the signals on both channels after the commit.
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
  // Null for photos alone (chat part C5).
  body: string | null
  // At most 5 different IDs, in the order the photos show; none (or empty) for a message of text alone.
  photoIds?: readonly string[]
  // The request that made the call, for the check of a reply email (docs/09 §7.4).
  requestId?: string | null
}

export async function sendShopMessage(
  command: SendShopMessageCommand
): Promise<{ created: boolean; messageId: string }> {
  return withTx(async (trx) => {
    const conversation = await conversationInScope(
      { shopId: command.shopId },
      command.conversationId,
      { client: trx, lock: true }
    )
    if (!conversation) throw new DomainError('NOT_FOUND')

    const repeated = await messageHolding(trx, conversation.id, command.clientMessageId)
    if (repeated) return { created: false, messageId: repeated }

    assertNotBlocked(conversation, 'shop')

    const photoIds = command.photoIds ?? []
    await claimPhotos(trx, conversation, 'shop', photoIds)
    return appendMessage(trx, conversation, {
      side: 'shop',
      authorUserId: command.authorUserId,
      clientMessageId: command.clientMessageId,
      body: command.body,
      photoIds,
      requestId: command.requestId,
    })
  })
}
