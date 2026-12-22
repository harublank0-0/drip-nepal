import db from '@adonisjs/lucid/services/db'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import { memberRoutesOpen } from '#shared/ui/shop_access'
import { InvariantViolation } from '#exceptions/programming_errors'
import { chatProductCards, type ChatProductCard } from '#modules/catalog/queries'
import { CHAT_CODE_MAX_TRIES } from '#modules/messaging/domain/chat_code'
import type { ChatCustomer } from '#modules/messaging/domain/chat_customer'
import { customerDisplayName } from '#modules/messaging/domain/display_name'
import type {
  ConversationStartedFrom,
  MessageAuthorSide,
  MessageKind,
} from '#modules/messaging/domain/vocabularies'
import {
  CUSTOMER_UNREAD_SQL,
  LATEST_CARD_JOIN,
  SHOP_UNREAD_SQL,
} from '#modules/messaging/internal/conversation_sql'
import { OPENED_IDS_SQL } from '#modules/messaging/internal/chat_visitor'
import { openToOwner, whereCustomer } from '#modules/messaging/internal/customer_scope'
import { chatPhotoSizes, shopMediaAsset, type MediaStatus } from '#modules/media/queries'
import { chatOrderCards, type ChatOrderCard } from '#modules/orders/queries'
import { shopMay } from '#modules/shops/permissions'
import { sellerContextById } from '#modules/shops/queries'

/*
 * The `messaging` module's reads for other layers (docs/03 §4.4, proposed;
 * docs/01 FR-SHOP-015, proposed: customers, guests among them, chat with a
 * shop). It holds the names of the live-update channels, the decisions the
 * shop's inbox channel and the conversation's channel need and, since chat
 * part C2, the reads of the conversation tables: whether a conversation is in
 * the caller's scope, one message, a conversation's messages, and the
 * customer's and the shop's lists of conversations, with the live values of
 * their item cards. Since chat part C3 the customer is a `ChatCustomer`, a
 * signed-in user or a guest browser, and `whereCustomer` is the one rule that
 * says which conversations it reaches (docs/07 §4.6). The pure parts that the
 * controllers and `notifications` need, the type, the chat cookie's token and, since chat
 * part C4, the signed links of the reply emails, are re-exported from here.
 */
export type { ChatCustomer } from '#modules/messaging/domain/chat_customer'
export {
  CHAT_COOKIE_DAYS,
  chatCookieName,
  chatTokenHash,
  newChatToken,
} from '#modules/messaging/domain/chat_token'
// The signed links of chat's reply emails (docs/07 §3.8; chat part C4): the key is a parameter.
export {
  CHAT_LINK_DAYS,
  chatLinkExpiry,
  signChatLink,
  signStopLink,
  verifyChatLink,
  verifyStopLink,
  type StopTarget,
} from '#modules/messaging/domain/chat_link'
// What the reply emails ask when they are dispatched and sent, and how a name that a stranger typed,
// a title and a shop's name may be printed in them (docs/06 §13.8 "Reply emails"; 07 §5.2 rule 6;
// chat part C4). `chatLinkTarget` is what the page of the link in one of them asks, and
// `chatEmailsState` what the page of the stop link asks.
export { cleanedForEmail, nameInEmail } from '#modules/messaging/domain/email_name'
export {
  chatEmailsState,
  chatLinkTarget,
  messagesWaitingEmail,
  replyWaitingEmail,
  type ChatEmailItem,
  type ChatEmailsState,
  type ChatLinkTarget,
  type ChatRecipient,
  type MessagesWaitingEmail,
  type ReplyWaitingEmail,
  type WaitingChat,
} from '#modules/messaging/internal/chat_emails'

// The channel a shop's seller follows to hear that its inbox changed. The
// signal carries IDs only, never message text (docs/07 §4.5).
export const SHOP_INBOX_CHANNEL = 'chat/shops/:shopId'

export function shopInboxChannel(shopId: string) {
  return `chat/shops/${shopId}`
}

// The channel the customer of one conversation follows to hear that it changed (docs/07 §4.5).
export const CONVERSATION_CHANNEL = 'chat/conversations/:conversationId'

export function conversationChannel(conversationId: string) {
  return `chat/conversations/${conversationId}`
}

/*
 * A photo of a message as the answers show it (docs/06 §13.8 "Photos"; 04a §14.10; chat part C5):
 * its ID and the size it is displayed at, from the uploaded picture with its turn applied
 * (`chatPhotoSizes`). No key, bucket or address of the store: the transformer makes the reader's own
 * addresses from the ID.
 */
export type ChatPhotoRow = { id: string; width: number; height: number }

/*
 * One row of `conversation_messages` as the answers show it (docs/04a §14.5):
 * the author's side but never the author's user, and the references of a card,
 * which `conversationMessages` resolves with live values. `photoCount` is how many
 * photos the message was sent with and `photos` the ones still there, by `position`: the
 * difference is how many were removed by hand (chat part C5). `createdAt` is a
 * JavaScript time, so it keeps milliseconds: the stored time has microseconds.
 */
export type ConversationMessageRow = {
  id: string
  conversationId: string
  side: MessageAuthorSide
  kind: MessageKind
  body: string | null
  productId: string | null
  shopOrderId: string | null
  photoCount: number
  photos: ChatPhotoRow[]
  createdAt: Date
}

