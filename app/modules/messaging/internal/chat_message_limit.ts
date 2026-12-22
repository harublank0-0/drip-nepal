import { rateLimitKey, rateLimiter } from '#modules/platform/rate_limits'

/*
 * The limit on a guest's messages in one conversation (docs/06 §9.1 `chat_message_chat`
 * (proposed), §13.8 "Limits on messages"; 00 A-77; chat part C6). The two limits of a guest are
 * keyed on its cookie, and a new cookie is a new count: one emailed link makes any number of
 * browsers that all reach its chat. So the chat has a count of its own, which every guest who
 * writes in it shares. An account takes none: its counts follow the person.
 *
 * `sendMessage` and a start that reuses a conversation take it, after a plain read has found the
 * conversation in the caller's scope, so nobody uses up a chat they do not reach, and before their
 * transaction: the limiter's store takes a connection of its own. `conversationId` is the one the
 * read answered, the row's own, so no other spelling of a UUID makes a second count.
 * Attempts count and no point goes back; past the limit `consume` throws the limiter's
 * `E_TOO_MANY_REQUESTS` (429 `RATE_LIMITED` with `Retry-After`).
 */
export async function takeChatMessagePoint(conversationId: string): Promise<void> {
  await rateLimiter('chat_message_chat').consume(rateLimitKey('chat_message_chat', conversationId))
}
