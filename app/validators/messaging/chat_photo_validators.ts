import vine from '@vinejs/vine'
import { MEDIA_UPLOAD_LIMITS } from '#shared/constants/limits'

/*
 * `createChatPhoto` and `createShopChatPhoto` (docs/06 §13.8 "Photos"; openapi
 * `CreateChatPhotoRequest`; 01 AC-FR-SHOP-015-3; chat part C5, proposed). The two members are the
 * whole input: anything else, a file name or a `shop_id` among it, is refused with `unknown_field`
 * before this runs (`assertKnownMembers`, T-SEC-003), and the conversation, the shop and the
 * side come from the path and the session, never from the body.
 *
 * - `mime`: JPEG, PNG or WebP (A-31), the type bound into the presigned PUT; the worker checks
 *   the bytes.
 * - `bytes`: the declared size of the file after the browser has made it smaller, 1 to 10 MB
 *   (06 §9.2); the finish and the worker check the file itself.
 *
 * `completeChatPhoto` and the two state reads take no body and no query.
 */
export const CREATE_CHAT_PHOTO_MEMBERS = ['mime', 'bytes'] as const

export const createChatPhotoValidator = vine.create({
  mime: vine.enum(MEDIA_UPLOAD_LIMITS.imageTypes),
  bytes: vine.number({ strict: true }).withoutDecimals().min(1).max(MEDIA_UPLOAD_LIMITS.maxBytes),
})
