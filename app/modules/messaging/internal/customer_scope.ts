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
