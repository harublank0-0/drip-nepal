import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { releaseChatPhotos } from '#modules/media/actions/private_photos'

/*
 * Deletes conversations for good, with their messages, their photos' rows and what links have
 * opened (docs/04a §14.4 "The deletion of old chats", all three `ON DELETE CASCADE`): the step that
 * whoever deletes a chat takes inside its own transaction, today the nightly `messaging.purge_expired`.
 *
 * The caller has locked these conversations `FOR UPDATE` in this transaction, and has decided that
 * they go: age, hold and owner are not asked here.
 *
 * The cascade deletes the rows of `conversation_photos` and not the photos themselves, so they are
 * released first (`releaseChatPhotos`, 04a §7.13), sent and unsent alike. The locks are taken in the
 * order of a send (04a §14.4 "Photos in the lock order"): the conversation, then its rows of
 * `conversation_photos` in the order of their IDs, then the `media_assets` rows, one shop after the
 * other. No upload can add a photo in between, since its transaction takes the conversation's row
 * first.
 *
 * It answers the photos it released. Once the caller has committed, it hands them to
 * `deleteReleasedPhotos`, outside any transaction; the nightly clean-up takes what that leaves.
 */
const LOCK_PHOTOS = `SELECT media_asset_id AS id, shop_id FROM conversation_photos
   WHERE conversation_id = ANY(?::uuid[])
   ORDER BY media_asset_id
     FOR UPDATE`

const DELETE_CHATS = `DELETE FROM conversations WHERE id = ANY(?::uuid[])`

export async function deleteLockedConversations(
  trx: TransactionClientContract,
  chats: readonly { id: string; shopId: string }[]
): Promise<{ photoIds: string[] }> {
  if (chats.length === 0) return { photoIds: [] }
  const ids = chats.map((chat) => chat.id)
  const photos: { rows: { id: string; shop_id: string }[] } = await trx.rawQuery(LOCK_PHOTOS, [ids])

  const photoIds: string[] = []
  for (const shopId of new Set(chats.map((chat) => chat.shopId))) {
    const ofShop = photos.rows.filter((photo) => photo.shop_id === shopId)
    const released = await releaseChatPhotos(
      trx,
      shopId,
      ofShop.map((photo) => photo.id)
    )
    photoIds.push(...released)
  }

  await trx.rawQuery(DELETE_CHATS, [ids])
  return { photoIds }
}
