/*
 * The CHECK value lists of `conversations` and `conversation_messages`
 * (docs/04a §14.4, §14.5), each in the order of its constraint. T-ARCH-011
 * fails if a list and its array differ (docs/04 §2.4).
 */

// `conversations.started_from`, `conversations_started_from_check`: the
// `entry_point` of the `startConversation` that created the conversation.
export const CONVERSATION_STARTED_FROM = ['product', 'order', 'cart', 'checkout'] as const
export type ConversationStartedFrom = (typeof CONVERSATION_STARTED_FROM)[number]

// `conversation_messages.author_side`, `conversation_messages_side_check`; also
// `conversation_photos.side`, `conversation_photos_side_check` (chat part C5): the side that
// uploaded a photo, which is the side of the message that holds it.
export const MESSAGE_AUTHOR_SIDES = ['customer', 'shop'] as const
export type MessageAuthorSide = (typeof MESSAGE_AUTHOR_SIDES)[number]

// `conversation_messages.kind`, `conversation_messages_kind_check`: a text
// message, or an item card (a product or a shop order the question is about).
export const MESSAGE_KINDS = ['message', 'item'] as const
export type MessageKind = (typeof MESSAGE_KINDS)[number]
