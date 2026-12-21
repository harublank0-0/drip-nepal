/*
 * `media_assets.kind` (docs/04a §7.13): the values of
 * `media_assets_kind_check`, in its order. T-ARCH-011 fails if the two differ
 * (docs/04 §2.4). `product_media.media_kind` holds only `product_image`
 * (docs/04a §7.14), and `conversation_photos.media_kind` only `chat_image`
 * (docs/04a §14.10; chat part C5), a photo of a chat, kept private.
 */
export const MEDIA_KINDS = [
  'product_image',
  'shop_logo',
  'shop_banner',
  'kyc_document',
  'chat_image',
] as const
export type MediaKind = (typeof MEDIA_KINDS)[number]