/*
 * Whose conversations a read or a read mark may reach: the customer's own
 * (`whereCustomer`: the signed-in user's account, or a guest browser's
 * conversations), or the shop's (the shop resolved from the path, never from
 * input). The scope is in the query itself, so a message of another
 * customer's or another shop's conversation is simply not found (docs/07
 * §4.6, T-SEC-006, T-SEC-046; T-SEC-001).
 */
export type ConversationScope = { customer: ChatCustomer } | { shopId: string }

/*
 * The guest browser a `dn_chat` token hash names, or null: no row holds it (not used yet, made up,
 * or deleted). The controllers' one read of a guest's identity, on the unique key
 * `chat_visitors_token_hash_key` (docs/04a §14.6; 07 §3.2). `verifiedEmail` is the email the
 * browser has proved, lower-cased, or null, and `openedIds` the conversations that links in emails
 * have opened in it and whose time is not over (04a §14.8), read in the same statement.
 */
export async function visitorByTokenHash(
  hash: Buffer
): Promise<{ id: string; verifiedEmail: string | null; openedIds: readonly string[] } | null> {
  const row: { id: string; verified_email: string | null; opened: string[] } | null = await db
    .from('chat_visitors')
    .where('token_hash', hash)
    .select('id', 'verified_email', db.raw(OPENED_IDS_SQL))
    .first()
  return row ? { id: row.id, verifiedEmail: row.verified_email, openedIds: row.opened } : null
}

/*
 * What the notification jobs need of an email code (docs/07 §3.8 "The job", docs/09 §2.3 item 7;
 * chat part C3): the address it was asked for, how long it lives, whether it still works, and
 * whether a conversation without an account has that address, which is the one reason to send it.
 * `usable` is false for a code that was used or replaced, has expired or has no tries left, as
 * `verifyChatCode` would find it; a code is gone with its browser's row, and then the answer is
 * null. The code is never read, only its address: the job holds it encrypted. The question about
 * the conversations asks a fact about an address, on `conversations_guest_email_idx`, and reaches
 * no conversation, so it takes no caller's scope. A conversation that the code would not open does
 * not count: one that the shop has blocked and whose block does not follow the customer
 * (`openToOwner`; docs/07 §4.6, chat part C6). `client` reads inside the caller's transaction
 * (docs/09 §3.9).
 */
export type ChatCodeEmail = {
  id: string
  email: string
  lifetimeSeconds: number
  usable: boolean
  hasGuestChat: boolean
}

const READ_CHAT_CODE = `SELECT c.id, c.email,
       extract(epoch FROM c.expires_at - c.created_at)::int AS lifetime_seconds,
       (c.consumed_at IS NULL AND c.expires_at > now() AND c.attempts < ?) AS live,
       EXISTS (SELECT 1 FROM conversations g
                WHERE g.customer_user_id IS NULL AND g.guest_email = c.email
                  AND ${openToOwner('g')}) AS has_guest_chat
  FROM chat_email_codes c
 WHERE c.id = ?`

export async function chatCodeEmail(
  codeId: string,
  options: { client?: QueryClientContract } = {}
): Promise<ChatCodeEmail | null> {
  const client: QueryClientContract = options.client ?? db.connection()
  const result = await client.rawQuery(READ_CHAT_CODE, [CHAT_CODE_MAX_TRIES, codeId])
  const row = result.rows[0]
  if (!row) return null
  return {
    id: row.id,
    email: row.email,
    lifetimeSeconds: row.lifetime_seconds,
    usable: row.live === true,
    hasGuestChat: row.has_guest_chat === true,
  }
}

// A row of `conversation_messages`, as `ConversationMessageRow` holds it.
const MESSAGE_COLUMNS = [
  'm.id',
  'm.conversation_id',
  'm.shop_id',
  'm.author_side',
  'm.kind',
  'm.body',
  'm.product_id',
  'm.shop_order_id',
  'm.photo_count',
  'm.created_at',
] as const

type MessageColumns = {
  id: string
  conversation_id: string
  shop_id: string
  author_side: MessageAuthorSide
  kind: MessageKind
  body: string | null
  product_id: string | null
  shop_order_id: string | null
  photo_count: number
  created_at: Date
}

/*
 * The messages `rows` of the conversation `conversationId`, each with the photos it still has, in the
 * order of their `position`, the photos of all of them read at once (chat part C5):
 * `conversation_photos` with the conversation's `shop_id` and `conversation_id` in the statement
 * itself, the shop being the one the messages carry (a message holds the shop of its conversation),
 * and the sizes with the same `shop_id` (`chatPhotoSizes`, docs/09 §3.9, T-SEC-001). A photo whose
 * file is not `ready` any more has no size and is not shown, as one removed by hand has no row. A
 * page of messages without photos asks nothing, and a page with them asks twice, whatever its size.
 * The rows are one conversation's, as every caller reads them: a row of another one is a bug, and
 * stops here, so that no photo of one chat can be read for a message of another.
 */
