import type {
  ConversationMessageRow,
  ConversationMessageWithItem,
} from '#modules/messaging/queries'
import {
  itemCardJson,
  type CardReader,
  type ChatItemCardJson,
} from '#transformers/messaging/item_card_json'

/*
 * A message or an item card as the chat answers show it (docs/06 §13.8, openapi
 * `ConversationMessage`; 04a §14.5; chat part C2), for both sides. Six members
 * go out, `id`, `side`, `kind`, `body`, `item` and `created_at`, and never
 * `author_user_id`, so the customer does not learn which member wrote (07 §5.2).
 * A `message` has `body` and a null `item`; an `item` has the card, made by
 * `itemCardJson`, and a null `body`. `created_at` is the stored time at the
 * milliseconds a JavaScript time keeps.
 */
export type ConversationMessageJson = {
  id: string
  side: 'customer' | 'shop'
  kind: 'message' | 'item'
  body: string | null
  item: ChatItemCardJson | null
  created_at: string
}

export function messageJson(
  row: Pick<ConversationMessageRow, 'id' | 'side' | 'kind' | 'body' | 'createdAt'>,
  item: ChatItemCardJson | null = null
): ConversationMessageJson {
  return {
    id: row.id,
    side: row.side,
    kind: row.kind,
    body: row.body,
    item,
    created_at: row.createdAt.toISOString(),
  }
}

/*
 * A message or an item card as the shop reads it (docs/06 §13.8, openapi `ShopConversationMessage`;
 * 07 §5.2 rule 5; chat part C3): the six members of `ConversationMessageJson` and `written_as_guest`,
 * true when the customer's side wrote it without an account and the conversation has one now, so the
 * account's name does not stand over a stranger's words unmarked. The customer's answers use
 * `messageJson` and never have it. The shop's own message is never one (`writtenAsGuest` false).
 */
export type ShopConversationMessageJson = ConversationMessageJson & { written_as_guest: boolean }

export function shopMessageJson(
  row: Pick<ConversationMessageRow, 'id' | 'side' | 'kind' | 'body' | 'createdAt'>,
  item: ChatItemCardJson | null,
  writtenAsGuest: boolean
): ShopConversationMessageJson {
  return { ...messageJson(row, item), written_as_guest: writtenAsGuest }
}

/*
 * A row of `conversationMessages` as the shop's answers and its Messages page show it: the card of an
 * `item` row made for the reader (an order card links the reader's own order page), so the operation
 * and the page's props cannot differ (docs/09 §3.9).
 */
export function shopMessageWithItemJson(
  row: ConversationMessageWithItem,
  reader: CardReader,
  mediaBase: string
): ShopConversationMessageJson {
  return shopMessageJson(
    row,
    row.item ? itemCardJson(row.item, reader, mediaBase) : null,
    row.writtenAsGuest
  )
}
