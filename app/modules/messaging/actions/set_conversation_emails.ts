import { DomainError } from '#exceptions/domain_error'
import type { ChatCustomer } from '#modules/messaging/domain/chat_customer'
import { setCustomerEmailsStopped } from '#modules/messaging/internal/email_stops'
import { conversationInScope } from '#modules/messaging/queries'
import { withTx } from '#modules/platform/tx'

/*
 * `setConversationEmails` (docs/06 §13.8 "Stopping the emails", "From inside chat"; 04a §14.4; 07
 * §4.6; chat part C6, proposed): the customer stops the emails about one of their conversations, or
 * starts them again. It is the state that the link in an email sets (`setChatEmails`). The
 * controller has checked the caller, the chat switch, the query and the body. No block and no shop
 * status is asked for.
 *
 * In one transaction the conversation in the customer's scope (`whereCustomer`) is locked, else 404
 * `NOT_FOUND` with the body of an unknown ID (T-SEC-006, T-SEC-046), so a chat that left the
 * caller meanwhile is not changed. It takes nothing over, sends no signal and no email, and the
 * shop is not told.
 */
export type SetConversationEmailsCommand = {
  customer: ChatCustomer
  conversationId: string
  stopped: boolean
}

export async function setConversationEmails(
  command: SetConversationEmailsCommand
): Promise<{ stopped: boolean }> {
  const { customer, conversationId, stopped } = command
  await withTx(async (trx) => {
    const conversation = await conversationInScope({ customer }, conversationId, {
      client: trx,
      lock: true,
    })
    if (!conversation) throw new DomainError('NOT_FOUND')
    await setCustomerEmailsStopped(trx, conversation.id, stopped)
  })
  return { stopped }
}