async function messageRows(
  client: QueryClientContract,
  conversationId: string,
  rows: readonly MessageColumns[]
): Promise<ConversationMessageRow[]> {
  // PostgreSQL answers a UUID in lower case, whatever case the caller's ID was written in.
  if (rows.some((row) => row.conversation_id !== conversationId.toLowerCase())) {
    throw new InvariantViolation('the messages of a page are not all of one conversation')
  }
  const held = rows.filter((row) => row.photo_count > 0)
  const photos = new Map<string, ChatPhotoRow[]>()
  if (held.length > 0) {
    const shopId = held[0].shop_id
    const placed: { media_asset_id: string; message_id: string }[] = await client
      .from('conversation_photos')
      .where({ shop_id: shopId, conversation_id: conversationId })
      .whereIn(
        'message_id',
        held.map((row) => row.id)
      )
      .orderBy('message_id')
      .orderBy('position')
      .select('media_asset_id', 'message_id')
    const sizes = await chatPhotoSizes(
      client,
      shopId,
      placed.map((photo) => photo.media_asset_id)
    )
    for (const photo of placed) {
      const size = sizes.get(photo.media_asset_id)
      if (!size) continue
      const list = photos.get(photo.message_id) ?? []
      list.push({ id: photo.media_asset_id, ...size })
      photos.set(photo.message_id, list)
    }
  }
  return rows.map((row) => ({
    id: row.id,
    conversationId: row.conversation_id,
    side: row.author_side,
    kind: row.kind,
    body: row.body,
    productId: row.product_id,
    shopOrderId: row.shop_order_id,
    photoCount: row.photo_count,
    photos: photos.get(row.id) ?? [],
    createdAt: row.created_at,
  }))
}

// The sort key of a cursor: a stored time as RFC 3339 UTC with microseconds (docs/06 §6.2).
const sortKey = (column: string) =>
  db.raw(`to_char(?? AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS sort_key`, [column])

/*
 * A message of a conversation by its ID, within `scope`, or null. The actions `startConversation`
 * and `sendMessage` read the message they wrote or found, in their own transaction (`client`),
 * with the customer's scope, so that a conversation that leaves the customer after the commit
 * cannot turn their answer into an error; the controller of `sendShopMessage` reads the message
 * its action wrote, with the shop's scope.
 */
export async function conversationMessage(
  scope: ConversationScope,
  conversationId: string,
  messageId: string,
  options: { client?: QueryClientContract } = {}
): Promise<ConversationMessageRow | null> {
  const client: QueryClientContract = options.client ?? db.connection()
  const query = client
    .from('conversation_messages as m')
    .join('conversations as c', 'c.id', 'm.conversation_id')
    .where('m.id', messageId)
    .where('m.conversation_id', conversationId)
  if ('customer' in scope) whereCustomer(query, scope.customer, 'c')
  else query.where('c.shop_id', scope.shopId)
  const row: MessageColumns | null = await query.select(...MESSAGE_COLUMNS).first()
  if (!row) return null
  const [message] = await messageRows(client, conversationId, [row])
  return message
}

/*
 * The message a retry of `startConversation` asks for (docs/06 §13.8: a `client_message_id` that
 * one of the customer's conversations with the shop already holds), or null. One statement: the
 * message is read through its conversation, in the customer's scope (`whereCustomer`, 07 §4.6,
 * T-SEC-046), so another customer's or another browser's message with the same key is not found,
 * and a conversation that leaves the customer a moment later cannot turn the answer into an
 * error. `conversations_customer_idx`, `conversations_visitor_idx`, `conversations_guest_email_idx`
 * and, for what links in emails have opened, `conversations_pkey` find the customer's
 * conversations, of which the shop's are kept (C3 may give a pair two), and
 * `conversation_messages_client_key` the message in each.
 */
export async function repeatedStartMessage(
  customer: ChatCustomer,
  shopId: string,
  clientMessageId: string
): Promise<{ conversationId: string; message: ConversationMessageRow } | null> {
  const query = db
    .from('conversation_messages as m')
    .join('conversations as c', 'c.id', 'm.conversation_id')
    .where('c.shop_id', shopId)
    .where('m.client_message_id', clientMessageId)
  whereCustomer(query, customer, 'c')
  const row: MessageColumns | null = await query.select(...MESSAGE_COLUMNS).first()
  if (!row) return null
  const [message] = await messageRows(db.connection(), row.conversation_id, [row])
  return { conversationId: row.conversation_id, message }
}

/*
 * The conversation with the shop that a start of `customer` would reuse, the newest one it
 * reaches, or null. A plain read, in the customer's scope (`whereCustomer`, 07 §4.6, T-SEC-046),
 * for the limits before a start's transaction: a customer that has one takes no point of the start
 * limits, and a guest takes a point of that chat's messages (06 §9.1, ruling R12). It proves
 * nothing for a write, which finds its conversation under the row's lock.
 */
export async function newestConversationIdWith(
  customer: ChatCustomer,
  shopId: string
): Promise<string | null> {
  const query = db.from('conversations as c').where('c.shop_id', shopId)
  whereCustomer(query, customer, 'c')
  const row: { id: string } | null = await query
    .orderBy([
      { column: 'c.last_message_at', order: 'desc' },
      { column: 'c.id', order: 'desc' },
    ])
    .select('c.id')
    .first()
  return row?.id ?? null
}

/*
 * The conversation `conversationId` when `scope` reaches it, or null: another customer's, another
 * shop's and an unknown ID are the same null (docs/07 §4.6, T-SEC-006, T-SEC-046; T-SEC-001), which
 * the caller answers as an unknown ID. A conversation can change hands: chat part C3 moves a
 * guest's chats into an account, and a verified owner's message takes a chat over from the browser
 * that started it (docs/07 §4.6), so a read that is not under the row's lock proves nothing for
 * the write that follows. A write finds the conversation with `lock` in its own transaction
 * (`client`), `SELECT … FOR UPDATE`, and does everything else under that lock: a caller that lost
 * the conversation meanwhile waits for the row, then finds nothing (the row is checked against the
 * scope again once the lock is granted, `READ COMMITTED`). Without `lock` it is a plain read, for
 * a caller that only reads. `shopBlocked` and `customerBlocked` say which side's block stands (chat
 * part C6), as of the same lock, for the writes that a block refuses (`assertNotBlocked`).
 */
