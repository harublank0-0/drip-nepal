import app from '@adonisjs/core/services/app'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { CHAT_PHOTO_SIZES, chatCopyKey, type ChatPhotoSize } from '#modules/media/domain/media_keys'
import { CHAT_PHOTO_COPY_MAX_BYTES, CLEANUP_MARGIN_HOURS } from '#modules/media/domain/media_limits'
import { PHOTOS_PAST_THEIR_TIME, cleanUp, newTally } from '#modules/media/internal/clean_up'
import { ObjectStorage } from '#modules/platform/ports/object_storage'

/*
 * What `messaging` does with a chat photo once it is uploaded (docs/03 §4.4,
 * §7.5 "Chat photos"; 04a §7.13; 07 TM-16; chat part C5, proposed). `media`
 * knows the file and `delete_after`, the time from which the clean-up may have
 * it, and nothing of the chat: whose photo it is, and which message holds it,
 * the caller has checked in `conversation_photos` before it calls any of these.
 *
 * - `keepChatPhotos` and `releaseChatPhotos` run in the caller's transaction,
 *   with the message they belong to. Both lock the rows in the order of their
 *   IDs before they change them, whatever the order of the request, so two
 *   transactions with the same photos wait for each other and never deadlock.
 * - `deleteReleasedPhotos` and `readChatPhoto` call the store, so they run
 *   outside any transaction (T-ARCH-003).
 *
 * No key or address leaves this module: a photo is answered as bytes.
 */

/*
 * The send keeps its photos: `delete_after` is emptied, so the clean-up never
 * takes them again. Only a photo that is `ready`, of this shop, and whose time
 * has not come; the IDs it kept are answered, and the caller refuses the
 * message when one is missing. A photo kept before has no time, so nobody
 * keeps it twice.
 *
 * `clock_timestamp()` and not `now()`: the send has waited for the chat's row
 * before it comes here, and `now()` is the start of the transaction, before
 * that wait, while the photo must still have time when it is taken. From then
 * on the send has the whole of `CLEANUP_MARGIN_HOURS` to commit, since the
 * clean-up only takes a photo that long after its time, so the two never meet.
 */
const KEEP = `WITH kept AS MATERIALIZED (
    SELECT id FROM media_assets
     WHERE shop_id = ? AND id = ANY(?::uuid[]) AND kind = 'chat_image'
       AND status = 'ready' AND delete_after > clock_timestamp()
     ORDER BY id
       FOR UPDATE
  )
  UPDATE media_assets m SET delete_after = NULL
    FROM kept
   WHERE m.id = kept.id
  RETURNING m.id`

export async function keepChatPhotos(
  trx: TransactionClientContract,
  shopId: string,
  ids: readonly string[]
): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const result = await trx.rawQuery(KEEP, [shopId, [...ids]])
  return new Set((result.rows as { id: string }[]).map((row) => row.id))
}

/*
 * Gives photos back to the clean-up: one removed by hand, and those of a chat
 * that is purged (chat part C6). The time is set behind the margin already, so
 * `deleteReleasedPhotos` takes them as soon as the caller has committed, and
 * the next nightly run takes what that could not delete. In any status: a
 * photo the worker still has is deleted too, and the worker then keeps nothing
 * of it. `now()` here, the start of the transaction: the clean-up's own `now()`
 * comes later, so it always finds the time reached.
 *
 * It answers the IDs it released, in no order: one that is `deleted` already, of
 * another shop or of another kind is not among them (04a §7.13).
 */
const RELEASE = `WITH released AS MATERIALIZED (
    SELECT id FROM media_assets
     WHERE shop_id = ? AND id = ANY(?::uuid[]) AND kind = 'chat_image' AND status <> 'deleted'
     ORDER BY id
       FOR UPDATE
  )
  UPDATE media_assets m SET delete_after = now() - make_interval(hours => ?::int)
    FROM released
   WHERE m.id = released.id
  RETURNING m.id`

export async function releaseChatPhotos(
  trx: TransactionClientContract,
  shopId: string,
  ids: readonly string[]
): Promise<string[]> {
  if (ids.length === 0) return []
  const result = await trx.rawQuery(RELEASE, [shopId, [...ids], CLEANUP_MARGIN_HOURS])
  return (result.rows as { id: string }[]).map((row) => row.id)
}

/*
 * The clean-up of these photos now, once `releaseChatPhotos` has committed: the
 * same rule and the same steps as the nightly run, so an ID that was not
 * released keeps its photo. One that cannot be deleted does not stop the
 * others, and the store's error is thrown at the end; the nightly run takes it.
 */
export async function deleteReleasedPhotos(
  ids: readonly string[],
  requestId: string | null
): Promise<{ deleted: number }> {
  const tally = newTally()
  await cleanUp(PHOTOS_PAST_THEIR_TIME, tally, { limit: ids.length, requestId, ids })
  if (tally.lastError) throw tally.lastError
  return { deleted: tally.deleted }
}

/*
 * One copy of a photo, for the API to answer; null when the object is gone, and
 * for a `size` that is not one of `CHAT_PHOTO_SIZES`, which the type forbids but
 * a route may let through: the key is then never built, so no other object of
 * the bucket can be read through this. The caller has found the photo in its
 * reader's own chat first (07 §4.6). No ETag condition (`ifMatch: null`): only
 * the worker writes this key, always the same picture. A copy is small, so one
 * above `CHAT_PHOTO_COPY_MAX_BYTES` is not ours and is not answered.
 */
export async function readChatPhoto(
  shopId: string,
  mediaAssetId: string,
  size: ChatPhotoSize,
  ctx: { requestId: string | null }
): Promise<Buffer | null> {
  if (!CHAT_PHOTO_SIZES.includes(size)) return null
  const storage = await app.container.make(ObjectStorage)
  const copy = await storage.read(
    'private',
    chatCopyKey(shopId, mediaAssetId, size),
    { ifMatch: null, maxBytes: CHAT_PHOTO_COPY_MAX_BYTES },
    { requestId: ctx.requestId, timeoutMs: 5000 }
  )
  return copy.outcome === 'read' ? copy.body : null
}
