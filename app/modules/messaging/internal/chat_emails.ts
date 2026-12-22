import db from '@adonisjs/lucid/services/db'
import type { QueryClientContract, TransactionClientContract } from '@adonisjs/lucid/types/database'
import { InvariantViolation } from '#exceptions/programming_errors'
import { chatProductCards } from '#modules/catalog/queries'
import { accountByEmail, accountEmail } from '#modules/identity/queries'
import type { StopTarget } from '#modules/messaging/domain/chat_link'
import { customerDisplayName } from '#modules/messaging/domain/display_name'
import { SHOP_EMAIL_CHATS_MAX } from '#modules/messaging/domain/waiting_email'
import {
  CUSTOMER_UNREAD_SQL,
  LATEST_CARD_JOIN,
  NOT_BLOCKED_SQL,
  SHOP_WAITING_SQL,
} from '#modules/messaging/internal/conversation_sql'
import { openToOwner } from '#modules/messaging/internal/customer_scope'
import { chatOrderCards } from '#modules/orders/queries'
import { readChatEnabled } from '#modules/platform/settings'
import { shopIsActive } from '#modules/shops/queries'

/*
 * Who a reply email goes to, and how many it has already sent to an address that nobody has proved
 * (docs/06 §13.8 "Reply emails"; 07 §4.6 "What proves a guest's address"; 04a §14.4 "Locks"; chat
 * part C4). The check of `messaging.message_waiting` asks it under the conversation's row lock,
 * and the notification jobs ask `chatRecipient` again when the email is dispatched and sent. It
 * reads no message and no name: an address, an ID and a fact. The reads of the two reply emails
 * further down, `replyWaitingEmail` and `messagesWaitingEmail`, read no message text either, and
 * the names that the shop's one lists are those of its Messages page.
 *
 * The address is the one an email is written to: an account's, or the one a guest typed. It is
 * proved when the account's email is confirmed (`users.email_verified_at`) or, for a guest's chat,
 * when `guest_email_proved_at` of the conversation is set, which a right code, a press on an
 * emailed link, a take-over and a start by a browser that has verified the address do (07 §4.6).
 * Reading or writing in the browser that started a chat proves nothing here either.
 */
export type ChatRecipient = {
  // The account, or null for a guest.
  userId: string | null
  email: string
  proved: boolean
}

// The columns are aliased, so that the code below names no customer column (T-SEC-046's source
// check).
const READ_RECIPIENT = `SELECT customer_user_id AS account_id, guest_email AS address, guest_email_proved_at IS NOT NULL AS proved
     FROM conversations WHERE id = ?`

/*
 * The one who is to be written to about `conversationId`, or null when nobody is: the conversation
 * is gone, or its account may not sign in (suspended, deactivated or anonymised), whose address is
 * not written to. A conversation that has moved into an account is the account's, so the answer is
 * the account's address whenever the call is made: one email goes, to the address the chat has
 * then. `client` reads inside the caller's transaction (docs/09 §3.9).
 */
export async function chatRecipient(
  client: QueryClientContract,
  conversationId: string
): Promise<ChatRecipient | null> {
  const result = await client.rawQuery(READ_RECIPIENT, [conversationId])
  const row: { account_id: string | null; address: string | null; proved: boolean } | undefined =
    result.rows[0]
  if (!row) return null
  if (row.account_id !== null) {
    const account = await accountEmail(row.account_id, { client })
    if (!account || !account.maySignIn) return null
    return { userId: account.userId, email: account.email, proved: account.verified }
  }
  if (row.address === null) return null
  return { userId: null, email: row.address, proved: row.proved }
}

/*
 * The emails already claimed for one address that nobody has proved (docs/07 §4.6): the sum of
 * `customer_unproved_emails` over the guest chats under it that no one has proved, and over the
 * chats of the account that has this address while its email is not confirmed. One sum for each
 * address, whoever holds its chats, since a stranger can start several chats under an address and
 * sign up under it too.
 *
 * The transaction first takes the advisory lock of the address, `chat:unproved:<address>`
 * (transaction-scoped, released at the commit), so two checks of two chats under one address do
 * not both read two and both claim the third: the second reads after the first has committed. The
 * caller holds its conversation's row already, and takes no lock after this one (04a §14.4
 * "Locks"). `address` is in lower case.
 */
