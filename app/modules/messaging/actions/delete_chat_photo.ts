import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import { recordAudit } from '#modules/audit/actions/record_audit'
import { deleteReleasedPhotos, releaseChatPhotos } from '#modules/media/actions/private_photos'
import { errorLogFields } from '#modules/platform/log_fields'
import { withTx } from '#modules/platform/tx'

/*
 * The removal of one sent chat photo by hand (docs/11 §10.18; 06 §13.8 "Not sent, or removed"; 04a
 * §14.10, §15.3 "Chat photos"; 07 TM-16; chat part C5, proposed), which `node ace
 * chat:delete-photo` calls. No screen or API operation deletes a photo, and no staff member opens
 * one: an operator names it by its ID, after somebody has asked. The command parses and asks; the
 * rest is here.
 *
 * - `findSentChatPhoto` reads what the operator must compare with the request before it is
 *   confirmed: the chat's shop and the time of the message that holds the photo. It is null for a
 *   photo that is not sent, one removed before, a product image's ID, and an unknown one: only a
 *   sent photo of a chat has a row here.
 * - `removeChatPhoto` is one transaction and then the store, in the lock order of a send (04a §14.4
 *   "Locks"): the conversation's row, then the photo's row of `conversation_photos`, then the
 *   media row (`releaseChatPhotos`, which sets `delete_after` behind the clean-up's margin). The
 *   photo's row is deleted and one `chat.photo_delete` audit row is written, in the same
 *   transaction: `actor_type` `system`, no actor, role or `ip_hash`, the run's ID as `request_id`,
 *   `subject_type` `media_asset`, the photo's ID, the conversation's shop, and `changes`
 *   `{"source": "host_command", "message_id": "<id>"}`: IDs only, never a name, a key or the reason
 *   it was asked for (T-SEC-102). The message keeps its text and `photo_count`, so the lists show
 *   how many photos were removed by hand. Once the row is gone, the photo opens for neither side
 *   and from no browser's cache (`viewChatPhoto` looks the row up on every request).
 * - After the commit `deleteReleasedPhotos` deletes the copies and the upload file, outside any
 *   transaction. A store that does not answer does not undo the removal: the photo is closed
 *   already, the error is logged by its class alone, and the nightly clean-up (`media.cleanup_abandoned`)
 *   takes the objects, which is `objectsDeleted: false`.
 *
 * Null from `removeChatPhoto` means the photo is no sent photo any more: another run removed it
 * between the read and the lock. Nothing is written then.
 */
export type SentChatPhoto = {
  id: string
  shopId: string
  shopName: string
  conversationId: string
  messageId: string
  // When the message that holds the photo was written.
  messageAt: Date
}

export type ChatPhotoRemoval = {
  id: string
  messageId: string
  // False when the store did not delete the objects now: the nightly clean-up takes them.
  objectsDeleted: boolean
}

const FIND = `SELECT p.media_asset_id AS id, p.shop_id, s.name AS shop_name,
         p.conversation_id, p.message_id, m.created_at AS message_at
    FROM conversation_photos p
    JOIN conversation_messages m ON m.id = p.message_id AND m.conversation_id = p.conversation_id
    JOIN shops s ON s.id = p.shop_id
   WHERE p.media_asset_id = ?`

const LOCK_CONVERSATION = `SELECT id FROM conversations WHERE id = ? FOR UPDATE`

const LOCK_PHOTO = `SELECT shop_id, message_id FROM conversation_photos
   WHERE media_asset_id = ? AND conversation_id = ? AND message_id IS NOT NULL
     FOR UPDATE`

const DELETE_PHOTO = `DELETE FROM conversation_photos WHERE media_asset_id = ?`

export async function findSentChatPhoto(photoId: string): Promise<SentChatPhoto | null> {
  const result: {
    rows: {
      id: string
      shop_id: string
      shop_name: string
      conversation_id: string
      message_id: string
      message_at: Date
    }[]
  } = await db.rawQuery(FIND, [photoId])
  const row = result.rows[0]
  if (!row) return null
  return {
    id: row.id,
    shopId: row.shop_id,
    shopName: row.shop_name,
    conversationId: row.conversation_id,
    messageId: row.message_id,
    messageAt: row.message_at,
  }
}

export async function removeChatPhoto(
  photo: SentChatPhoto,
  runId: string
): Promise<ChatPhotoRemoval | null> {
  const removed = await withTx(async (trx) => {
    const chat: { rows: { id: string }[] } = await trx.rawQuery(LOCK_CONVERSATION, [
      photo.conversationId,
    ])
    if (chat.rows.length === 0) return null
    const held: { rows: { shop_id: string; message_id: string }[] } = await trx.rawQuery(
      LOCK_PHOTO,
      [photo.id, photo.conversationId]
    )
    const row = held.rows[0]
    if (!row) return null

    await releaseChatPhotos(trx, row.shop_id, [photo.id])
    await trx.rawQuery(DELETE_PHOTO, [photo.id])
    await recordAudit(trx, {
      actorType: 'system',
      action: 'chat.photo_delete',
      subjectType: 'media_asset',
      subjectId: photo.id,
      shopId: row.shop_id,
      requestId: runId,
      changes: { source: 'host_command', message_id: row.message_id },
    })
    return row.message_id
  })
  if (removed === null) return null

  let objectsDeleted = true
  try {
    await deleteReleasedPhotos([photo.id], runId)
  } catch (error) {
    objectsDeleted = false
    // The class and the SQLSTATE only: an adapter's message may quote an address or a key.
    logger.warn(
      { event: 'chat.photo_objects_not_deleted', ...errorLogFields(error) },
      'the objects of a removed chat photo were not deleted now; the nightly clean-up takes them'
    )
  }
  return { id: photo.id, messageId: removed, objectsDeleted }
}
