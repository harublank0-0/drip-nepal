import db from '@adonisjs/lucid/services/db'
import { memberRoutesOpen } from '#shared/ui/shop_access'
import type { MessageAuthorSide, MessageKind } from '#modules/messaging/domain/vocabularies'
import { shopMay } from '#modules/shops/permissions'
import { sellerContextById } from '#modules/shops/queries'

/*
 * The `messaging` module's reads for other layers (docs/03 §4.4, proposed;
 * docs/01 FR-SHOP-015, proposed: customers, guests among them, chat with a
 * shop). It holds the names of the live-update channels, the decision a
 * shop's inbox channel needs and, since chat part C2, the reads of the
 * conversation tables.
 */

// The channel a shop's seller follows to hear that its inbox changed. The
// signal carries IDs only, never message text (docs/07 §4.5).
export const SHOP_INBOX_CHANNEL = 'chat/shops/:shopId'

export function shopInboxChannel(shopId: string) {
  return `chat/shops/${shopId}`
}

// The channel the customer of one conversation follows to hear that it changed (docs/07 §4.5).
export const CONVERSATION_CHANNEL = 'chat/conversations/:conversationId'

export function conversationChannel(conversationId: string) {
  return `chat/conversations/${conversationId}`
}

/*
 * One row of `conversation_messages` as the answers show it (docs/04a §14.5):
 * the author's side but never the author's user, and the references of a card,
 * which the item-card read of a later operation resolves. `createdAt` is a
 * JavaScript time, so it keeps milliseconds: the stored time has microseconds.
 */
export type ConversationMessageRow = {
  id: string
  side: MessageAuthorSide
  kind: MessageKind
  body: string | null
  productId: string | null
  shopOrderId: string | null
  createdAt: Date
}

/*
 * Whose conversations a read may reach: the customer's own, or the shop's
 * (the shop resolved from the path, never from input). The scope is in the
 * query itself, so a message of another customer's or another shop's
 * conversation is simply not found (docs/07 §4.6, T-SEC-006; T-SEC-001).
 */
export type ConversationScope = { customerUserId: string } | { shopId: string }

/*
 * A message of a conversation by its ID, within `scope`, or null.
 * `startConversation` and `sendMessage` read the message their own transaction
 * wrote or found, to answer it.
 */
export async function conversationMessage(
  scope: ConversationScope,
  conversationId: string,
  messageId: string
): Promise<ConversationMessageRow | null> {
  const query = db
    .from('conversation_messages as m')
    .join('conversations as c', 'c.id', 'm.conversation_id')
    .where('m.id', messageId)
    .where('m.conversation_id', conversationId)
  if ('customerUserId' in scope) query.where('c.customer_user_id', scope.customerUserId)
  else query.where('c.shop_id', scope.shopId)
  const row = await query
    .select(
      'm.id',
      'm.author_side',
      'm.kind',
      'm.body',
      'm.product_id',
      'm.shop_order_id',
      'm.created_at'
    )
    .first()
  if (!row) return null
  return {
    id: row.id,
    side: row.author_side,
    kind: row.kind,
    body: row.body,
    productId: row.product_id,
    shopOrderId: row.shop_order_id,
    createdAt: row.created_at,
  }
}

/*
 * Whether `userId` may follow the inbox channel of shop `shopId` (docs/07
 * §4.5; T-SHOP-011): the caller is the shop's owner or an `active` member,
 * holds `shop.messages.reply`, and the shop's status leaves the `shop.member`
 * column open (`memberRoutesOpen`: `active` and `suspended` in either mode;
 * the owner only while `pending_review` or `rejected`; nobody once `closed`).
 * An unknown shop, a malformed ID, a stranger and a removed member all answer
 * false alike, so the answer does not say which shop IDs exist (T-SEC-001).
 */
export async function shopInboxFollowable(userId: string, shopId: string) {
  const shop = await sellerContextById(shopId, userId)
  if (!shop) return false
  return shopMay(shop.actor, 'shop.messages.reply') && memberRoutesOpen(shop.status, shop.actor)
}
