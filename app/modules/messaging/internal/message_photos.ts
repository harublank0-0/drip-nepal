import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DomainError } from '#exceptions/domain_error'
import { InvariantViolation } from '#exceptions/programming_errors'
import { keepChatPhotos } from '#modules/media/actions/private_photos'
import type { MessageAuthorSide } from '#modules/messaging/domain/vocabularies'

/*
 * The photos of a message that is being sent (docs/06 §13.8 "Photos"; 04a §14.5 "Photos", §14.10
 * "Attaching"; 01 AC-FR-SHOP-015-3; chat part C5, proposed): the two steps of a send that name
 * photos, `claimPhotos` before the message is written and `attachPhotos` right after its insert.
 * The caller's transaction is `trx`, the conversation's row is locked in it already (the send found
 * the conversation with its lock), and the lock order is the one 04a §14.4 "Locks" gives: the
 * conversation row first, then the `conversation_photos` rows in the order of their `media_asset_id`,
 * then the `media_assets` rows in the order of their `id` (`keepChatPhotos`). Never the other way
 * round, so two sends that name the same photos wait for each other and never deadlock.
 *
 * Every statement here has the conversation's `shop_id` and `conversation_id` in itself, from the
 * row the caller has locked and never from input (docs/09 §3.9, T-SEC-001): a photo of another chat,
 * of the same shop or of another one, is not found, and the answer is the same for it as for an
 * unknown ID.
 */

// The message of every failing index (06 §13.8 "Photos"): the same whatever the cause.
const PHOTO_UNAVAILABLE_TEXT = "This photo can't be sent any more. Add it again."

/*
 * 422 `VALIDATION_FAILED` with `photo_unavailable` on `photo_ids.<index>` for each index, in the
 * order given. Whatever the cause, so the answer tells nothing about a photo of somebody else's.
 */
export function photosUnavailable(indexes: readonly number[]): DomainError {
  return new DomainError('VALIDATION_FAILED', {
    detail: 'Some fields need attention.',
    errors: indexes.map((index) => ({
      field: `photo_ids.${index}`,
      code: 'photo_unavailable',
      message: PHOTO_UNAVAILABLE_TEXT,
    })),
  })
}

// Every index of `photoIds`: a start that would create a conversation refuses all of them.
export function everyPhotoUnavailable(photoIds: readonly string[]): DomainError {
  return photosUnavailable(photoIds.map((_, index) => index))
}

/*
 * The checks of a send's photos, in the send's transaction and under the conversation's lock, before
 * anything of the message is written. Each photo must be of this conversation and of `side`, the
 * sender's, and not sent yet (the rows of `conversation_photos` are locked `ORDER BY media_asset_id
 * FOR UPDATE`, so a photo that a send ahead of this one has just attached is found sent), and
 * `keepChatPhotos` must keep it: `ready` and not past its time. The photos it keeps stay kept until
 * the transaction ends, so a message that is refused afterwards, or that fails, gives them back to
 * the clean-up by the rollback.
 *
 * Every failing index is reported, in request order (`photosUnavailable`), and the caller's
 * transaction ends in the rollback, so the text is not written and no chat is taken over. A photo
 * that is missing, of another side, of another chat, sent already, not `ready`, late or held
 * already (a kept photo has no time left, so nobody keeps it twice) is one and the same refusal.
 */
export async function claimPhotos(
  trx: TransactionClientContract,
  conversation: { id: string; shopId: string },
  side: MessageAuthorSide,
  photoIds: readonly string[]
): Promise<void> {
  if (photoIds.length === 0) return
  const wanted = photoIds.map((id) => id.toLowerCase())
  const unsent: { media_asset_id: string }[] = await trx
    .from('conversation_photos')
    .where({ shop_id: conversation.shopId, conversation_id: conversation.id, side })
    .whereNull('message_id')
    .whereIn('media_asset_id', wanted)
    .orderBy('media_asset_id')
    .forUpdate()
    .select('media_asset_id')
  const mine = new Set(unsent.map((row) => row.media_asset_id))
  const kept = await keepChatPhotos(
    trx,
    conversation.shopId,
    wanted.filter((id) => mine.has(id))
  )
  const failing = wanted.flatMap((id, index) => (kept.has(id) ? [] : [index]))
  if (failing.length > 0) throw photosUnavailable(failing)
}

/*
 * Puts the claimed photos into the message just inserted, in the order of the request: `position`
 * 1 to 5. A compare-and-set in one statement (04a §14.10 "Attaching"): only a photo of this
 * conversation, of `side` and with no message yet changes, and `conversation_photos_message_fkey`
 * refuses a message of another conversation besides. A photo joins exactly one message of its own
 * chat. `claimPhotos` has locked these rows in this transaction, so a count short of the request is
 * a bug, not a user's mistake, and rolls the message back.
 */
const ATTACH = `UPDATE conversation_photos p
     SET message_id = ?, position = v.place
    FROM unnest(?::uuid[], ?::smallint[]) AS v(photo_id, place)
   WHERE p.media_asset_id = v.photo_id AND p.shop_id = ? AND p.conversation_id = ?
     AND p.side = ? AND p.message_id IS NULL
  RETURNING p.media_asset_id`

export async function attachPhotos(
  trx: TransactionClientContract,
  conversation: { id: string; shopId: string },
  side: MessageAuthorSide,
  messageId: string,
  photoIds: readonly string[]
): Promise<void> {
  if (photoIds.length === 0) return
  const wanted = photoIds.map((id) => id.toLowerCase())
  const result = await trx.rawQuery(ATTACH, [
    messageId,
    wanted,
    wanted.map((_, index) => index + 1),
    conversation.shopId,
    conversation.id,
    side,
  ])
  if (result.rows.length !== wanted.length) {
    throw new InvariantViolation('a claimed chat photo could not be attached to its message')
  }
}
