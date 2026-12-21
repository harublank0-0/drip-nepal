import { randomInt, randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import sharp from 'sharp'
import { chatCopyKey } from '#modules/media/domain/media_keys'
import { CHAT_PHOTO_SIZES, type ChatPhotoSize } from '#modules/media/queries'
import { forgetKeys, type Guest } from '#tests/support/identity'
import { withChatCookie } from '#tests/support/chat_guests'
import type { MemoryObjectStorage } from '#tests/support/object_storage'
import {
  conversationPhotoValues,
  guestMessageValues,
  insertChatImage,
  insertUser,
} from '#tests/support/schema_rows'

/*
 * Fixtures and calls of the tests of a chat photo's view (docs/06 §13.8 "Opening one"; 07 §4.6
 * "Photos in a chat"; chat part C5; T-SEC-049, T-API-014, T-OPS-029), built straight from the table
 * rows of tests/support/schema_rows.ts so that they do not wait for the send that puts a photo in a
 * message. A sent photo is a ready `chat_image` row with no `delete_after`, its
 * `conversation_photos` row with a message and a position, and its two copies in the fake object
 * store under the keys the worker writes (`chatCopyKey`), each a real WebP of its own, so a test
 * can say which bytes it was given.
 *
 * The limiter store commits on its own connection, so a test that reads as a signed-in user or as
 * a guest browser deletes the `chat_photo_view` keys it made (`forgetViews`, docs/10 §3.3); the
 * `chat_guest_ip` keys of the networks of `visitor()` and `customer()` go with `forgetMade` of
 * tests/support/checkout.ts.
 */

export type Side = 'customer' | 'shop'
export type Chat = { id: string; shopId: string }

export type SentPhoto = {
  id: string
  shopId: string
  conversationId: string
  messageId: string
  side: Side
  // The bytes of each copy in the store.
  bytes: Record<ChatPhotoSize, Buffer>
}

// A colour for each copy of each photo, so that no two copies of a run are the same bytes.
let colour = randomInt(1, 60_000)

// A real lossless WebP, so a colour is kept exactly and two copies never encode alike.
function copyOf(size: ChatPhotoSize) {
  colour += 1
  const [width, height] = size === 'thumb' ? [48, 36] : [160, 120]
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: colour & 255, g: (colour >> 8) & 255, b: size === 'thumb' ? 7 : 99 },
    },
  })
    .webp({ lossless: true })
    .toBuffer()
}

// Puts the two copies of `photoId` in the store, as the worker leaves them.
async function storeCopies(storage: MemoryObjectStorage, shopId: string, photoId: string) {
  const bytes = {} as Record<ChatPhotoSize, Buffer>
  for (const size of CHAT_PHOTO_SIZES) {
    bytes[size] = await copyOf(size)
    storage.upload('private', chatCopyKey(shopId, photoId, size), bytes[size], 'image/webp')
  }
  return bytes
}

// A text message of `side` in `chat` that was sent with `photo_count` photos.
export async function photoMessage(chat: Chat, side: Side, photoCount = 1) {
  const [row] = await db
    .table('conversation_messages')
    .insert(
      guestMessageValues(chat, {
        author_side: side,
        author_user_id: side === 'shop' ? await insertUser() : null,
        body: 'Here is the picture.',
        photo_count: photoCount,
      })
    )
    .returning('id')
  return row.id as string
}

/*
 * A ready photo with its row: held by a message of `chat` unless `held` is false, and then not sent
 * yet, with a time to be deleted in 24 hours, as the upload leaves it before a send. `side` is whose
 * upload it is. `options.messageId` and `options.position` put it in a message that already
 * exists, as a second photo.
 */
async function readyPhoto(
  storage: MemoryObjectStorage,
  chat: Chat,
  side: Side,
  held: boolean,
  options: { messageId?: string; position?: number } = {}
): Promise<SentPhoto> {
  const id = randomUUID()
  const messageId = held ? (options.messageId ?? (await photoMessage(chat, side))) : null
  await insertChatImage(chat.shopId, {
    id,
    status: 'ready',
    original_key: chatCopyKey(chat.shopId, id, 'full'),
    upload_etag: '"e"',
    upload_bytes: 2048,
    sha256: Buffer.alloc(32),
    processed_at: db.raw('now()'),
    width: 160,
    height: 120,
    ...(held ? { delete_after: null } : {}),
  })
  await db.table('conversation_photos').insert(
    conversationPhotoValues(chat, id, {
      side,
      message_id: messageId,
      position: held ? (options.position ?? 1) : null,
    })
  )
  const bytes = await storeCopies(storage, chat.shopId, id)
  return {
    id,
    shopId: chat.shopId,
    conversationId: chat.id,
    messageId: messageId ?? '',
    side,
    bytes,
  }
}

