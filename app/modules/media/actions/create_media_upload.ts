import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { chatUploadKey, uploadKey } from '#modules/media/domain/media_keys'
import type { MediaKind, ShopUploadKind } from '#modules/media/domain/media_kind'
import {
  UNUSED_PHOTO_HOURS,
  UPLOAD_URL_SECONDS,
  type ImageMimeType,
} from '#modules/media/domain/media_limits'
import { mediaAssetRow, type MediaAssetRow } from '#modules/media/queries'
import type { Actor } from '#modules/platform/actor'
import { ObjectStorage, type PresignedUpload } from '#modules/platform/ports/object_storage'
import { rateLimiter, rateLimitKey } from '#modules/platform/rate_limits'
import { withTx } from '#modules/platform/tx'

/*
 * `createMediaUpload` (docs/06 §13.5; 03 §7.5; ADR-0013 decision 2; 01
 * FR-MED-001; R1-S part 2d-i). The controller has checked the kind's
 * permission and status gate (`mediaByKind`, 07 §4.8) and validated the
 * kind, the mime and the declared size. Then:
 *
 * 1. the `media_upload` limiter, 120 per hour per shop, whoever uploads
 *    (06 §9.1): past it, 429 `RATE_LIMITED` and nothing is written;
 * 2. `signUpload`: a new UUIDv7 and a presigned PUT for the upload key
 *    `originals/<shop_id>/<id>` in the private bucket, valid 10 minutes,
 *    with the mime bound into the signature (07 TM-16). Signing is local,
 *    and it comes before the insert, so a store that cannot sign (503)
 *    leaves no row behind;
 * 3. `insertUpload`: the `media_assets` row, `pending_upload`, in one short
 *    transaction.
 *
 * No audit row: an upload changes nothing a buyer sees until the product or
 * the shop uses it (`replaceProductMedia`, part 2d-iii; `updateShopProfile`,
 * store part S4a).
 *
 * `messaging` calls the two halves itself for a chat photo (`chat_image`, chat
 * part C5, proposed): it has its own rule of access and its own limits, and
 * writes the `conversation_photos` row in the transaction of the insert.
 */
export type CreateMediaUploadCommand = {
  shopId: string
  kind: ShopUploadKind
  mime: ImageMimeType
  bytes: number
}

export type MediaUpload = { asset: MediaAssetRow; upload: PresignedUpload }

/*
 * A new asset's ID, its upload key and the presigned PUT for that key. It writes
 * nothing, and runs outside any transaction. A chat photo's upload key is in a
 * folder of its own (`chatUploadKey`).
 */
export async function signUpload(
  input: { shopId: string; kind: MediaKind; mime: ImageMimeType },
  ctx: { requestId: string | null }
): Promise<{ id: string; key: string; upload: PresignedUpload }> {
  const result = await db.rawQuery('SELECT uuidv7() AS id')
  const id = (result.rows as { id: string }[])[0].id
  const keyOf = input.kind === 'chat_image' ? chatUploadKey : uploadKey
  const key = keyOf(input.shopId, id)
  const storage = await app.container.make(ObjectStorage)
  const upload = await storage.presignUpload(
    'private',
    key,
    { contentType: input.mime, expiresInSeconds: UPLOAD_URL_SECONDS },
    { requestId: ctx.requestId, timeoutMs: 5000 }
  )
  return { id, key, upload }
}

/*
 * The `pending_upload` row of what `signUpload` signed, in the caller's
 * transaction. `uploadedBy` is null only for a guest's chat photo
 * (`media_assets_uploader_check`). A chat photo has a time from the first
 * moment, `delete_after`, so one that nobody sends goes by itself (04a §7.13).
 */
export async function insertUpload(
  trx: TransactionClientContract,
  input: {
    id: string
    key: string
    shopId: string
    kind: MediaKind
    mime: ImageMimeType
    bytes: number
    uploadedBy: string | null
  }
): Promise<MediaAssetRow> {
  const [row] = await trx
    .table('media_assets')
    .insert({
      id: input.id,
      shop_id: input.shopId,
      kind: input.kind,
      mime: input.mime,
      bytes: input.bytes,
      original_key: input.key,
      uploaded_by: input.uploadedBy,
      ...(input.kind === 'chat_image'
        ? {
            delete_after: trx.knexRawQuery('now() + make_interval(hours => ?::int)', [
              UNUSED_PHOTO_HOURS,
            ]),
          }
        : {}),
    })
    .returning('*')
  return mediaAssetRow(row)
}

export async function createMediaUpload(
  command: CreateMediaUploadCommand,
  context: { actor: Actor }
): Promise<MediaUpload> {
  await rateLimiter('media_upload').consume(rateLimitKey('media_upload', command.shopId))
  const { id, key, upload } = await signUpload(command, { requestId: context.actor.requestId })
  const { shopId, kind, mime, bytes } = command
  const uploadedBy = context.actor.userId
  const asset = await withTx((trx) =>
    insertUpload(trx, { id, key, shopId, kind, mime, bytes, uploadedBy })
  )
  return { asset, upload }
}
