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
 * A row of `conversationMessages` as the shop's answers and its Messages page show it: the card of an
 * `item` row made for the reader (an order card links the reader's own order page), so the operation
 * and the page's props cannot differ (docs/09 §3.9).
 */
export function messageWithItemJson(
  row: ConversationMessageWithItem,
  reader: CardReader,
  mediaBase: string
): ConversationMessageJson {
  return messageJson(row, row.item ? itemCardJson(row.item, reader, mediaBase) : null)
}