type ScopedConversation = {
  id: string
  shopId: string
  shopBlocked: boolean
  customerBlocked: boolean
}

export async function conversationInScope(
  scope: ConversationScope,
  conversationId: string,
  options: { client?: QueryClientContract; lock?: boolean } = {}
): Promise<ScopedConversation | null> {
  const client: QueryClientContract = options.client ?? db.connection()
  const query = client.from('conversations').where('id', conversationId)
  if ('customer' in scope) whereCustomer(query, scope.customer)
  else query.where('shop_id', scope.shopId)
  if (options.lock) query.forUpdate()
  const row: {
    id: string
    shop_id: string
    shop_blocked_at: Date | null
    customer_blocked_at: Date | null
  } | null = await query.select('id', 'shop_id', 'shop_blocked_at', 'customer_blocked_at').first()
  if (!row) return null
  return {
    id: row.id,
    shopId: row.shop_id,
    shopBlocked: row.shop_blocked_at !== null,
    customerBlocked: row.customer_blocked_at !== null,
  }
}

/*
 * The side of the conversation that a scope writes for: the customer's (a signed-in user or a guest
 * browser) or the shop's. A chat photo belongs to one side from the moment its upload begins
 * (docs/04a §14.10 `side`), and only that side can finish it and read its state.
 */
export function chatSideOf(scope: ConversationScope): MessageAuthorSide {
  return 'customer' in scope ? 'customer' : 'shop'
}

/*
 * A photo of a conversation as the upload operations find it (docs/06 §13.8 "Photos"; 04a §14.10;
 * chat part C5): by its ID, in this conversation, on the side of `scope`, and the conversation in
 * `scope` (`whereCustomer`, or the shop's `shop_id`), in one statement. Another conversation's photo,
 * the other side's, one of a chat the caller does not reach, a product image's ID, which no
 * `conversation_photos` row holds, and an unknown ID are the same null (T-SEC-006, T-SEC-046,
 * T-SEC-001), which the caller answers as an unknown ID. A photo that a message holds is found too:
 * it answers its state and, a second time, the finish's 409. The table is `messaging`'s own; the
 * file's state is `media`'s, read through `shopMediaAsset` by the IDs this statement gave.
 */
export async function chatPhotoInScope(
  scope: ConversationScope,
  conversationId: string,
  photoId: string,
  options: { client?: QueryClientContract } = {}
): Promise<{ id: string; shopId: string } | null> {
  const client: QueryClientContract = options.client ?? db.connection()
  const query = client
    .from('conversation_photos as p')
    .join('conversations as c', 'c.id', 'p.conversation_id')
    .where('p.media_asset_id', photoId)
    .where('p.conversation_id', conversationId)
    .where('p.side', chatSideOf(scope))
  if ('customer' in scope) whereCustomer(query, scope.customer, 'c')
  else query.where('c.shop_id', scope.shopId)
  const row: { media_asset_id: string; shop_id: string } | null = await query
    .select('p.media_asset_id', 'p.shop_id')
    .first()
  return row ? { id: row.media_asset_id, shopId: row.shop_id } : null
}

// How far a chat photo's upload is, as `getChatPhoto` and the finish answer it (docs/06 §13.8).
export type ChatPhotoState = {
  id: string
  status: MediaStatus
  rejectionReason: string | null
}

/*
 * The state of one photo of the caller's own side in one of its conversations, for `getChatPhoto`
 * and `getShopChatPhoto`; null when `chatPhotoInScope` finds none. The page asks it while the worker
 * checks the file, so it reads and writes nothing else.
 */
export async function chatPhotoState(
  scope: ConversationScope,
  conversationId: string,
  photoId: string,
  options: { client?: QueryClientContract } = {}
): Promise<ChatPhotoState | null> {
  const client: QueryClientContract = options.client ?? db.connection()
  const photo = await chatPhotoInScope(scope, conversationId, photoId, { client })
  if (!photo) return null
  const asset = await shopMediaAsset(client, photo.shopId, photo.id)
  // The foreign key of `conversation_photos` makes the asset exist, so a miss is a bug, not a 404.
  if (!asset) throw new InvariantViolation('a chat photo has no media asset')
  return { id: asset.id, status: asset.status, rejectionReason: asset.rejectionReason }
}

/*
 * An item card's reference as the answers resolve it (docs/06 §13.8 "Item cards"; 04a §14.5): the
 * live values of the product or the shop order the card points at, which the item-card transformer
 * (`itemCardJson`) shapes for its reader. A card stores only the reference, so these are read each
 * time it is shown.
 */
// A product card: the title, and the product's `product_listings` row, or null when it is not listed now.
export type ProductCardSource = { type: 'product' } & ChatProductCard
// An order card: the parent order's number, `DN-XXXXXXX`, since the customer's page is the order's,
// not the package's, and its account (null for a guest's order), which says whose page that is.
export type OrderCardSource = { type: 'order' } & ChatOrderCard
export type ItemCardSource = ProductCardSource | OrderCardSource

type CardRef = { productId: string | null; shopOrderId: string | null }

/*
 * Resolves the cards of a page in two queries at most, one for the products and one for the shop
 * orders, whatever the number of messages: the function answers a row's card, or null for a row
 * that has none. A reference whose row is gone is a bug (the foreign keys forbid deleting it).
 */