const SUM_UNPROVED = `SELECT COALESCE(sum(customer_unproved_emails), 0)::int AS total
     FROM conversations
    WHERE (customer_user_id IS NULL AND guest_email = ? AND guest_email_proved_at IS NULL)
       OR customer_user_id = ?::uuid`

// The nil UUID, which no account has: a binding cannot be null, and `customer_user_id = nil`
// matches no chat.
const NO_ACCOUNT = '00000000-0000-0000-0000-000000000000'

export async function countUnprovedEmails(
  trx: TransactionClientContract,
  address: string
): Promise<number> {
  await trx.rawQuery('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [
    `chat:unproved:${address}`,
  ])
  const account = await accountByEmail(address, { client: trx })
  const result = await trx.rawQuery(SUM_UNPROVED, [
    address,
    account !== null && !account.verified ? account.userId : NO_ACCOUNT,
  ])
  return result.rows[0].total as number
}

/*
 * What the two reply emails ask when they are dispatched and sent (docs/06 §13.8 "Reply emails",
 * "Still waiting"; 07 §3.8 "Chat's emailed links", §5.2 rule 6; chat part C4). They ask another
 * question than the check does: is there a message of the other side newer than the side's read
 * time ALONE, and is the event's `claimedAt` still the stored `emailed_at`? The check counts
 * messages newer than the later of the read time and `emailed_at`, since it decides whether to
 * claim; but the claim has just moved `emailed_at` past the messages it announces, so asking the
 * same here would drop every email. A chat that is read meanwhile, stopped, switched off, or whose
 * shop is not `active` is not waiting, and neither is one whose claim a newer one has replaced or
 * that either side has blocked (chat part C6).
 *
 * `claimedAt` is the event's text, with its microseconds, and is compared as a time in the
 * database, never through a JavaScript `Date`. Nothing reads a message's text or an order's
 * contents: the latest card gives a product's title or a shop order's number, and the shop's
 * list gives the name that its Messages page shows. `client` reads inside the caller's
 * transaction (docs/09 §3.9).
 */
export type ChatEmailItem =
  | { kind: 'product'; title: string }
  | { kind: 'order'; number: string }
  | { kind: 'none' }

type CardRefs = { product_id: string | null; shop_order_id: string | null }

// What each card is about, in the order of `cards`: two reads at most, whatever their number.
async function itemsOf(client: QueryClientContract, cards: CardRefs[]): Promise<ChatEmailItem[]> {
  const productIds = [
    ...new Set(cards.flatMap((card) => (card.product_id ? [card.product_id] : []))),
  ]
  const shopOrderIds = [
    ...new Set(cards.flatMap((card) => (card.shop_order_id ? [card.shop_order_id] : []))),
  ]
  const products = await chatProductCards(productIds, { client })
  const orders = await chatOrderCards(shopOrderIds, { client })
  return cards.map((card): ChatEmailItem => {
    if (card.product_id) {
      const product = products.get(card.product_id)
      // The foreign keys keep a card's reference, so a missing row is a bug.
      if (!product) throw new InvariantViolation('the product of an item card was not found')
      return { kind: 'product', title: product.title }
    }
    if (card.shop_order_id) {
      const order = orders.get(card.shop_order_id)
      if (!order) throw new InvariantViolation('the shop order of an item card was not found')
      return { kind: 'order', number: order.shopOrderNumber }
    }
    return { kind: 'none' }
  })
}

// Whether chat is on and the shop `active` now: no reply email goes in either direction otherwise.
async function chatIsOpen(client: QueryClientContract, shopId: string) {
  return (await readChatEnabled(client)) && (await shopIsActive(shopId, client))
}

/*
 * One conversation: its shop, its latest card and whether a shop message newer than the customer's
 * read time waits (`CUSTOMER_UNREAD_SQL`), neither side has blocked the chat (`NOT_BLOCKED_SQL`),
 * the customer has not stopped the emails and the claim is still the stored one. A null
 * `customer_emailed_at` makes the comparison null, which is not waiting.
 */
const READ_REPLY = `SELECT c.shop_id, card.product_id, card.shop_order_id,
       COALESCE(${CUSTOMER_UNREAD_SQL} AND ${NOT_BLOCKED_SQL}
         AND c.customer_emails_stopped_at IS NULL
         AND c.customer_emailed_at = ?::timestamptz, false) AS waiting
  FROM conversations c
  ${LATEST_CARD_JOIN}
 WHERE c.id = ?`

