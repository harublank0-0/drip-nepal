import { DomainError } from '#exceptions/domain_error'
import type { ChatCustomer } from '#modules/messaging/domain/chat_customer'
import { shownAddressSql } from '#modules/messaging/internal/customer_scope'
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
 *
 * Whoever reaches the chat stops the emails. A guest starts them again only from a browser that has
 * shown that it holds the address (`shownAddressSql`), else 403 `EMAIL_NOT_VERIFIED` with nothing
 * written: otherwise a stranger who typed somebody's address could undo, after every stop, what its
 * owner had pressed in the email. A start of emails that go already changes nothing and is 200 for
 * everybody.
 */
export type SetConversationEmailsCommand = {
  customer: ChatCustomer
  conversationId: string
  stopped: boolean
}

const MAY_START = `SELECT c.customer_emails_stopped_at IS NULL OR ${shownAddressSql('?')} AS may
  FROM conversations c WHERE c.id = ?`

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
    if (!stopped && customer.kind === 'guest') {
      const result = await trx.rawQuery(MAY_START, [customer.visitorId, conversation.id])
      if (result.rows[0]?.may !== true) {
        throw new DomainError('EMAIL_NOT_VERIFIED', {
          detail: 'Confirm your email to start these emails again.',
        })
      }
    }
    await setCustomerEmailsStopped(trx, conversation.id, stopped)
  })
  return { stopped }
}
