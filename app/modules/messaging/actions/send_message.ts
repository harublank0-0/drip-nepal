import { DomainError } from '#exceptions/domain_error'
import { InvariantViolation } from '#exceptions/programming_errors'
import type { ChatCustomer } from '#modules/messaging/domain/chat_customer'
import { assertCustomerMayWrite } from '#modules/messaging/internal/blocks'
import { takeChatMessagePoint } from '#modules/messaging/internal/chat_message_limit'
import { lockKnownVisitor } from '#modules/messaging/internal/chat_visitor'
import { mayTakeOver, takeOverConversation } from '#modules/messaging/internal/customer_scope'
import { appendMessage, messageHolding } from '#modules/messaging/internal/messages'
import { claimPhotos } from '#modules/messaging/internal/message_photos'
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
 * the chat switch and the body, and has taken the caller's limits on messages.
 *
 * For a guest, first and outside the transaction, the limit on the chat's messages
 * (`chat_message_chat`, chat part C6): a plain read finds the conversation in the caller's scope,
 * with no lock, else the same 404 as below and no point; found, one point is taken (429, nothing
 * written), a retry's too, and none goes back. The transaction finds and locks the row again. An
 * account makes no such read.
 *
 * Then in one transaction the action checks, in this order:
 *
 * 0. For a guest whose browser has a verified email, or a conversation that a link in an email has
 *    opened (chat part C4), the browser's row is read first, `FOR KEY SHARE`, and the email and the
 *    opened conversations are the ones that read gives, else 401 `UNAUTHENTICATED` when the row is
 *    gone (a sign-in deleted it). Only such a send can take a conversation over (step 6), and
 *    setting `started_visitor_id` locks the browser's row through the foreign key, so the row is
 *    taken before the conversation's, in the order a start takes them and a sign-in's delete
 *    needs (04a §14.4 "Locks", docs/06 §13.8 "Guests"). A guest with neither takes no such lock,
 *    and a conversation that is not its own is 404.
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
 * 4. No block (chat part C6; `assertCustomerMayWrite`): neither side has blocked this conversation,
 *    and the shop has blocked no other of the customer's with it, else 403 `CHAT_BLOCKED`, whose
 *    `blocked_by` is the customer's own block when both stand. This conversation's blocks were read
 *    with the row's lock, so a block that commits first refuses the send and one that comes later
 *    waits for it. Nothing is written, no photo is claimed and no chat is taken over.
 * 5. The photos the message names (chat part C5; `claimPhotos`): each must be of this conversation
 *    and the customer's side, not sent yet, `ready` and in time, else 422 `photo_unavailable` on
 *    its `photo_ids.<index>`, every failing index in request order, and the transaction ends there:
 *    the text is not written, no chat is taken over, no file is kept. They are claimed under the
 *    conversation's lock, `conversation_photos` rows first and then the files, in that order.
 * 6. A conversation that the guest reaches only through its verified email or a link in an email
 *    becomes the guest's own (`takeOverConversation`, 07 §4.6), here and not before: a retry and a
 *    refused send take nothing over. Then `appendMessage` writes under the same row lock: a new message moves
 *    `last_message_at`, `last_customer_message_at` and `customer_read_at` to its `created_at`,
 *    attaches its photos in the order given and registers the signals. A guest's message has no
 *    author user.
 *
 * The action answers the message, read in the same transaction and so under the lock, which the
 * controller shapes: a conversation that leaves the caller after the commit does not turn the
 * answer into an error, since the message was written while it was theirs.
 */
export type SendMessageCommand = {
  customer: ChatCustomer
  conversationId: string
  clientMessageId: string
  // Null for photos alone (chat part C5).
  body: string | null
  // At most 5 different IDs, in the order the photos show; none (or empty) for a message of text alone.
  photoIds?: readonly string[]
  // The request that made the call, for the check of a reply email (docs/09 §7.4).
  requestId?: string | null
}

export async function sendMessage(
  command: SendMessageCommand
): Promise<{ created: boolean; message: ConversationMessageRow }> {
  if (command.customer.kind === 'guest') {
    const reached = await conversationInScope(
      { customer: command.customer },
      command.conversationId
    )
    if (!reached) throw new DomainError('NOT_FOUND')
    await takeChatMessagePoint(reached.id)
  }
  return withTx(async (trx) => {
    let customer = command.customer
    if (customer.kind === 'guest' && mayTakeOver(customer)) {
      const visitor = await lockKnownVisitor(trx, { id: customer.visitorId }, 'key_share')
      customer = {
        kind: 'guest',
        visitorId: visitor.id,
        verifiedEmail: visitor.verifiedEmail,
        openedIds: visitor.openedIds,
      }
    }
    const scope = { customer }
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

    const repeated = await messageHolding(trx, conversation.id, command.clientMessageId)
    if (repeated) return answer(repeated, false)
    if (!(await shopIsActive(conversation.shopId, trx))) throw new DomainError('SHOP_NOT_ACTIVE')
    await assertCustomerMayWrite(trx, customer, conversation)

    const photoIds = command.photoIds ?? []
    await claimPhotos(trx, conversation, 'customer', photoIds)
    await takeOverConversation(trx, conversation.id, customer)
    const written = await appendMessage(trx, conversation, {
      side: 'customer',
      authorUserId: customer.kind === 'user' ? customer.userId : null,
      clientMessageId: command.clientMessageId,
      body: command.body,
      photoIds,
      requestId: command.requestId,
    })
    return answer(written.messageId, written.created)
  })
}
