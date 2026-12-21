import db from '@adonisjs/lucid/services/db'
import { DomainError } from '#exceptions/domain_error'
import { readChatPhoto } from '#modules/media/actions/private_photos'
import { CHAT_PHOTO_SIZES, type ChatPhotoSize } from '#modules/media/queries'
import { whereCustomer } from '#modules/messaging/internal/customer_scope'
import type { ConversationScope } from '#modules/messaging/queries'

/*
 * `viewChatPhoto` and `viewShopChatPhoto` (docs/06 §13.8 "Photos", "Opening one"; 07 §4.6 "Photos in
 * a chat", TM-16; 03 §7.5 "Shown", §12.5; chat part C5, proposed): the picture of a sent photo, for
 * whoever reaches its conversation at this moment and for nobody else, on every request, whatever
 * the browser has in its cache. The controller has charged the caller's limit (`chat_photo_view`),
 * answered the 401 or the shop's resolution, permission and gate, and refused any query parameter.
 * This action does the rest, in this order:
 *
 * 1. The photo, in one statement: held by a message, in the conversation of the path, and that
 *    conversation the caller's own, by the rule that decides it for every other chat read
 *    (`whereCustomer`, the shop's `shop_id`). Else 404 `NOT_FOUND` with the body of an unknown ID:
 *    a photo of another conversation, also of the caller's own, one of a chat that the caller does
 *    not reach, one that is not sent yet (its sender's too: the sender's browser has the file),
 *    one removed by hand (it has lost its row), and an unknown ID are one answer (T-SEC-049,
 *    T-SEC-006, T-SEC-046, T-SEC-001). `{size}` that is not one of `CHAT_PHOTO_SIZES` is 404 too,
 *    though the route has refused it already.
 * 2. `If-None-Match`, only for a caller who may see the photo, so a refusal is never a 304: the
 *    picture's own tag, `"<photo ID>-<size>"`, answers 304 and no storage is asked, since a copy is
 *    never rewritten. The comparison is weak (`W/` is ignored) and the header may be a list, of
 *    which one tag must match. `*` matches nothing here: the picture is answered with 200.
 * 3. Otherwise the copy is read (`readChatPhoto`, outside any transaction). It is 404 when it is
 *    gone, and a store that does not answer is the 503 `PROVIDER_UNAVAILABLE` of the adapter's own
 *    error, which is left to propagate.
 *
 * It writes nothing and sends no signal, so a view never counts as the seller being active
 * (07 §3.4). No answer, header or log line holds an object key or a storage address: the key
 * follows from the photo's shop and ID inside `media`, and the answer is the bytes.
 */
export type ViewChatPhotoCommand = {
  scope: ConversationScope
  conversationId: string
  photoId: string
  size: string
  // The request's header as it came, or null when it has none.
  ifNoneMatch: string | null
  requestId: string | null
}

export type ChatPhotoView =
  | { kind: 'not_modified'; etag: string }
  | { kind: 'picture'; etag: string; bytes: Buffer }

// The route's `{size}` matcher lets only these two words through, so this check cannot be reached by
// a request; it is defence in depth, and the guard of `readChatPhoto` is the other one.
const isChatPhotoSize = (size: string): size is ChatPhotoSize =>
  (CHAT_PHOTO_SIZES as readonly string[]).includes(size)

// The picture's own tag: its ID and the size, quoted. A copy never changes, so neither does the tag.
export const chatPhotoEtag = (photoId: string, size: ChatPhotoSize) => `"${photoId}-${size}"`

/*
 * Whether `If-None-Match` names `etag`: a weak comparison over a comma-separated list. `*` is not
 * a tag, so it matches nothing, and a header that is not there or is empty matches nothing either.
 */
export function ifNoneMatchHolds(header: string | null, etag: string): boolean {
  if (header === null) return false
  return header.split(',').some((part) => {
    const tag = part.trim()
    return (tag.startsWith('W/') ? tag.slice(2) : tag) === etag
  })
}

/*
 * The photo that a message of this conversation holds, when the conversation is the caller's: its
 * ID and its shop, which is the conversation's own and never input. `conversation_photos.message_id`
 * is null until a send holds the photo, and its composite key keeps the message in the photo's own
 * conversation; the join says it again. A row that is not found says nothing of why.
 */
async function heldPhoto(scope: ConversationScope, conversationId: string, photoId: string) {
  const query = db
    .from('conversation_photos as p')
    .join('conversation_messages as m', 'm.id', 'p.message_id')
    .join('conversations as c', 'c.id', 'p.conversation_id')
    .whereRaw('m.conversation_id = p.conversation_id')
    .where('p.media_asset_id', photoId)
    .where('p.conversation_id', conversationId)
  if ('customer' in scope) whereCustomer(query, scope.customer, 'c')
  else query.where('c.shop_id', scope.shopId)
  const row: { media_asset_id: string; shop_id: string } | null = await query
    .select('p.media_asset_id', 'p.shop_id')
    .first()
  return row ? { id: row.media_asset_id, shopId: row.shop_id } : null
}

export async function viewChatPhoto(command: ViewChatPhotoCommand): Promise<ChatPhotoView> {
  const size = command.size
  if (!isChatPhotoSize(size)) throw new DomainError('NOT_FOUND')

  const photo = await heldPhoto(command.scope, command.conversationId, command.photoId)
  if (!photo) throw new DomainError('NOT_FOUND')

  const etag = chatPhotoEtag(photo.id, size)
  if (ifNoneMatchHolds(command.ifNoneMatch, etag)) return { kind: 'not_modified', etag }

  const bytes = await readChatPhoto(photo.shopId, photo.id, size, {
    requestId: command.requestId,
  })
  if (!bytes) throw new DomainError('NOT_FOUND')
  return { kind: 'picture', etag, bytes }
}