async function cardResolver(refs: readonly CardRef[]) {
  const productIds = [...new Set(refs.flatMap((ref) => (ref.productId ? [ref.productId] : [])))]
  const shopOrderIds = [
    ...new Set(refs.flatMap((ref) => (ref.shopOrderId ? [ref.shopOrderId] : []))),
  ]
  const products = await chatProductCards(productIds)
  const orders = await chatOrderCards(shopOrderIds)
  return (ref: CardRef): ItemCardSource | null => {
    if (ref.productId) {
      const product = products.get(ref.productId)
      if (!product) throw new InvariantViolation('the product of an item card was not found')
      return { type: 'product', ...product }
    }
    if (ref.shopOrderId) {
      const order = orders.get(ref.shopOrderId)
      if (!order) throw new InvariantViolation('the shop order of an item card was not found')
      return { type: 'order', ...order }
    }
    return null
  }
}

/*
 * `writtenAsGuest` is the shop's `written_as_guest` (docs/04a §14.5, 06 §13.8): a customer's row with
 * no author in a conversation that has an account was written as a guest, before the move. Only the
 * shop's transformer sends it; the customer's `messageJson` leaves it out.
 */
export type ConversationMessageWithItem = ConversationMessageRow & {
  item: ItemCardSource | null
  writtenAsGuest: boolean
}

/*
 * One page of a conversation's messages and cards, newest first by `(created_at, id)` on
 * `conversation_messages_conversation_idx`, read backwards (`listConversationMessages`, and the
 * shop's list of chat part C2; docs/06 §6.2, §13.8). `seek` is the last row's `created_at`, as
 * RFC 3339 UTC with microseconds, and its ID; `last` is set only when an older page exists. The
 * messages are read through the conversation in `scope`, in the same statement, so a caller that
 * lost the conversation meanwhile reads none of them. An empty page is then asked once more,
 * whether `scope` reaches the conversation: another customer's or another shop's conversation
 * and an unknown ID answer null whatever the cursor, and a page past the oldest message is empty
 * and not null. A card comes with its live values, read for the whole page at once, and each row
 * says whether it was written as a guest (`writtenAsGuest`), from the joined conversation.
 */
export async function conversationMessages(
  scope: ConversationScope,
  conversationId: string,
  filters: { limit: number; seek: { key: string; id: string } | null }
): Promise<{
  items: ConversationMessageWithItem[]
  last: { key: string; id: string } | null
} | null> {
  const query = db
    .from('conversation_messages as m')
    .join('conversations as c', 'c.id', 'm.conversation_id')
    .where('m.conversation_id', conversationId)
    .select(...MESSAGE_COLUMNS)
    .select(
      db.raw(
        `(m.author_side = 'customer' AND m.author_user_id IS NULL AND c.customer_user_id IS NOT NULL) AS written_as_guest`
      )
    )
    .select(sortKey('m.created_at'))
    .orderBy('m.created_at', 'desc')
    .orderBy('m.id', 'desc')
    .limit(filters.limit + 1)
  if ('customer' in scope) whereCustomer(query, scope.customer, 'c')
  else query.where('c.shop_id', scope.shopId)
  if (filters.seek) {
    query.whereRaw('(m.created_at, m.id) < (?::timestamptz, ?::uuid)', [
      filters.seek.key,
      filters.seek.id,
    ])
  }
  const rows: (MessageColumns & {
    sort_key: string
    written_as_guest: boolean
  })[] = await query
  if (rows.length === 0 && !(await conversationInScope(scope, conversationId))) return null
  const page = rows.slice(0, filters.limit)
  const last = rows.length > filters.limit ? page[page.length - 1] : null
  const cardOf = await cardResolver(
    page.map((row) => ({ productId: row.product_id, shopOrderId: row.shop_order_id }))
  )
  const messages = await messageRows(db.connection(), conversationId, page)
  return {
    items: messages.map((message, index) => ({
      ...message,
      item: cardOf({ productId: page[index].product_id, shopOrderId: page[index].shop_order_id }),
      writtenAsGuest: page[index].written_as_guest,
    })),
    last: last ? { key: last.sort_key, id: last.id } : null,
  }
}

/*
 * The newest message of the conversation (a row of kind `message`, never a card), for a list row:
 * its first 120 characters, `preview`, cut in SQL so that it counts code points as the body's
 * length does (null for photos without text, chat part C5), and how many photos it was sent with. A
 * lateral join, one probe of `conversation_messages_conversation_idx` per listed conversation, as
 * the card's is. No side differs: the shop sees what the customer sees of the thread. It stays here
 * with the other reads of a message's text, and not in `internal/conversation_sql.ts`, whose pieces
 * the reply emails use and which therefore names no `body`. The newest card (`LATEST_CARD_JOIN`)
 * and the two unread rules are there.
 */
const LATEST_MESSAGE_JOIN = `LEFT JOIN LATERAL (
         SELECT left(m.body, 120) AS preview, m.photo_count
           FROM conversation_messages m
          WHERE m.conversation_id = c.id AND m.kind = 'message'
          ORDER BY m.created_at DESC, m.id DESC
          LIMIT 1) newest ON true`

// What the join gives a list row: the preview, and the photo count, 0 for a row without a message.
const LATEST_MESSAGE_COLUMNS = ['newest.preview', 'newest.photo_count'] as const