// A photo that a message of `side` holds, with both copies in the store.
export const sentPhoto = (
  storage: MemoryObjectStorage,
  chat: Chat,
  side: Side = 'customer',
  options: { messageId?: string; position?: number } = {}
) => readyPhoto(storage, chat, side, true, options)

// A photo of `side` that no message holds yet, also with both copies in the store.
export const unsentPhoto = (storage: MemoryObjectStorage, chat: Chat, side: Side = 'customer') =>
  readyPhoto(storage, chat, side, false)

// The key in the fake store of one copy of a photo, as `ObjectStorage.read` is asked for it.
export const copyKeyOf = (photo: { shopId: string; id: string }, size: ChatPhotoSize) =>
  `private/${chatCopyKey(photo.shopId, photo.id, size)}`

// Takes a copy out of the store, as a bucket that lost it would.
export const loseCopy = (storage: MemoryObjectStorage, photo: SentPhoto, size: ChatPhotoSize) =>
  storage.objects.delete(copyKeyOf(photo, size))

// The picture's own tag, as the API sends it and a browser sends it back.
export const etagOf = (photoId: string, size: string) => `"${photoId}-${size}"`

export type Viewed = { status: number; headers: Headers; body: Buffer }

/*
 * One GET of `path` by `client`'s browser, with its bytes unread as text: `token` is the `dn_chat`
 * cookie it holds (`null` for none, left out to send the browser's own jar, which is what a
 * signed-in client wants), `etag` is sent as `If-None-Match`, and `headers` are sent as they are.
 * The client network goes as the forwarded address.
 */
export async function openPicture(
  client: Guest,
  path: string,
  options: { token?: string | null; etag?: string; headers?: Record<string, string> } = {}
): Promise<Viewed> {
  const headers: Record<string, string> = { 'X-Forwarded-For': client.ip }
  if (options.token !== undefined) Object.assign(headers, withChatCookie(client, options.token))
  if (options.etag !== undefined) headers['If-None-Match'] = options.etag
  Object.assign(headers, options.headers)
  const response = await client.browser.request(path, { method: 'GET', headers })
  return {
    status: response.status,
    headers: response.headers,
    body: Buffer.from(await response.arrayBuffer()),
  }
}

// The problem a refusal answers, without its `request_id`, which differs for each request.
export function problemOf(viewed: Viewed) {
  const problem = JSON.parse(viewed.body.toString('utf8')) as Record<string, unknown>
  return Object.fromEntries(Object.entries(problem).filter(([member]) => member !== 'request_id'))
}

// The readers whose `chat_photo_view` keys a test made: signed-in user IDs and guest token hashes (hex).
const readers: string[] = []

// Notes the key of a reader's point of `chat_photo_view`, which `forgetViews` deletes.
export function viewedBy(key: string) {
  readers.push(key)
}

export async function forgetViews() {
  for (const key of readers.splice(0)) await forgetKeys('chat_photo_view', key)
}

// The tables a view, a refused command or a refused removal must leave exactly as they were.
const SNAPSHOT_TABLES = [
  'audit_logs',
  'chat_email_codes',
  'chat_visitor_openings',
  'chat_visitors',
  'conversation_messages',
  'conversation_photos',
  'conversations',
  'media_assets',
] as const

// Every row of those tables as PostgreSQL's text of it, so that any column that moved shows.
export async function snapshot() {
  const rows: Record<string, string[]> = {}
  for (const table of SNAPSHOT_TABLES) {
    const result: { rows: { snap: string }[] } = await db.rawQuery(
      `SELECT t::text AS snap FROM ${table} t ORDER BY 1`
    )
    rows[table] = result.rows.map((item) => item.snap)
  }
  return rows
}
