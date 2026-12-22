import { InvariantViolation } from '#exceptions/programming_errors'
import type { ChatCustomer } from '#modules/messaging/queries'
import { rateLimitKey, rateLimiter, type RateLimitName } from '#modules/platform/rate_limits'

/*
 * The limits on chat's messages (docs/06 §9.1, §13.8 "Limits on messages"; 00 A-77; chat part C6,
 * proposed). Each message write calls one of these once its body is valid and before its action,
 * so before anything the request names is looked up and outside any transaction (the limiter's
 * store takes a connection of its own). They count attempts, so a retry, a chat that is not the
 * caller's and a refusal in the chat take a point too, and nothing is given back. The minute is
 * taken first: past it `consume` throws the limiter's `E_TOO_MANY_REQUESTS` (429 `RATE_LIMITED`
 * with `Retry-After`) and the day is not touched.
 *
 * These are the limits that follow the caller. A guest's messages in one conversation have one
 * more, `chat_message_chat`, which the action takes once it has found the conversation
 * (messaging/internal/chat_message_limit.ts).
 */
const take = (name: RateLimitName, id: string) => rateLimiter(name).consume(rateLimitKey(name, id))

/*
 * For `sendMessage` and `startConversation`. A signed-in user is counted on the user ID; a guest,
 * a browser that no row names yet included, on the hex of its `dn_chat` token's hash, so a first
 * start counts on the cookie it is about to get.
 */
export async function takeCustomerMessagePoint(
  customer: ChatCustomer | { kind: 'new_guest' },
  guestTokenHash: Buffer | null
): Promise<void> {
  let id: string
  if (customer.kind === 'user') {
    id = customer.userId
  } else {
    if (!guestTokenHash) throw new InvariantViolation('a guest message has no token for its limits')
    id = guestTokenHash.toString('hex')
  }
  await take('chat_message', id)
  await take('chat_message_day', id)
}

// For `sendShopMessage`: the member's own, whichever shop and chat it is.
export async function takeShopMessagePoint(userId: string): Promise<void> {
  await take('chat_message_shop', userId)
  await take('chat_message_shop_day', userId)
}