// `CUSTOMER_UNREAD_SQL` (`internal/conversation_sql.ts`): `unread` here and the count of the shared
// `chat` prop.
const CUSTOMER_UNREAD_COLUMN = `${CUSTOMER_UNREAD_SQL} AS unread`
const CUSTOMER_UNREAD_COUNT = `(count(*) FILTER (WHERE ${CUSTOMER_UNREAD_SQL}))::int AS unread`

// Which side has blocked the conversation, in both lists (chat part C6); never since when.
const BLOCK_COLUMNS = `c.customer_blocked_at IS NOT NULL AS blocked_by_customer,
         c.shop_blocked_at IS NOT NULL AS blocked_by_shop`

/*
 * One conversation as its customer lists it (`listMyConversations`; 04a §14.4): the shop's name and
 * slug (any shop status), where it started, the time of its newest message, a preview, whether a
 * shop message is newer than the customer's read mark, the time the shop has read up to ("Seen"),
 * the newest card with its live values, which side has blocked this one conversation and whether
 * the customer has stopped the emails about it. No member of the shop is read.
 */
export type CustomerConversationRow = {
  id: string
  shop: { name: string; slug: string }
  startedFrom: ConversationStartedFrom
  lastMessageAt: Date
  lastMessagePreview: string | null
  lastMessagePhotoCount: number
  unread: boolean
  shopReadAt: Date | null
  latestItem: ItemCardSource | null
  blockedByCustomer: boolean
  blockedByShop: boolean
  // The customer's own choice, which the shop's row never holds (docs/06 §13.8 "What each side
  // sees").
  emailsStopped: boolean
}

/*
 * The customer's conversations, newest message first by `(last_message_at, id)`: on
 * `conversations_customer_idx` for a signed-in user, on `conversations_visitor_idx`,
 * `conversations_guest_email_idx` and, for what links in emails have opened, `conversations_pkey`
 * for a guest (`listMyConversations`; docs/06 §6.2, §13.8). The
 * customer's rule, `whereCustomer`, is in the query itself (07 §4.6, T-SEC-006, T-SEC-046), and
 * `shopSlug`, when given, keeps one shop's, by its current slug in any status (the column is
 * `citext`). `seek` and `last` are as for the messages.
 * `unread` is the comparison of the two stored times, so the microseconds count: a shop message
 * is unread when the customer has no read mark or the mark is older. The preview is the newest
 * text message's first 120 characters, cut in SQL so that it counts code points as the body's
 * length does, and the card is the newest `item` row, both through the messages' index.
 */
export async function myConversations(filters: {
  customer: ChatCustomer
  shopSlug?: string
  limit: number
  seek: { key: string; id: string } | null
}): Promise<{
  items: CustomerConversationRow[]
  last: { key: string; id: string } | null
}> {
  const query = db
    .from('conversations as c')
    .join('shops as s', 's.id', 'c.shop_id')
    .joinRaw(LATEST_CARD_JOIN)
    .joinRaw(LATEST_MESSAGE_JOIN)
    .select(
      'c.id',
      'c.started_from',
      'c.last_message_at',
      'c.shop_read_at',
      's.name as shop_name',
      's.slug as shop_slug',
      'card.product_id',
      'card.shop_order_id',
      ...LATEST_MESSAGE_COLUMNS
    )
    .select(db.raw(CUSTOMER_UNREAD_COLUMN))
    .select(db.raw(BLOCK_COLUMNS))
    .select(db.raw('c.customer_emails_stopped_at IS NOT NULL AS emails_stopped'))
    .select(sortKey('c.last_message_at'))
    .orderBy('c.last_message_at', 'desc')
    .orderBy('c.id', 'desc')
    .limit(filters.limit + 1)
  whereCustomer(query, filters.customer, 'c')
  if (filters.shopSlug !== undefined) query.where('s.slug', filters.shopSlug)
  if (filters.seek) {
    query.whereRaw('(c.last_message_at, c.id) < (?::timestamptz, ?::uuid)', [
      filters.seek.key,
      filters.seek.id,
    ])
  }
  const rows: {
    id: string
    started_from: ConversationStartedFrom
    last_message_at: Date
    shop_read_at: Date | null
    shop_name: string
    shop_slug: string
    product_id: string | null
    shop_order_id: string | null
    preview: string | null
    photo_count: number | null
    unread: boolean
    blocked_by_customer: boolean
    blocked_by_shop: boolean
    emails_stopped: boolean
    sort_key: string
  }[] = await query
  const page = rows.slice(0, filters.limit)
  const last = rows.length > filters.limit ? page[page.length - 1] : null
  const cardOf = await cardResolver(
    page.map((row) => ({ productId: row.product_id, shopOrderId: row.shop_order_id }))
  )
  return {
    items: page.map((row) => ({
      id: row.id,
      shop: { name: row.shop_name, slug: row.shop_slug },
      startedFrom: row.started_from,
      lastMessageAt: row.last_message_at,
      lastMessagePreview: row.preview,
      lastMessagePhotoCount: row.photo_count ?? 0,
      unread: row.unread,
      shopReadAt: row.shop_read_at,
      latestItem: cardOf({ productId: row.product_id, shopOrderId: row.shop_order_id }),
      blockedByCustomer: row.blocked_by_customer,
      blockedByShop: row.blocked_by_shop,
      emailsStopped: row.emails_stopped,
    })),
    last: last ? { key: last.sort_key, id: last.id } : null,
  }
}

