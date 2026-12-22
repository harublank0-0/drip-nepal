import type { CustomerConversationRow } from '#modules/messaging/queries'
import {
  itemCardJson,
  type CardReader,
  type ChatItemCardJson,
} from '#transformers/messaging/item_card_json'

/*
 * One conversation as its customer lists it (docs/06 §13.8 `listMyConversations`, openapi
 * `CustomerConversation`; 04a §14.4; chat parts C2, C5 and C6). Twelve members go out and none
 * names a shop member: `shop` (its name, its slug and its page `/shops/{slug}`), `started_from`,
 * `last_message_at`, `last_message_preview` (the newest message's first 120 characters, or null for
 * photos without text), `last_message_photo_count` (how many photos that message was sent with, 0
 * to 5), `unread` (a shop message is newer than the customer's read mark), `shop_read_at` (the time
 * the shop has read up to, which the page shows as "Seen" under the customer's last message once it
 * reaches that message's `created_at`; null until the shop reads) and `latest_item` (the newest
 * card with its live values, made by `itemCardJson` for the reader, a signed-in customer or a guest
 * browser, whose order cards link what that reader may open, or null), and `blocked_by_customer`
 * and `blocked_by_shop` (which side has blocked this conversation: the reader's own block, which
 * they can lift, and the shop's, never since when or by which member; a shop's block in another of
 * their chats with it is not said here, though a send is refused), and `emails_stopped` (whether
 * the customer has stopped the emails about this conversation). Times are the stored times at
 * the milliseconds a JavaScript time keeps, as the messages' are, so "Seen" compares like with
 * like.
 */
export type CustomerConversationJson = {
  id: string
  shop: { name: string; slug: string; url: string }
  started_from: 'product' | 'order' | 'cart' | 'checkout'
  last_message_at: string
  last_message_preview: string | null
  last_message_photo_count: number
  unread: boolean
  shop_read_at: string | null
  latest_item: ChatItemCardJson | null
  blocked_by_customer: boolean
  blocked_by_shop: boolean
  emails_stopped: boolean
}

export function customerConversationJson(
  row: CustomerConversationRow,
  reader: CardReader,
  mediaBase: string
): CustomerConversationJson {
  return {
    id: row.id,
    shop: { name: row.shop.name, slug: row.shop.slug, url: `/shops/${row.shop.slug}` },
    started_from: row.startedFrom,
    last_message_at: row.lastMessageAt.toISOString(),
    last_message_preview: row.lastMessagePreview,
    last_message_photo_count: row.lastMessagePhotoCount,
    unread: row.unread,
    shop_read_at: row.shopReadAt ? row.shopReadAt.toISOString() : null,
    latest_item: row.latestItem ? itemCardJson(row.latestItem, reader, mediaBase) : null,
    blocked_by_customer: row.blockedByCustomer,
    blocked_by_shop: row.blockedByShop,
    emails_stopped: row.emailsStopped,
  }
}
