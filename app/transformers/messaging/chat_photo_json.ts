import type { ChatPhotoRow } from '#modules/messaging/queries'

/*
 * A photo of a message as its reader gets it (docs/06 §13.8 "Photos", openapi `ChatPhoto`; chat
 * part C5, proposed). Five members go out: `id`, `width` and `height` (the picture's size as it is
 * displayed, so a page keeps its place before it loads), and the two addresses `thumb_url` and
 * `full_url`. This is the one place that builds the addresses (ruling P2): they are paths of the
 * reader's own view operation, `viewChatPhoto` for the customer's side, a signed-in customer or a
 * guest, and `viewShopChatPhoto` for the shop's, and the view routes answer exactly these.
 *
 * - customer: `/api/v1/conversations/{conversationId}/photos/{photoId}/{size}`
 * - shop: `/api/v1/seller/shops/{shopSlug}/conversations/{conversationId}/photos/{photoId}/{size}`
 *
 * `{size}` is `thumb` or `full`. An address is no key: whoever has it gets nothing without the
 * session or the chat cookie that reaches the conversation, and no object key, bucket or storage
 * address of any kind appears here (07 TM-16).
 */
export type PhotoReader = { side: 'customer' | 'guest' } | { side: 'shop'; shopSlug: string }

export type ChatPhotoJson = {
  id: string
  width: number
  height: number
  thumb_url: string
  full_url: string
}

function photoPath(reader: PhotoReader, conversationId: string, photoId: string): string {
  const base =
    reader.side === 'shop'
      ? `/api/v1/seller/shops/${reader.shopSlug}/conversations/${conversationId}`
      : `/api/v1/conversations/${conversationId}`
  return `${base}/photos/${photoId}`
}

export function chatPhotoJson(
  photo: ChatPhotoRow,
  conversationId: string,
  reader: PhotoReader
): ChatPhotoJson {
  const path = photoPath(reader, conversationId, photo.id)
  return {
    id: photo.id,
    width: photo.width,
    height: photo.height,
    thumb_url: `${path}/thumb`,
    full_url: `${path}/full`,
  }
}
