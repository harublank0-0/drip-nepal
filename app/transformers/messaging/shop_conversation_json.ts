import type { ShopConversationRow } from '#modules/messaging/queries'
import { itemCardJson, type ChatItemCardJson } from '#transformers/messaging/item_card_json'

/*
 * One conversation as its shop lists it (docs/06 §13.8 `listShopConversations`, openapi
 * `ShopConversation`; 04a §14.4; 07 §5.2 rule 5; chat parts C2, C3, C5 and C6). Eleven members go
 * out, and none names the customer beyond a display name and whether they are a guest, or a member
 * of the shop: `customer` (`display_name`, "Ram T." for an account, made by `customerDisplayName`
 * in the read, or the name a guest typed, as typed; and `is_guest`, true for the second, since
 * nothing checks a typed name), `started_from` (which the page draws as a tag where `latest_item`
 * is null, for a conversation started from the cart or the checkout), `last_message_at`,
 * `last_message_preview` (the newest message's first 120 characters, or null for photos without
 * text), `last_message_photo_count` (how many photos that message was sent with), `unread` (a
 * customer message is newer than the shop's read mark, or a member has marked the chat as unread,
 * and the answer does not say which), `customer_read_at` (the time the customer
 * has read up to, which the page shows as "Seen" under the shop's last message once it reaches that
 * message's `created_at`; null until the customer reads) and `latest_item` (the newest card with
 * its live values, made by `itemCardJson` for the shop, so an order card links
 * `/seller/{shopSlug}/orders/{shopOrderNumber}`, or null), and `blocked_by_customer` and
 * `blocked_by_shop` (which side has blocked this conversation: never since when, by which member or
 * whom the shop's block follows, and nothing of the same person's other chats). Never the
 * customer's email, user ID, phone, address or other orders, nor a guest's email, browser or
 * whether the email is verified: the row holds none of them. Times are the stored times at the
 * milliseconds a JavaScript time keeps, as the messages' are, so "Seen" compares like with like.
 */
export type ShopConversationJson = {
  id: string
  customer: { display_name: string; is_guest: boolean }
  started_from: 'product' | 'order' | 'cart' | 'checkout'
  last_message_at: string
  last_message_preview: string | null
  last_message_photo_count: number
  unread: boolean
  customer_read_at: string | null
  latest_item: ChatItemCardJson | null
  blocked_by_customer: boolean
  blocked_by_shop: boolean
}

export function shopConversationJson(
  row: ShopConversationRow,
  shopSlug: string,
  mediaBase: string
): ShopConversationJson {
  return {
    id: row.id,
    customer: { display_name: row.customerDisplayName, is_guest: row.customerIsGuest },
    started_from: row.startedFrom,
    last_message_at: row.lastMessageAt.toISOString(),
    last_message_preview: row.lastMessagePreview,
    last_message_photo_count: row.lastMessagePhotoCount,
    unread: row.unread,
    customer_read_at: row.customerReadAt ? row.customerReadAt.toISOString() : null,
    latest_item: row.latestItem
      ? itemCardJson(row.latestItem, { side: 'shop', shopSlug }, mediaBase)
      : null,
    blocked_by_customer: row.blockedByCustomer,
    blocked_by_shop: row.blockedByShop,
  }
}