/*
 * What the shared `chat` prop shows a customer (docs/09 §13.12 rule 12): how many of their
 * conversations hold a shop message they have not read (`unread`, `CUSTOMER_UNREAD_SQL`, the
 * list's own rule) and how many they have at all (`total`, which says whether the Messages entry
 * shows). One query, and `whereCustomer` is in it, so only the caller's own conversations count
 * (docs/07 §4.6, T-SEC-006, T-SEC-046). It names no shop and no message, and runs on the list's
 * indexes.
 */
export async function customerChatSummary(
  customer: ChatCustomer
): Promise<{ unread: number; total: number }> {
  const query = db.from('conversations as c')
  whereCustomer(query, customer, 'c')
  const row: { unread: number; total: number } | null = await query
    .select(db.raw('count(*)::int AS total'))
    .select(db.raw(CUSTOMER_UNREAD_COUNT))
    .first()
  return { unread: row?.unread ?? 0, total: row?.total ?? 0 }
}

/*
 * One conversation as its shop lists it (`listShopConversations`; 04a §14.4; 07 §5.2 rule 5): the
 * customer as a display name and whether they are a guest, and nothing else of them; where it
 * started, the time of its newest message, a preview, whether a customer message is newer than the
 * shop's read mark or a member has marked the chat as unread, the time the customer has read up to
 * ("Seen"), the newest card with its live values and which side has blocked this one conversation:
 * a customer whom the shop has blocked in another chat is not marked here, since the shop is not
 * told that two chats are one person's (chat part C6). The row holds no user ID, email, phone or
 * address, and none of a guest's browser or email: the name is made in `shopConversations` from
 * `users.full_name` for an account, or is the `guest_name` the guest typed, exactly as typed, and
 * these are the only customer columns it reads.
 */
export type ShopConversationRow = {
  id: string
  customerDisplayName: string
  // True when the name is one a guest typed (07 §5.2 rule 5); the shop is told, since nothing
  // checks it.
  customerIsGuest: boolean
  startedFrom: ConversationStartedFrom
  lastMessageAt: Date
  lastMessagePreview: string | null
  lastMessagePhotoCount: number
  unread: boolean
  customerReadAt: Date | null
  latestItem: ItemCardSource | null
  blockedByCustomer: boolean
  blockedByShop: boolean
}

// `SHOP_UNREAD_SQL` (`internal/conversation_sql.ts`): `unread`, and the `unread` filter.
const SHOP_UNREAD_COLUMN = `${SHOP_UNREAD_SQL} AS unread`

/*
 * The shop's conversations, newest message first by `(last_message_at, id)` on
 * `conversations_shop_idx` (`listShopConversations`; docs/06 §6.2, §13.8). `shop_id` is in the
 * query itself, from the seller context and never from input (07 §4.9, T-SEC-001). `unreadOnly`
 * keeps the conversations with a customer message newer than `shop_read_at` or marked as unread,
 * which the same index scan filters. `seek` and `last` are as for the messages. `unread` is the
 * comparison of the two stored times, so the microseconds count; every conversation holds the
 * customer's first message (`last_customer_message_at` is NOT NULL), so a shop that never read is
 * unread. The preview and the card are the customer's (`LATEST_MESSAGE_JOIN`, `LATEST_CARD_JOIN`).
 * The customer is an account (a left join, since a guest's conversation has none) or a guest: an
 * account's name is `customerDisplayName` of `users.full_name`, and a customer without a name, such
 * as an anonymised account, is "Customer"; a guest's is `guest_name` as typed, never shortened, and
 * `is_guest` is true exactly when it is set (`conversations_customer_check` sets it for a
 * conversation without an account and for no other). So the list holds every conversation
 * `shopUnreadConversations` counts.
 */
export async function shopConversations(filters: {
  shopId: string
  unreadOnly: boolean
  limit: number
  seek: { key: string; id: string } | null
  // Only this conversation, for `shopConversation`: it is still found by `shop_id` first.
  conversationId?: string
}): Promise<{
  items: ShopConversationRow[]
  last: { key: string; id: string } | null
}> {
  const query = db
    .from('conversations as c')
    .leftJoin('users as u', 'u.id', 'c.customer_user_id')
    .joinRaw(LATEST_CARD_JOIN)
    .joinRaw(LATEST_MESSAGE_JOIN)
    .where('c.shop_id', filters.shopId)
    .select(
      'c.id',
      'c.started_from',
      'c.last_message_at',
      'c.customer_read_at',
      'c.guest_name',
      'u.full_name',
      'card.product_id',
      'card.shop_order_id',
      ...LATEST_MESSAGE_COLUMNS
    )
    .select(db.raw(SHOP_UNREAD_COLUMN))
    .select(db.raw(BLOCK_COLUMNS))
    .select(sortKey('c.last_message_at'))
    .orderBy('c.last_message_at', 'desc')
    .orderBy('c.id', 'desc')
    .limit(filters.limit + 1)
  if (filters.unreadOnly) query.whereRaw(SHOP_UNREAD_SQL)
  if (filters.conversationId !== undefined) query.where('c.id', filters.conversationId)
  if (filters.seek) {
    query.whereRaw('(c.last_message_at, c.id) < (?::timestamptz, ?::uuid)', [
      filters.seek.key,
      filters.seek.id,
    ])
  }
  const rows: {
    id: string
    started_from: ConversationStartedFrom
    last_message_at: Date
    customer_read_at: Date | null
    guest_name: string | null
    full_name: string | null
    product_id: string | null
    shop_order_id: string | null
    preview: string | null
    photo_count: number | null
    unread: boolean
    blocked_by_customer: boolean
    blocked_by_shop: boolean
    sort_key: string
  }[] = await query
  const page = rows.slice(0, filters.limit)
  const last = rows.length > filters.limit ? page[page.length - 1] : null
  const cardOf = await cardResolver(
    page.map((row) => ({ productId: row.product_id, shopOrderId: row.shop_order_id }))
  )
  return {
    items: page.map((row) => ({
      id: row.id,
      customerDisplayName:
        row.guest_name === null ? customerDisplayName(row.full_name) : row.guest_name,
      customerIsGuest: row.guest_name !== null,
      startedFrom: row.started_from,
      lastMessageAt: row.last_message_at,
      lastMessagePreview: row.preview,
      lastMessagePhotoCount: row.photo_count ?? 0,
      unread: row.unread,
      customerReadAt: row.customer_read_at,
      latestItem: cardOf({ productId: row.product_id, shopOrderId: row.shop_order_id }),
      blockedByCustomer: row.blocked_by_customer,
      blockedByShop: row.blocked_by_shop,
    })),
    last: last ? { key: last.sort_key, id: last.id } : null,
  }
}