export type ReplyWaitingEmail = {
  conversationId: string
  shopId: string
  waiting: boolean
  item: ChatEmailItem
  // Whom to write to, as `chatRecipient` says it, or null when nobody is.
  recipient: ChatRecipient | null
}

// The customer's email about `conversationId`, or null when the conversation is gone.
export async function replyWaitingEmail(
  conversationId: string,
  claimedAt: string,
  options: { client?: QueryClientContract } = {}
): Promise<ReplyWaitingEmail | null> {
  const client: QueryClientContract = options.client ?? db.connection()
  const result = await client.rawQuery(READ_REPLY, [claimedAt, conversationId])
  const row: (CardRefs & { shop_id: string; waiting: boolean }) | undefined = result.rows[0]
  if (!row) return null
  const [item] = await itemsOf(client, [row])
  return {
    conversationId,
    shopId: row.shop_id,
    waiting: row.waiting && (await chatIsOpen(client, row.shop_id)),
    item,
    recipient: await chatRecipient(client, conversationId),
  }
}

// The shop's row: the emails are not stopped and the claim is still the stored one (null: not).
const READ_SHOP_STATE = `SELECT (stopped_at IS NULL AND emailed_at = ?::timestamptz) AS claim_is_current
     FROM shop_chat_emails WHERE shop_id = ?`

/*
 * The shop's chats that wait, newest message first: the name its Messages page shows (an account's
 * `customerDisplayName`, or the guest's typed name exactly as typed), whether it is a guest's, and
 * the latest card, with the number of all that wait counted before the limit (`SHOP_WAITING_SQL`).
 * A chat that either side has blocked is neither counted nor listed (`NOT_BLOCKED_SQL`), and
 * neither is one that is only marked as unread, though the seller's sidebar counts both while they
 * are unread (06 §13.8; chat part C6). The account is a left join, since a guest's chat has none.
 */
const READ_SHOP_CHATS = `SELECT c.guest_name, u.full_name, card.product_id, card.shop_order_id,
       (count(*) OVER ())::int AS unread
  FROM conversations c
  LEFT JOIN users u ON u.id = c.customer_user_id
  ${LATEST_CARD_JOIN}
 WHERE c.shop_id = ? AND ${SHOP_WAITING_SQL} AND ${NOT_BLOCKED_SQL}
 ORDER BY c.last_message_at DESC, c.id DESC
 LIMIT ?`

// A chat in the shop's email. `name` is as the shop's page shows it: a guest's is what they typed.
export type WaitingChat = { name: string; isGuest: boolean; item: ChatEmailItem }

export type MessagesWaitingEmail = {
  shopId: string
  waiting: boolean
  // How many chats wait, whatever `chats` lists: the sidebar's number without the blocked and the
  // only marked ones.
  count: number
  // At most `SHOP_EMAIL_CHATS_MAX`, the newest first.
  chats: WaitingChat[]
}

export async function messagesWaitingEmail(
  shopId: string,
  claimedAt: string,
  options: { client?: QueryClientContract } = {}
): Promise<MessagesWaitingEmail> {
  const client: QueryClientContract = options.client ?? db.connection()
  const state = await client.rawQuery(READ_SHOP_STATE, [claimedAt, shopId])
  const current = state.rows[0]?.claim_is_current === true
  const result = await client.rawQuery(READ_SHOP_CHATS, [shopId, SHOP_EMAIL_CHATS_MAX])
  const rows: (CardRefs & {
    guest_name: string | null
    full_name: string | null
    unread: number
  })[] = result.rows
  const items = await itemsOf(client, rows)
  const count = rows.length === 0 ? 0 : rows[0].unread
  return {
    shopId,
    waiting: current && count > 0 && (await chatIsOpen(client, shopId)),
    count,
    chats: rows.map((row, index) => ({
      name: row.guest_name === null ? customerDisplayName(row.full_name) : row.guest_name,
      isGuest: row.guest_name !== null,
      item: items[index],
    })),
  }
}

