import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import { DomainError } from '#exceptions/domain_error'
import type { ChatCustomer } from '#modules/messaging/domain/chat_customer'
import type { MessageAuthorSide } from '#modules/messaging/domain/vocabularies'
import { whereCustomer } from '#modules/messaging/internal/customer_scope'

/*
 * What a block refuses (docs/06 §13.8 "Blocking"; 07 §4.6 "Whom a shop's block follows"; chat part
 * C6): while either side has blocked a conversation neither writes in it, and a customer whom a
 * shop has blocked in one conversation writes in none of theirs with that shop. The five writes ask
 * here, a send and a start under the row's lock that they keep until their commit, so that a
 * message is stored before the block or refused, and never after it. The block itself is
 * `setConversationBlock`.
 */
export type ChatBlock = 'customer' | 'shop'

// The refusal names the side whose block it is, and nothing else: not since when, nor by which member.
const chatBlocked = (by: ChatBlock) =>
  new DomainError('CHAT_BLOCKED', {
    detail: "Messages can't be sent in this chat.",
    extensions: { blocked_by: by },
  })

/*
 * The refusal for a caller of `side`, or nothing when the conversation is open to it. With both
 * blocks standing it names the caller's own, the one that the caller can lift.
 */
export function assertNotBlocked(
  row: { shopBlocked: boolean; customerBlocked: boolean },
  side: MessageAuthorSide
): void {
  const own = side === 'customer' ? row.customerBlocked : row.shopBlocked
  if (own) throw chatBlocked(side)
  if (row.customerBlocked || row.shopBlocked) {
    throw chatBlocked(side === 'customer' ? 'shop' : 'customer')
  }
}

/*
 * Whether the shop has blocked any conversation of this customer with it: the customer's own rule
 * (`whereCustomer`), so a conversation whose block does not follow them, or that they only opened
 * by a link, is no bar to another of theirs. A plain read: it waits for no row of a second
 * conversation, so a send never holds one and waits for another, and a message under way in
 * another chat at the very moment of the block may still be stored (docs/06 §13.8).
 */
export async function blockedByShop(
  client: QueryClientContract,
  customer: ChatCustomer,
  shopId: string
): Promise<boolean> {
  const blocked = client
    .from('conversations')
    .where('shop_id', shopId)
    .whereNotNull('shop_blocked_at')
  whereCustomer(blocked, customer)
  const row: { id: string } | null = await blocked.select('id').first()
  return row !== null
}

/*
 * The check of a customer's three writes (`sendMessage`, `startConversation`, `createChatPhoto`):
 * the conversation it goes into, and then the shop's block in any other of theirs, which the shop's
 * own list does not say, since it is not told that two chats are one person's (docs/07 §5.2 rule
 * 5).
 */
export async function assertCustomerMayWrite(
  client: QueryClientContract,
  customer: ChatCustomer,
  conversation: { shopId: string; shopBlocked: boolean; customerBlocked: boolean }
): Promise<void> {
  assertNotBlocked(conversation, 'customer')
  if (await blockedByShop(client, customer, conversation.shopId)) throw chatBlocked('shop')
}
