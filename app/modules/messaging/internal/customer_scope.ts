import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { ChainableContract } from '@adonisjs/lucid/types/querybuilder'
import type { ChatCustomer } from '#modules/messaging/domain/chat_customer'

/*
 * The one place that says which conversations a customer reaches (docs/07 §4.6 "Conversations and
 * messages" and "Guests in chat", `T-SEC-046`; docs/04a §14.4; chat part C3). Every customer
 * read, write, read mark, retry lookup and live-channel check of `messaging` takes it from here,
 * so any other conversation is not found, which the callers answer as an unknown ID (`T-SEC-006`).
 * A source check (`tests/functional/messaging/guest_scope.spec.ts`) fails when another file names
 * the customer columns in a query.
 *
 * - A signed-in user reaches the conversations of their account, and no other.
 * - A guest browser reaches a conversation that has no account and that it started
 *   (`started_visitor_id`) or whose `guest_email` is the email it has verified. The email term
 *   exists only for a browser that has verified one, so a browser without one never compares
 *   `guest_email`. The conversation of an account that moved a guest's chats has no guest column
 *   and an account, so no guest reaches it.
 *
 * Only values the server read from its own rows go in, as bindings: the user's ID, the visitor's
 * ID and the verified email (`citext`, so the comparison ignores case, and no cast is needed).
 * `alias` is the table's alias in the caller's query.
 *
 * The rule has one write, the take-over (docs/07 §4.6 "An email that a guest types is not proved"),
 * since it is the rule's own consequence: a guest's email is not proved when it is typed, so a
 * conversation under an address may have been started by somebody else, and the browser that has
 * proved the address, when it reaches the conversation only through it, becomes its
 * `started_visitor_id` before it writes there. The browser that started it loses it. The start and
 * the send call `takeOverConversation` in the transaction that holds the conversation's row,
 * after the checks that may refuse them and before the message, so a read, a read mark, a retry
 * and a refused write take nothing over. The same `UPDATE` marks the conversation as proved
 * (`guest_email_proved_at`, docs/07 §4.6 "What proves a guest's address"; chat part C4): the
 * browser has shown that it holds the address, which the take-over means and a stranger's browser
 * cannot do. It keeps an earlier mark.
 */
export function whereCustomer(query: ChainableContract, customer: ChatCustomer, alias?: string) {
  const column = (name: string) => (alias ? `${alias}.${name}` : name)
  if (customer.kind === 'user') {
    query.where(column('customer_user_id'), customer.userId)
    return
  }
  query.whereNull(column('customer_user_id')).where((started) => {
    started.where(column('started_visitor_id'), customer.visitorId)
    if (customer.verifiedEmail !== null) {
      started.orWhere(column('guest_email'), customer.verifiedEmail)
    }
  })
}

/*
 * The take-over: the conversation, which the caller has locked in its own scope, becomes the
 * guest's own, when the guest reaches it only through the email its browser has verified. One
 * `UPDATE` in the same scope (`whereCustomer`), which asks that the conversation is not the
 * browser's already, so it changes nothing for a conversation that the browser started or took
 * over. A browser with no verified email, and a signed-in user, take nothing over. Setting the
 * column takes the browser's row through the foreign key, which the caller already holds
 * (`lockVisitor`).
 */
export async function takeOverConversation(
  trx: TransactionClientContract,
  conversationId: string,
  customer: ChatCustomer
): Promise<void> {
  if (customer.kind !== 'guest' || customer.verifiedEmail === null) return
  const query = trx.from('conversations').where('id', conversationId)
  whereCustomer(query, customer)
  await query.whereRaw('started_visitor_id IS DISTINCT FROM ?', [customer.visitorId]).update({
    started_visitor_id: customer.visitorId,
    guest_email_proved_at: trx.knexRawQuery('COALESCE(guest_email_proved_at, now())'),
  })
}