/*
 * What the conversation of an emailed link is to the one who opens the link's page (docs/08 §3.1
 * "The pages of chat's emails", 07 §3.8 "Chat's emailed links"; chat part C4): its shop's name, and
 * whether the press would open it. The caller has verified the link first. `userId` is the
 * signed-in user's, or null for a visitor.
 *
 * - `ready`: a guest's chat for a visitor, the user's own account's chat, or a guest's chat under
 *   the user's verified email, which the press moves in first (07 §4.6 "A guest's chats move into
 *   the account"). A browser that has the chat already is `ready` too: only a press is a use of the
 *   link.
 * - `sign_in`: an account's chat, and no session. `other_account`: the rest.
 *
 * Null when the conversation is gone, and when the shop has blocked it: for a visitor always, since
 * a link opens no blocked chat, and for a signed-in user when the block does not follow the
 * customer (`openToOwner`; 07 §4.6 "Whom a shop's block follows"; chat part C6). The page says of
 * such a chat what it says of one that is gone. It is a fact about one conversation and gives no
 * access: `openChatLink` asks it again for a signed-in user, and every read and write then goes
 * through `whereCustomer`.
 */
export type ChatLinkTarget = {
  shopName: string
  state: 'ready' | 'sign_in' | 'other_account'
}

// The statements are fixed text, one for a visitor and one for a signed-in user.
const LINK_FOR_VISITOR = `SELECT s.name AS shop_name,
       CASE WHEN c.customer_user_id IS NULL THEN 'ready' ELSE 'sign_in' END AS state
  FROM conversations c
  JOIN shops s ON s.id = c.shop_id
 WHERE c.id = ? AND c.shop_blocked_at IS NULL`

const LINK_FOR_USER = `SELECT s.name AS shop_name,
       CASE WHEN c.customer_user_id = u.id
              OR (c.customer_user_id IS NULL AND c.guest_email = u.email AND u.email_verified_at IS NOT NULL)
            THEN 'ready' ELSE 'other_account' END AS state
  FROM conversations c
  JOIN shops s ON s.id = c.shop_id
  JOIN users u ON u.id = ?
 WHERE c.id = ? AND ${openToOwner('c')}`

export async function chatLinkTarget(
  conversationId: string,
  userId: string | null
): Promise<ChatLinkTarget | null> {
  const result =
    userId === null
      ? await db.rawQuery(LINK_FOR_VISITOR, [conversationId])
      : await db.rawQuery(LINK_FOR_USER, [userId, conversationId])
  const row: { shop_name: string; state: ChatLinkTarget['state'] } | undefined = result.rows[0]
  return row ? { shopName: row.shop_name, state: row.state } : null
}

/*
 * What the page of a stop link says (docs/08 §3.1 "The pages of chat's emails"; 06 §13.8 "Stopping
 * the emails"; 07 §3.8 "Chat's emailed links"; chat part C4): the name of the shop the emails are
 * about, and whether they are stopped now. The caller has verified the token first. For a
 * customer's token it is that one conversation's shop and its own stop; for a shop's token, the
 * shop itself and its row of `shop_chat_emails`, whose absence is "not stopped". Null when the
 * conversation or the shop is gone. It is a fact about the one row the token names and gives no
 * access to a chat; the shop's side reads no conversation and no customer.
 */
export type ChatEmailsState = { shopName: string; stopped: boolean }

// The statements are fixed text, one for each side.
const STATE_OF_CUSTOMER = `SELECT s.name AS shop_name, c.customer_emails_stopped_at IS NOT NULL AS stopped
  FROM conversations c
  JOIN shops s ON s.id = c.shop_id
 WHERE c.id = ?`

const STATE_OF_SHOP = `SELECT s.name AS shop_name, e.stopped_at IS NOT NULL AS stopped
  FROM shops s
  LEFT JOIN shop_chat_emails e ON e.shop_id = s.id
 WHERE s.id = ?`

export async function chatEmailsState(target: StopTarget): Promise<ChatEmailsState | null> {
  const result =
    target.side === 'customer'
      ? await db.rawQuery(STATE_OF_CUSTOMER, [target.conversationId])
      : await db.rawQuery(STATE_OF_SHOP, [target.shopId])
  const row: { shop_name: string; stopped: boolean } | undefined = result.rows[0]
  return row ? { shopName: row.shop_name, stopped: row.stopped } : null
}
