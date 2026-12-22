/*
 * The pieces of SQL that the lists of conversations and the reply emails share (docs/04a §14.4;
 * docs/06 §13.8 "Reply emails"; chat part C4), moved here from `queries.ts` unchanged. None of them
 * reads a message's text: the reads that do stay in `queries.ts`, so nothing that uses this file
 * can print a message.
 */

/*
 * The newest `item` row of the conversation, for its card: a lateral join, one index probe per
 * listed conversation on `conversation_messages_conversation_idx`. No side differs: the shop sees
 * what the customer sees of the thread.
 */
export const LATEST_CARD_JOIN = `LEFT JOIN LATERAL (
         SELECT m.product_id, m.shop_order_id
           FROM conversation_messages m
          WHERE m.conversation_id = c.id AND m.kind = 'item'
          ORDER BY m.created_at DESC, m.id DESC
          LIMIT 1) card ON true`

/*
 * A shop message newer than the customer's read mark, or one the customer never read: `unread` in
 * the customer's list (`myConversations`) and the count of the shared `chat` prop
 * (`customerChatSummary`). The two stored times are compared as they are, so the microseconds
 * count. A conversation holds a shop message only once the shop has answered
 * (`last_shop_message_at` is null before).
 */
export const CUSTOMER_UNREAD_SQL = `(c.last_shop_message_at IS NOT NULL
          AND (c.customer_read_at IS NULL OR c.last_shop_message_at > c.customer_read_at))`

// Neither side's block stands (chat part C6): a blocked chat is in no reply email, of either side.
export const NOT_BLOCKED_SQL = `(c.shop_blocked_at IS NULL AND c.customer_blocked_at IS NULL)`

/*
 * A customer message newer than the shop's read mark, or a shop that has not read at all: a message
 * waits. The shop's reply email counts and lists by this one, since a mark of a member's own is
 * nothing to email about (docs/06 §13.8 "Mark as unread"; chat part C6).
 */
export const SHOP_WAITING_SQL = `(c.shop_read_at IS NULL OR c.last_customer_message_at > c.shop_read_at)`

// What the shop sees as unread, in its list, the `unread` filter and the sidebar's count: a message waits, or a member marked the chat.
export const SHOP_UNREAD_SQL = `(c.shop_marked_unread_at IS NOT NULL OR ${SHOP_WAITING_SQL})`
