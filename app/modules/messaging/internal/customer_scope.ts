import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { ChainableContract } from '@adonisjs/lucid/types/querybuilder'
import type { ChatCustomer } from '#modules/messaging/domain/chat_customer'
import { CHAT_LINK_DAYS } from '#modules/messaging/domain/chat_link'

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
 *   (`started_visitor_id`), or whose `guest_email` is the email it has verified, or that a link in
 *   an email has opened in it (docs/07 §4.6 "A link in an email opens one chat"; chat part C4). The
 *   email term exists only for a browser that has verified one, so a browser without one never
 *   compares `guest_email`, and the third, by the conversation's ID, only for a browser in which a
 *   link has opened one. The conversation of an account that moved a guest's chats has no guest
 *   column and an account, so no guest reaches it, whatever a link has opened before.
 * - A conversation that the shop has blocked (docs/07 §4.6 "Whom a shop's block follows"; chat part
 *   C6) is reached by the browser that holds it, whose term carries no condition, so that it reads
 *   the chat and is refused its writes. The account and a verified email reach it only when the
 *   block follows the customer (`openToOwner`), which `setConversationBlock` settles when it is
 *   set. For them a chat that a stranger wrote under their address is no chat of theirs while it is
 *   blocked: were it, the block would keep the address's owner out of the shop. A link reaches no
 *   blocked conversation at all, whomever the block follows: whoever was only given one would
 *   otherwise be refused in their own chats with the shop (`blockedByShop`).
 *
 * Only values the server read from its own rows go in, as bindings: the user's ID, the visitor's
 * ID, the verified email (`citext`, so the comparison ignores case, and no cast is needed) and the
 * opened IDs. Those are bound and not read here by a subquery, which inside the `OR` would cost the
 * query its indexes. `alias` is the table's alias in the caller's query.
 *
 * The rule has two writes, and both are its own consequences. The first is the take-over (docs/07
 * §4.6 "An email that a guest types is not proved", "What a write through a link does"): a guest's
 * email is not proved when it is typed, so a conversation under an address may have been started by
 * somebody else, and the browser that reaches it only through its verified email or through a link
 * becomes its `started_visitor_id` before it writes there. The browser that started it loses it, and
 * the writer keeps it when the link's time is over. The start and the send call
 * `takeOverConversation` in the transaction that holds the conversation's row, after the checks that
 * may refuse them and before the message, so a read, a read mark, a retry and a refused write take
 * nothing over. The same `UPDATE` marks the conversation as proved (`guest_email_proved_at`, docs/07
 * §4.6 "What proves a guest's address"; chat part C4): the browser has shown that it holds the
 * address or its email, which the take-over means and a stranger's browser cannot do. It keeps an
 * earlier mark. The second write is `openConversationTo`, the press on an emailed link: the one
 * place that gives a browser a conversation it did not reach.
 */
export function whereCustomer(query: ChainableContract, customer: ChatCustomer, alias?: string) {
  const column = (name: string) => (alias ? `${alias}.${name}` : name)
  if (customer.kind === 'user') {
    query.where(column('customer_user_id'), customer.userId).whereRaw(openToOwner(alias))
    return
  }
  const { openedIds, verifiedEmail } = customer
  query.whereNull(column('customer_user_id')).where((reached) => {
    reached.where(column('started_visitor_id'), customer.visitorId)
    if (verifiedEmail !== null) {
      reached.orWhere((proved) => {
        proved.where(column('guest_email'), verifiedEmail).whereRaw(openToOwner(alias))
      })
    }
    if (openedIds.length > 0) {
      reached.orWhere((opened) => {
        opened.whereIn(column('id'), [...openedIds]).whereNull(column('shop_blocked_at'))
      })
    }
  })
}

/*
 * The condition on a shop's block for everybody whose claim is an account or an address: no block
 * stands, or it follows the customer. Fixed SQL with the caller's own alias, the one text of the
 * condition: the statements that find a guest's chats by a verified address take it too, the move
 * into an account (`adoptGuestConversations`), the page of an emailed link (`chatLinkTarget`) and
 * the job of an email code (`chatCodeEmail`).
 */
export function openToOwner(alias?: string): string {
  const prefix = alias ? `${alias}.` : ''
  return `(${prefix}shop_blocked_at IS NULL OR ${prefix}shop_block_follows_customer)`
}

/*
 * Whether a guest's browser has shown that it holds the address of the conversation `c`: it has
 * verified the email that was typed there, or has opened this chat by a link in an email, whatever
 * the link's end. Typing an address shows nothing. `visitor` is where the browser's ID stands in the
 * caller's statement: the one that holds the chat (whom a shop's block follows, docs/07 §4.6), or a
 * binding for the caller's own (who may start the emails again, docs/06 §13.8 "From inside chat").
 */
