/*
 * Object keys (docs/03 §3.5, 04a §7.13). In the private bucket, the upload
 * key a presigned PUT targets is `originals/<shop_id>/<media_asset_id>`;
 * after validation the worker writes the bytes it checked to the final key
 * `…/v1`, which no presigned URL targets (07 TM-15). In the public bucket,
 * each derived WebP image is content-addressed by the original's SHA-256,
 * so a key never names two contents: `p/<media_asset_id>/<16 hex>-<width>.webp`.
 * IDs are UUIDv7, never file names (07 TM-16).
 *
 * A chat photo (`chat_image`, chat part C5) is in the private bucket only. Its
 * upload key `chat-uploads/<shop_id>/<media_asset_id>` is in a folder of its own,
 * so a storage rule can clear a file that arrives late (docs/11 §3.6). Its two
 * copies are `chat/<shop_id>/<media_asset_id>/thumb` and `…/full`, which no
 * presigned URL targets. They follow from the IDs, so no column holds them
 * (`derived_keys` stays null, `media_assets_chat_private_check`).
 */
export const uploadKey = (shopId: string, mediaAssetId: string) =>
  `originals/${shopId}/${mediaAssetId}`

export const finalKey = (shopId: string, mediaAssetId: string) =>
  `${uploadKey(shopId, mediaAssetId)}/v1`

export const derivedKey = (mediaAssetId: string, sha256Hex: string, width: number) =>
  `p/${mediaAssetId}/${sha256Hex.slice(0, 16)}-${width}.webp`

export const CHAT_PHOTO_SIZES = ['thumb', 'full'] as const
export type ChatPhotoSize = (typeof CHAT_PHOTO_SIZES)[number]

export const chatUploadKey = (shopId: string, mediaAssetId: string) =>
  `chat-uploads/${shopId}/${mediaAssetId}`

export const chatCopyKey = (shopId: string, mediaAssetId: string, size: ChatPhotoSize) =>
  `chat/${shopId}/${mediaAssetId}/${size}`

// Every object a chat photo can have: the uploaded file and its two copies.
export const chatPhotoKeys = (shopId: string, mediaAssetId: string) => [
  chatUploadKey(shopId, mediaAssetId),
  ...CHAT_PHOTO_SIZES.map((size) => chatCopyKey(shopId, mediaAssetId, size)),
]
