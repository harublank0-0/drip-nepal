import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DomainError } from '#exceptions/domain_error'
import type { ChatCustomer } from '#modules/messaging/domain/chat_customer'
import { whereCustomer } from '#modules/messaging/internal/customer_scope'
import {
  conversationChannel,
  conversationInScope,
  shopInboxChannel,
  type ConversationScope,
} from '#modules/messaging/queries'
import { broadcastAfterCommit } from '#modules/platform/live'
import { withTx } from '#modules/platform/tx'

/*
 * A block, set or lifted (`blockConversation`, `unblockConversation`, `blockShopConversation` and
 * `unblockShopConversation`; docs/06 §13.8 "Blocking"; 04a §14.4; 07 §4.6 "Whom a shop's block
 * follows"; 01 AC-FR-SHOP-015-7, 02 J-21; chat part C6, proposed): one side of a conversation stops
 * the writing in it, or lets it go on. The controller has checked the caller, or the permission and
 * the gate, then the chat switch, the query and the body. `scope` is the caller's, and names the
 * side whose own block this is: nobody sets or lifts the other's. Neither side is asked for the
 * shop's status, since a block takes nothing from anybody. What a block refuses is
 * `internal/blocks.ts`, and whom a shop's block follows, `whereCustomer`.
 *
 * In one transaction:
 *
 * 1. The conversation in `scope`, locked, else 404 `NOT_FOUND` with the body of an unknown ID
 *    (T-SEC-001, T-SEC-006, T-SEC-046).
 *    - The shop's block is on this one conversation: the shop is not told which of its other chats
 *      are the same person's.
 *    - The customer's is of the shop: every conversation with that shop which they reach is locked,
 *      `ORDER BY id FOR UPDATE`, and changed with it. The shop is found by a plain read first, so
 *      the named one must still be among those locked: a caller that lost it meanwhile gets the
 *      404.
 * 2. The side's column gets the time, `clock_timestamp()`, or is cleared, in a statement of its own
 *    after the lock. Only a row that needs it changes, so a repeat keeps the first time.
 * 3. For the shop's block that statement also settles `shop_block_follows_customer`, once: whether
 *    whoever writes there on the customer's side has shown who they are. It is a second statement
 *    so that it sees what the transaction it waited for has committed (`READ COMMITTED`): a
 *    take-over, a move into an account, a right email code. `guest_email_proved_at` is not asked,
 *    since a right code marks every chat under the address, a stranger's too. Lifting clears the
 *    answer.
 * 4. For each conversation that changed, `{ type: 'blocked', conversation_id }` goes after the
 *    commit to both channels. A repeat sends nothing.
 *
 * Why it does not deadlock (04a §14.4 "Locks"):
 *
 * - The shop's block holds one conversation's row and waits for no other row after it. The
 *   browser's row, its openings and the account's messages are plain reads, and no foreign key
 *   changes, so it never waits for the browser's row that a guest's send, a press or a right code
 *   holds.
 * - The customer's takes several, in `id` order, as a move into an account
 *   (`adoptGuestConversations`), a right code (`verifyChatCode`) and the delete of a browser's row
 *   (`forgetChatVisitor`) do, so two of these queue on the first row they share. Those that take
 *   the browser's row take it first, and the block never asks for it.
 * - A send, a read mark and a press hold one conversation's row, and ask for no second one: the
 *   question about the customer's other chats, `blockedByShop`, is a plain read.
 *   `checkMessageWaiting` takes the shop's row of `shop_chat_emails` or the address's advisory lock
 *   after its conversation, and a block takes neither.
 * - A start takes the advisory lock of its pair, which nobody else takes, and then its newest
 *   conversation. Only when that one left its caller while the start waited does it go on to an older
 *   one while it still holds the first, against the order of `id`. That is the accepted case that
 *   `startConversation` describes: `withTx` runs the transaction that PostgreSQL stopped once more.
 */