/*
 * One conversation of the shop as the list shows it, or null (the seller's Messages page, which
 * holds it as its own row so that the name and "Seen" never depend on the list: a conversation past
 * the list's first page, or out of the Unread filter once it is read, still opens whole). The
 * shop's own `shopConversations` read with the conversation's ID added, so `shop_id` is in the
 * query itself (07 §4.9, T-SEC-001): another shop's conversation and an unknown ID are the same
 * null, which the page answers as the 404 page of a missing one.
 */
export async function shopConversation(
  shopId: string,
  conversationId: string
): Promise<ShopConversationRow | null> {
  const page = await shopConversations({
    shopId,
    unreadOnly: false,
    limit: 1,
    seek: null,
    conversationId,
  })
  return page.items[0] ?? null
}

/*
 * How many of the shop's conversations are unread, holding a customer message the shop has not read
 * or marked as unread by a member, for the shared `chat` prop's `shop_unread` (docs/09 §13.12 rule
 * 12): the list's own `unread` rule (`SHOP_UNREAD_SQL`), counted. `shop_id` comes from the seller
 * context, never from input (docs/07 §4.9, T-SEC-001). One query on `conversations_shop_idx`.
 */
export async function shopUnreadConversations(shopId: string): Promise<number> {
  const row: { unread: number } | null = await db
    .from('conversations as c')
    .where('c.shop_id', shopId)
    .whereRaw(SHOP_UNREAD_SQL)
    .select(db.raw('count(*)::int AS unread'))
    .first()
  return row?.unread ?? 0
}

/*
 * Whether the shop's chat emails are stopped, for the Messages page's `emails_stopped` (docs/08
 * §2.5, chat part C6): `stopped_at` of its row of `shop_chat_emails` (04a §14.9), which the switch
 * inside chat and the link in the shop's email both set; no row is "not stopped". `shop_id` comes
 * from the seller context, never from input (T-SEC-001), and is the table's key, so it is one read
 * of one row.
 */
export async function shopChatEmailsStopped(shopId: string): Promise<boolean> {
  const row: { stopped: boolean } | null = await db
    .from('shop_chat_emails')
    .where('shop_id', shopId)
    .select(db.raw('stopped_at IS NOT NULL AS stopped'))
    .first()
  return row?.stopped ?? false
}

/*
 * Whether `userId` may follow the inbox channel of shop `shopId` (docs/07
 * §4.5; T-SHOP-011): the caller is the shop's owner or an `active` member,
 * holds `shop.messages.reply`, and the shop's status leaves the `shop.member`
 * column open (`memberRoutesOpen`: `active` and `suspended` in either mode;
 * the owner only while `pending_review` or `rejected`; nobody once `closed`).
 * An unknown shop, a malformed ID, a stranger and a removed member all answer
 * false alike, so the answer does not say which shop IDs exist (T-SEC-001).
 */
export async function shopInboxFollowable(userId: string, shopId: string) {
  const shop = await sellerContextById(shopId, userId)
  if (!shop) return false
  return shopMay(shop.actor, 'shop.messages.reply') && memberRoutesOpen(shop.status, shop.actor)
}

// A UUID in the form PostgreSQL writes one, lower case: the form the signals are published under.
const LOWER_CASE_UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/

/*
 * Whether `customer` may follow the channel of conversation `conversationId` (docs/07 §4.8 "The
 * conversation channel"; T-SHOP-018): true only for the conversation's own customer, by
 * `whereCustomer`, so a shop member, the shop's owner included, is refused here and follows the
 * shop's channel instead. The ID must be a UUID in lower case: the
 * signals are published under PostgreSQL's own text, so a channel in upper case would be a
 * subscription that never hears anything, and the same check keeps a malformed value from reaching
 * a query that PostgreSQL would refuse. Another customer's conversation, an unknown ID and a
 * malformed one all answer false alike, so the answer does not say which IDs exist (T-SEC-006).
 * The row is read with `whereCustomer` in the query itself, as every customer read is; no shop
 * status matters, since a customer may read and follow their chats with a shop that has stopped
 * selling.
 */
export async function conversationFollowable(
  customer: ChatCustomer,
  conversationId: string
): Promise<boolean> {
  if (!LOWER_CASE_UUID.test(conversationId)) return false
  const query = db.from('conversations').where('id', conversationId)
  whereCustomer(query, customer)
  const row = await query.select('id').first()
  return Boolean(row)
}
