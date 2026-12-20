/*
 * The numbers of chat's reply emails (docs/06 §13.8 "Reply emails"; 07 §4.6 "What proves a guest's
 * address"; chat part C4), all [Assumption A-73] (docs/00 §6). They live here and nowhere
 * else, so a change of one is a change of this file and of the row that owns it. The life of an
 * emailed link, `CHAT_LINK_DAYS`, is in `chat_link.ts`. There is no setting for them: `chat_enabled`
 * is the switch that stops every chat email at once.
 */

// An email goes for a message that is still unread after 10 minutes.
export const WAITING_DELAY_SECONDS = 600

// At most one email an hour: to a customer for each chat, to a shop for all its chats.
export const WAITING_GAP_SECONDS = 3600

// At most 3 emails to an address that nobody has proved, its guest chats and an account's together.
export const UNPROVED_EMAILS_MAX = 3

// The shop's email names at most 5 chats, and says how many more wait.
export const SHOP_EMAIL_CHATS_MAX = 5

/*
 * The key of a check in its `stately` queue (docs/03 §9 "Queue policies"): one check waits for
 * each conversation and each side to tell. The send of a new message and the check's own
 * postponement both use it, so they cannot name two keys for one side.
 */
export const waitingCheckKey = (conversationId: string, side: 'customer' | 'shop') =>
  `${conversationId}:${side}`
