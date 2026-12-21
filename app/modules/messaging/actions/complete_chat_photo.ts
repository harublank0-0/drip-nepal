import { DomainError } from '#exceptions/domain_error'
import { completeMediaUpload } from '#modules/media/actions/complete_media_upload'
import {
  chatPhotoInScope,
  type ChatPhotoState,
  type ConversationScope,
} from '#modules/messaging/queries'

/*
 * `completeChatPhoto` and `completeShopChatPhoto` (docs/06 §13.8 "Photos"; 03 §7.5; 04a §7.13;
 * 07 TM-15, TM-16; chat part C5, proposed): the file has arrived, so check it. Not ⚷ (06 §7.7). The
 * controller has checked the caller, the chat switch (P7: before the photo is looked up, so a
 * paused chat is 503 whatever the ID), the query and the body, which must be empty or `{}`. The
 * shop's status is not asked, not even on the customer's side: the send that names the photo asks
 * it. Then:
 *
 * 1. The photo is found by its ID in this conversation, on the caller's side, with the conversation
 *    in the caller's scope, in one statement (`chatPhotoInScope`), else 404 `NOT_FOUND` with the
 *    body of an unknown ID: another conversation's photo, the other side's, one of a chat the caller
 *    does not reach, a product image's or any other upload's ID, and an unknown one are the same
 *    answer (T-SEC-006, T-SEC-046, T-SEC-001). Neither side's photo is ever finished by the other.
 * 2. What follows is `completeMediaUpload`, as for a product image: a photo no longer
 *    `pending_upload` is 409 `INVALID_STATE_TRANSITION`; no file yet is 409 `CONFLICT` with
 *    `upload_missing`, which writes nothing, so the page may PUT again while the URL lasts and finish
 *    once more; a store that does not answer is 503. A file that is empty, above 10 MB or of another
 *    type is `rejected` at once, with its reason, and the file is deleted. Otherwise one
 *    compare-and-set from `pending_upload` moves it to `processing` with the file's ETag and size,
 *    and `media.process_upload` is sent in the same transaction. Two finishes at once give one of
 *    each: one 202 and one 409 (T-SHOP-021).
 *
 * `media` loads the asset again by its shop and ID, and `authorize` is its hook for the kind: only a
 * `chat_image` is ours to finish, whatever a row says. It takes over nobody's chat and sends no
 * signal.
 */
export type CompleteChatPhotoCommand = {
  scope: ConversationScope
  conversationId: string
  photoId: string
  requestId: string | null
}

export async function completeChatPhoto(
  command: CompleteChatPhotoCommand
): Promise<ChatPhotoState> {
  const photo = await chatPhotoInScope(command.scope, command.conversationId, command.photoId)
  if (!photo) throw new DomainError('NOT_FOUND')
  const asset = await completeMediaUpload(
    { shopId: photo.shopId, mediaAssetId: photo.id },
    {
      requestId: command.requestId,
      // Defence in depth, untested on purpose: the tables' own constraints let only a `chat_image`
      // into `conversation_photos`, so no request reaches this refusal.
      authorize: (kind) => {
        if (kind !== 'chat_image') throw new DomainError('NOT_FOUND')
      },
    }
  )
  return { id: asset.id, status: asset.status, rejectionReason: asset.rejectionReason }
}
