import { randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import emitter from '@adonisjs/core/services/emitter'
import db from '@adonisjs/lucid/services/db'
import transmit from '@adonisjs/transmit/services/main'
import { chatUploadKey } from '#modules/media/domain/media_keys'
import { callWith, chatGuest, chatVisitor, guestChat } from '#tests/support/chat_guests'
import { call, customer } from '#tests/support/checkout'
import { send, signIn } from '#tests/support/courier_http'
import { queued } from '#tests/support/jobs'
import type { MemoryObjectStorage } from '#tests/support/object_storage'
import { accountChat, conversationPhotoValues, insertChatImage } from '#tests/support/schema_rows'
import { addMember, createOwnerShop, type OwnerShop } from '#tests/support/shops'

/*
 * What the tests of photos in chat messages need (docs/06 §13.8 "Photos", "Messages"; 04a §14.5,
 * §14.10; chat part C5): a conversation with the two parties that read and write it, a chat photo
 * written straight into the tables in any state a send can meet, a snapshot of everything a
 * refused send must leave as it was, and the chat signals.
 *
 * - A `Scene` is one conversation of a new active shop with a `sender`, the party under test, and
 *   a `reader`, the other side of the same conversation. A `Party` calls the operations of its
 *   side with the cookie or session it holds, and knows the paths of the conversation and the
 *   address a photo must have in its answers (the view routes of chat part C5, ruling P2).
 * - Four senders are the callers of 06 §13.8: an account, a guest, a guest who reaches the chat
 *   through the link of an email, and a member of the shop; a fifth, a guest with a verified
 *   email, takes a chat over as the link's guest does.
 * - A photo is made as the worker leaves it: a `media_assets` row of kind `chat_image` and its
 *   `conversation_photos` row, with the uploaded picture's size. Nothing here touches the store.
 *
 * The limiter store commits on its own connection, so a test that calls the API deletes the keys
 * it made (`forgetMade`, `forgetChatGuests`; docs/10 §3.3).
 */

export type Reply = Awaited<ReturnType<typeof send>>
export type Side = 'customer' | 'shop'
export type Chat = { id: string; shopId: string }

export type Party = {
  side: Side
  request: (method: string, path: string, body?: unknown) => Promise<Reply>
  // The user stored as the author: the signed-in customer or the member; null for a guest.
  userId: string | null
  // The conversation's messages, read and written at this path.
  messages: string
  // The same path for another conversation, as this party would call it.
  messagesIn: (conversationId: string) => string
  // This side's list of conversations.
  conversations: string
  // The address that an answer to this party holds for a photo of the conversation.
  address: (photoId: string, size: 'thumb' | 'full') => string
}

export type Scene = {
  shopId: string
  shopSlug: string
  shopName: string
  conversationId: string
  // The guest browser that sends, when there is one.
  visitorId: string | null
  sender: Party
  reader: Party
}

export const chatOf = (scene: Scene): Chat => ({ id: scene.conversationId, shopId: scene.shopId })

export function customerParty(
  request: Party['request'],
  conversationId: string,
  userId: string | null
): Party {
  return {
    side: 'customer',
    request,
    userId,
    messages: `/api/v1/conversations/${conversationId}/messages`,
    messagesIn: (id) => `/api/v1/conversations/${id}/messages`,
    conversations: '/api/v1/conversations',
    address: (photoId, size) => `/api/v1/conversations/${conversationId}/photos/${photoId}/${size}`,
  }
}

export function shopParty(
  request: Party['request'],
  slug: string,
  conversationId: string,
  userId: string
): Party {
  const base = `/api/v1/seller/shops/${slug}/conversations`
  return {
    side: 'shop',
    request,
    userId,
    messages: `${base}/${conversationId}/messages`,
    messagesIn: (id) => `${base}/${id}/messages`,
    conversations: base,
    address: (photoId, size) => `${base}/${conversationId}/photos/${photoId}/${size}`,
  }
}

// A member of `shop` with `role`, signed in.
export async function memberOf(shop: { shopId: string }, role = 'manager') {
  const userId = await addMember(shop.shopId, role)
  const browser = await signIn(userId)
  const request: Party['request'] = (method, path, body) => send(browser, method, path, body)
  return { userId, request }
}

// An account that has a conversation with the shop, from the customer's side.
async function accountParty(shop: OwnerShop) {
  const { user, client } = await customer()
  const chat = await accountChat(shop.shopId, user.id)
  const request: Party['request'] = (method, path, body) => call(client, method, path, body)
  return { chat, party: customerParty(request, chat.id, user.id) }
}

// Sender: an account; reader: a manager of the shop.
export async function accountScene(): Promise<Scene> {
  const shop = await createOwnerShop()
  const manager = await memberOf(shop)
  const { chat, party } = await accountParty(shop)
  return {
    shopId: shop.shopId,
    shopSlug: shop.slug,
    shopName: shop.name,
    conversationId: chat.id,
    visitorId: null,
    sender: party,
    reader: shopParty(manager.request, shop.slug, chat.id, manager.userId),
  }
}

// A guest browser and the chat it started; the reader is a manager of the shop.
export async function guestScene(): Promise<Scene> {
  const shop = await createOwnerShop()
  const manager = await memberOf(shop)
  const g = await chatGuest()
  const chat = await guestChat(shop.shopId, { started_visitor_id: g.id })
  const request: Party['request'] = (method, path, body) =>
    callWith(g.client, g.token, method, path, body)
  return {
    shopId: shop.shopId,
    shopSlug: shop.slug,
    shopName: shop.name,
    conversationId: chat.id,
    visitorId: g.id,
    sender: customerParty(request, chat.id, null),
    reader: shopParty(manager.request, shop.slug, chat.id, manager.userId),
  }
}

/*
 * A guest browser that reaches, without having started it, a chat that another browser started:
 * through the link of an email (`through` `link`, a row of `chat_visitor_openings`) or through the
 * email it has verified (`through` `email`). A send of such a browser takes the chat over.
 */
async function reachedScene(through: 'link' | 'email'): Promise<Scene> {
  const shop = await createOwnerShop()
  const manager = await memberOf(shop)
  const email = `guest-${randomUUID()}@example.com`
  const starter = await chatVisitor()
  const chat = await guestChat(shop.shopId, { started_visitor_id: starter.id, guest_email: email })
  const g =
    through === 'email'
      ? await chatGuest({ verified_email: email, verified_at: db.raw('now()') })
      : await chatGuest()
  if (through === 'link') {
    await db.table('chat_visitor_openings').insert({
      visitor_id: g.id,
      conversation_id: chat.id,
      expires_at: db.raw(`now() + interval '1 day'`),
    })
  }
  const request: Party['request'] = (method, path, body) =>
    callWith(g.client, g.token, method, path, body)
  return {
    shopId: shop.shopId,
    shopSlug: shop.slug,
    shopName: shop.name,
    conversationId: chat.id,
    visitorId: g.id,
    sender: customerParty(request, chat.id, null),
    reader: shopParty(manager.request, shop.slug, chat.id, manager.userId),
  }
}

export const linkScene = () => reachedScene('link')
export const verifiedScene = () => reachedScene('email')

// Sender: a manager of the shop; reader: the account whose chat it is.
export async function memberScene(): Promise<Scene> {
  const shop = await createOwnerShop()
  const manager = await memberOf(shop)
  const { chat, party } = await accountParty(shop)
  return {
    shopId: shop.shopId,
    shopSlug: shop.slug,
    shopName: shop.name,
    conversationId: chat.id,
    visitorId: null,
    sender: shopParty(manager.request, shop.slug, chat.id, manager.userId),
    reader: party,
  }
}

export type SceneMaker = { name: string; make: () => Promise<Scene> }

// The four callers of 06 §13.8: the three of the customer's side and the shop's.
export const SCENES: SceneMaker[] = [
  { name: 'an account', make: accountScene },
  { name: 'a guest', make: guestScene },
  { name: 'a guest through an emailed link', make: linkScene },
  { name: 'a shop member', make: memberScene },
]

// What a ready photo has when a test says nothing else: a picture that is not square.
export const PHOTO_SIZE = { width: 1200, height: 900 }

export type PhotoOptions = {
  // Who uploaded it; the sender's side unless a test says otherwise.
  side?: Side
  // How far its upload is.
  status?: 'pending_upload' | 'processing' | 'ready' | 'rejected' | 'deleted'
  // `open`: time left (24 hours, as an upload leaves it); `late`: its time is past; `held`: a
  // message kept it already, so it has no time at all (and still no message).
  time?: 'open' | 'late' | 'held'
  // Seconds from now to `delete_after` instead of `time`, negative for one that has passed.
  deleteAfterIn?: number
  // The message that holds it, and its place in it: a photo that was sent (kept, so no time left).
  message?: { id: string; position: number }
  width?: number
  height?: number
}

// The columns each status needs (04a §7.13).
function statusColumns(status: NonNullable<PhotoOptions['status']>, width: number, height: number) {
  const upload = { upload_etag: '"e"', upload_bytes: 2048 }
  if (status === 'processing') return upload
  if (status === 'rejected') return { rejection_reason: 'The file is empty.' }
  if (status !== 'ready') return {}
  return {
    ...upload,
    sha256: Buffer.alloc(32),
    processed_at: db.raw('now()'),
    width,
    height,
  }
}

const TIMES = {
  open: () => db.raw(`now() + interval '24 hours'`),
  late: () => db.raw(`now() - interval '1 minute'`),
  held: () => null,
}

// The `delete_after` that the options ask for: none for a sent photo, else the seconds or the named time.
function timeOf(options: PhotoOptions) {
  if (options.message) return null
  if (options.deleteAfterIn !== undefined) {
    return db.raw('clock_timestamp() + make_interval(secs => ?::float8)', [options.deleteAfterIn])
  }
  return TIMES[options.time ?? 'open']()
}

/*
 * One photo of `chat`, written straight into the tables: its `media_assets` row of kind
 * `chat_image` and the `conversation_photos` row that says whose it is, with no message yet.
 * `ready` by default, with time left and the uploaded picture's size (`PHOTO_SIZE`).
 */
export async function chatPhoto(chat: Chat, side: Side, options: PhotoOptions = {}) {
  const id = randomUUID()
  const status = options.status ?? 'ready'
  await insertChatImage(chat.shopId, {
    id,
    status,
    original_key: chatUploadKey(chat.shopId, id),
    delete_after: timeOf(options),
    ...statusColumns(
      status,
      options.width ?? PHOTO_SIZE.width,
      options.height ?? PHOTO_SIZE.height
    ),
  })
  await db.table('conversation_photos').insert(
    conversationPhotoValues(chat, id, {
      side: options.side ?? side,
      message_id: options.message?.id ?? null,
      position: options.message?.position ?? null,
    })
  )
  return id
}

// `count` ready photos of the scene's sender, each of its own size, in the order they are made.
export async function senderPhotos(scene: Scene, count: number) {
  const ids: string[] = []
  for (let index = 0; index < count; index++) {
    ids.push(
      await chatPhoto(chatOf(scene), scene.sender.side, {
        width: 1000 + index,
        height: 800 + index,
      })
    )
  }
  return ids
}

// The size `senderPhotos` gave its `index`th photo.
export const sizeOf = (index: number) => ({ width: 1000 + index, height: 800 + index })

export const sendBody = (overrides: Record<string, unknown> = {}) => ({
  client_message_id: randomUUID(),
  body: 'Here are the photos.',
  ...overrides,
})

type Signal = { channel: string; payload: unknown }

// The chat signals Transmit broadcasts from now on; call `stop` in a `finally`.
export function listen() {
  const seen: Signal[] = []
  const stop = transmit.on('broadcast', (message) => {
    if (message.channel.startsWith('chat/')) seen.push(message)
  })
  return { seen, stop }
}

// The [field, code] pairs of a problem's `errors`.
export const fields = (body: { errors?: { field: string | null; code: string }[] }) =>
  (body.errors ?? []).map((item) => [item.field, item.code])

/*
 * Everything a refused send must leave as it was: the conversations' rows (the times, the browser
 * that started them, the proof of an address), their messages and cards, the photo rows with
 * their message and place, the media rows with their status and time, the checks of a reply email
 * that are queued, and what the store was asked (a send asks it nothing).
 */
export async function snapshot(shopIds: string[], storage: MemoryObjectStorage) {
  const conversations = await db.rawQuery(
    `SELECT id, last_message_at::text AS last_message, last_customer_message_at::text AS last_customer,
            last_shop_message_at::text AS last_shop, customer_read_at::text AS customer_read,
            shop_read_at::text AS shop_read, started_visitor_id,
            guest_email_proved_at::text AS proved
       FROM conversations WHERE shop_id = ANY(?::uuid[]) ORDER BY id`,
    [shopIds]
  )
  const messages = await db.rawQuery(
    `SELECT id, conversation_id, kind, body, photo_count, client_message_id
       FROM conversation_messages WHERE shop_id = ANY(?::uuid[]) ORDER BY id`,
    [shopIds]
  )
  const photos = await db.rawQuery(
    `SELECT media_asset_id, conversation_id, side, message_id, position
       FROM conversation_photos WHERE shop_id = ANY(?::uuid[]) ORDER BY media_asset_id`,
    [shopIds]
  )
  const media = await db.rawQuery(
    `SELECT id, status, delete_after::text AS delete_after
       FROM media_assets WHERE shop_id = ANY(?::uuid[]) AND kind = 'chat_image' ORDER BY id`,
    [shopIds]
  )
  const checks = await queued('messaging.message_waiting')
  return {
    conversations: conversations.rows,
    messages: messages.rows,
    photos: photos.rows,
    media: media.rows,
    checks: checks.length,
    store: {
      presigned: storage.presigned.length,
      deleted: storage.deleted.length,
      written: storage.written.length,
      reads: storage.reads.length,
    },
  }
}

// The row of a conversation as the tests of a take-over read it.
export const conversationRow = (id: string) =>
  db.from('conversations').where('id', id).firstOrFail()

// The messages of a conversation, oldest first.
export const messagesOf = (conversationId: string) =>
  db
    .from('conversation_messages')
    .where('conversation_id', conversationId)
    .orderBy([
      { column: 'created_at', order: 'asc' },
      { column: 'id', order: 'asc' },
    ])

// The photo rows of a message, in their order.
export const photosOfMessage = (messageId: string) =>
  db.from('conversation_photos').where('message_id', messageId).orderBy('position')

export const photoRow = (id: string) =>
  db.from('conversation_photos').where('media_asset_id', id).firstOrFail()

export const assetRow = (id: string) => db.from('media_assets').where('id', id).firstOrFail()

// One member of a row, read where a test needs it (lint: no member access on an await expression).

// When the clean-up may take the photo; null once a message has kept it.
export async function deleteAfterOf(photoId: string) {
  const row = await assetRow(photoId)
  return row.delete_after as Date | null
}

// The message that holds the photo, or null.
export async function messageOfPhoto(photoId: string) {
  const row = await photoRow(photoId)
  return row.message_id as string | null
}

// The browser that started the conversation, or took it over.
export async function startedBy(conversationId: string) {
  const row = await conversationRow(conversationId)
  return row.started_visitor_id as string | null
}

// When the conversation's guest address was proved, or null.
export async function provedAtOf(conversationId: string) {
  const row = await conversationRow(conversationId)
  return row.guest_email_proved_at as Date | null
}

/*
 * Runs `run` and answers what it returned with the SQL of every statement that the application sent
 * meanwhile, so a test can count the reads of a page. Lucid reports a statement when its client has
 * `debug` on and somebody listens to `db:query`; the client in use (the test's own transaction, in the
 * functional suite) is switched on for the run and back after it. The event is emitted without being
 * awaited, so the listener stays one turn longer.
 */
export async function recordQueries<T>(run: () => Promise<T>) {
  const client = db.connection()
  const before = client.debug
  const statements: string[] = []
  const listener = (event: { sql: string }) => {
    statements.push(event.sql)
  }
  emitter.on('db:query', listener)
  client.debug = true
  try {
    const value = await run()
    await nextTurn()
    return { value, statements }
  } finally {
    client.debug = before
    emitter.off('db:query', listener)
  }
}
