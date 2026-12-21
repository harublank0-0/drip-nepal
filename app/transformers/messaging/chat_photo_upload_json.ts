import type { MediaUpload } from '#modules/media/actions/create_media_upload'
import type { ChatPhotoState } from '#modules/messaging/queries'

/*
 * The answers of a chat photo's upload operations (docs/06 §13.8 "Photos", openapi
 * `ChatPhotoUploadResponse` and `ChatPhotoStateResponse`; chat part C5, proposed), the same for
 * both sides. The presigned URL is the only storage address that any chat answer holds, and it
 * targets the one upload key for 10 minutes: no key, bucket or shop of the store goes out, and
 * nothing names the member who started the upload (07 §5.2).
 *
 * `chatPhotoUploadJson` is `createChatPhoto` and `createShopChatPhoto`; `chatPhotoStateJson` is the
 * two state reads and the two finishes. The photo as a message holds it, `ChatPhoto`, is another
 * shape, with the addresses of the reader's view operation.
 */
export function chatPhotoUploadJson(result: MediaUpload) {
  return {
    photo_id: result.asset.id,
    upload_url: result.upload.url,
    headers: result.upload.headers,
    expires_at: result.upload.expiresAt.toISOString(),
  }
}

export function chatPhotoStateJson(state: ChatPhotoState) {
  return {
    id: state.id,
    status: state.status,
    rejection_reason: state.rejectionReason,
  }
}