export type SetConversationBlockCommand = {
  scope: ConversationScope
  conversationId: string
  blocked: boolean
}

// The statements are fixed text: no column name is ever built from a value.
const SET_SHOP_BLOCK = `UPDATE conversations c
     SET shop_blocked_at = clock_timestamp(),
         shop_block_follows_customer = CASE WHEN c.customer_user_id IS NOT NULL
           THEN EXISTS (SELECT 1 FROM conversation_messages m
                         WHERE m.conversation_id = c.id AND m.author_side = 'customer'
                           AND m.author_user_id = c.customer_user_id)
           ELSE EXISTS (SELECT 1 FROM chat_visitors v
                         WHERE v.id = c.started_visitor_id
                           AND (v.verified_email = c.guest_email
                             OR EXISTS (SELECT 1 FROM chat_visitor_openings o
                                         WHERE o.visitor_id = v.id AND o.conversation_id = c.id)))
         END
   WHERE c.id = ? AND c.shop_blocked_at IS NULL
  RETURNING c.id`

const LIFT_SHOP_BLOCK = `UPDATE conversations
     SET shop_blocked_at = NULL, shop_block_follows_customer = false
   WHERE id = ? AND shop_blocked_at IS NOT NULL
  RETURNING id`

const SET_CUSTOMER_BLOCK = `UPDATE conversations SET customer_blocked_at = clock_timestamp()
   WHERE id = ANY(?::uuid[]) AND customer_blocked_at IS NULL
  RETURNING id`

const LIFT_CUSTOMER_BLOCK = `UPDATE conversations SET customer_blocked_at = NULL
   WHERE id = ANY(?::uuid[]) AND customer_blocked_at IS NOT NULL
  RETURNING id`

type Changed = { shopId: string; ids: string[] }

export async function setConversationBlock(command: SetConversationBlockCommand): Promise<void> {
  const { scope, conversationId, blocked } = command
  await withTx(async (trx) => {
    const changed =
      'customer' in scope
        ? await byCustomer(trx, scope.customer, conversationId, blocked)
        : await byShop(trx, scope.shopId, conversationId, blocked)
    for (const id of changed.ids) {
      const signal = { type: 'blocked', conversation_id: id }
      broadcastAfterCommit(trx, shopInboxChannel(changed.shopId), signal)
      broadcastAfterCommit(trx, conversationChannel(id), signal)
    }
  })
}

async function byShop(
  trx: TransactionClientContract,
  shopId: string,
  conversationId: string,
  blocked: boolean
): Promise<Changed> {
  const conversation = await conversationInScope({ shopId }, conversationId, {
    client: trx,
    lock: true,
  })
  if (!conversation) throw new DomainError('NOT_FOUND')
  return changedBy(trx, shopId, blocked ? SET_SHOP_BLOCK : LIFT_SHOP_BLOCK, conversation.id)
}

async function byCustomer(
  trx: TransactionClientContract,
  customer: ChatCustomer,
  conversationId: string,
  blocked: boolean
): Promise<Changed> {
  const named = await conversationInScope({ customer }, conversationId, { client: trx })
  if (!named) throw new DomainError('NOT_FOUND')
  const theirs = trx.from('conversations').where('shop_id', named.shopId)
  whereCustomer(theirs, customer)
  const locked: { id: string }[] = await theirs.orderBy('id').forUpdate().select('id')
  const ids = locked.map((row) => row.id)
  if (!ids.includes(named.id)) throw new DomainError('NOT_FOUND')
  return changedBy(trx, named.shopId, blocked ? SET_CUSTOMER_BLOCK : LIFT_CUSTOMER_BLOCK, ids)
}

async function changedBy(
  trx: TransactionClientContract,
  shopId: string,
  statement: string,
  target: string | string[]
): Promise<Changed> {
  const result: { rows: { id: string }[] } = await trx.rawQuery(statement, [target])
  return { shopId, ids: result.rows.map((row) => row.id) }
}