export function shownAddressSql(visitor: 'c.started_visitor_id' | '?'): string {
  return `EXISTS (SELECT 1 FROM chat_visitors v
                   WHERE v.id = ${visitor}
                     AND (v.verified_email = c.guest_email
                       OR EXISTS (SELECT 1 FROM chat_visitor_openings o
                                   WHERE o.visitor_id = v.id AND o.conversation_id = c.id)))`
}

/*
 * Whether a guest browser may reach a conversation that another browser started: it has a verified
 * email, or a link in an email has opened one in it. Only such a browser can take a conversation
 * over, so only its send locks the browser's row first (docs/04a §14.4 "Locks").
 */
export const mayTakeOver = (guest: Extract<ChatCustomer, { kind: 'guest' }>): boolean =>
  guest.verifiedEmail !== null || guest.openedIds.length > 0

/*
 * The take-over: the conversation, which the caller has locked in its own scope, becomes the
 * guest's own, when the guest reaches it only through the email its browser has verified or through
 * a link in an email. One `UPDATE` in the same scope (`whereCustomer`), which asks that the
 * conversation is not the browser's already, so it changes nothing for a conversation that the
 * browser started or took over. A browser with neither, and a signed-in user, take nothing over.
 * Setting the column takes the browser's row through the foreign key, which the caller already
 * holds (`lockVisitor`).
 */
export async function takeOverConversation(
  trx: TransactionClientContract,
  conversationId: string,
  customer: ChatCustomer
): Promise<void> {
  if (customer.kind !== 'guest' || !mayTakeOver(customer)) return
  const query = trx.from('conversations').where('id', conversationId)
  whereCustomer(query, customer)
  await query.whereRaw('started_visitor_id IS DISTINCT FROM ?', [customer.visitorId]).update({
    started_visitor_id: customer.visitorId,
    guest_email_proved_at: trx.knexRawQuery('COALESCE(guest_email_proved_at, now())'),
  })
}

/*
 * The press on a link in an email (`openChatLink`; docs/07 §4.6 "A link in an email opens one chat",
 * 04a §14.8): the one conversation opens in the browser `visitorId`, and no other. The caller holds
 * the browser's row (`lockVisitor`, `key_share`) and has verified the link, whose own expiry is
 * `expiresAt`. False, with nothing written, when the conversation is gone, has an account or is
 * blocked by the shop by then: it is locked `FOR UPDATE` while it has neither, so a press that
 * waited for a move into an account or for a block finds nothing (`READ COMMITTED`). An account's
 * conversation never opens by a link alone, and a blocked one opens by none, whomever the block
 * follows (docs/07 §4.6 "Whom a shop's block follows"; chat part C6).
 *
 * The opening lasts to the link's expiry and never longer than `CHAT_LINK_DAYS` from now, whatever
 * the link says, so a forged one does not outlive a new key by more than that. `GREATEST` keeps the
 * later end, so an older link pressed after a newer one shortens nothing. The browser's verified
 * email stays as it is, and the conversation stays its starter's: only a message takes it over.
 *
 * False too when that end has passed already, and then the caller rolls back: the link was valid by
 * the application's clock, but every read of an opening asks the database's, which may be ahead, or
 * the press may have waited for the conversation's row past the link's last second. Such an opening
 * would answer "open" and reach nothing. `clock_timestamp()` is the time of the statement, where
 * `now()` is the start of the transaction, before that wait.
 *
 * The press also proves the typed address for this conversation (docs/07 §4.6 "What proves a guest's
 * address"): whoever presses has the email that was sent to it. One that is proved already keeps its
 * time, and its row is not written again.
 */
const ADD_OPENING = `INSERT INTO chat_visitor_openings (visitor_id, conversation_id, expires_at)
  VALUES (?, ?, LEAST(?::timestamptz, now() + make_interval(days => ?)))
  ON CONFLICT (visitor_id, conversation_id)
  DO UPDATE SET expires_at = GREATEST(chat_visitor_openings.expires_at, EXCLUDED.expires_at)
  RETURNING chat_visitor_openings.expires_at > clock_timestamp() AS is_open`

const PROVE_CONVERSATION = `UPDATE conversations
     SET guest_email_proved_at = now()
   WHERE id = ? AND guest_email_proved_at IS NULL`

export async function openConversationTo(
  trx: TransactionClientContract,
  input: { conversationId: string; visitorId: string; expiresAt: Date }
): Promise<boolean> {
  const conversation: { id: string } | null = await trx
    .from('conversations')
    .where('id', input.conversationId)
    .whereNull('customer_user_id')
    .whereNull('shop_blocked_at')
    .forUpdate()
    .select('id')
    .first()
  if (!conversation) return false
  const opening = await trx.rawQuery(ADD_OPENING, [
    input.visitorId,
    conversation.id,
    input.expiresAt,
    CHAT_LINK_DAYS,
  ])
  if (opening.rows[0].is_open !== true) return false
  await trx.rawQuery(PROVE_CONVERSATION, [conversation.id])
  return true
}
