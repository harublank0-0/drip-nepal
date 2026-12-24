import { createHash } from 'node:crypto'
import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import { sniffImageType } from '#modules/media/domain/magic_bytes'
import {
  CHAT_PHOTO_SIZES,
  chatCopyKey,
  chatPhotoKeys,
  chatUploadKey,
  derivedKey,
  finalKey,
  uploadKey,
} from '#modules/media/domain/media_keys'
import type { MediaKind } from '#modules/media/domain/media_kind'
import {
  CHAT_PHOTO_SIDES,
  DERIVED_CACHE_CONTROL,
  MAX_IMAGE_PIXELS,
  MAX_INTERLACED_PIXELS,
  MEDIA_MAX_BYTES,
  derivedWidthsFor,
} from '#modules/media/domain/media_limits'
import type { MediaStatus } from '#modules/media/domain/media_status'
import {
  sharpImageCodec,
  type ImageCodec,
  type ImageInspection,
} from '#modules/media/internal/image_codec'
import { sendJob, type JobEnvelope, type JobPayloads } from '#modules/platform/jobs'
import type { CallContext } from '#modules/platform/ports/call_context'
import { SHOP_IMAGE_MIN } from '#shared/constants/limits'
import { ObjectStorage } from '#modules/platform/ports/object_storage'
import { jobTx } from '#modules/platform/tx'

/*
 * `media.process_upload` (docs/03 §7.5 and §9, ADR-0013 decision 3, 07
 * TM-15; R1-S part 2d-ii): validates one uploaded original and writes its
 * derivatives. The steps, in order:
 *
 * 1. The asset must be `processing`; anything else was finished by an
 *    earlier run, so the job ends. A `ready` asset's upload key is deleted
 *    once more, in case a crash came between that run's commit and its
 *    delete.
 * 2. The upload key is read with `If-Match` on `upload_etag` and at most
 *    10 MB, so the bytes are exactly those `completeMediaUpload` checked by
 *    `HEAD`: an object missing, changed since or too large is rejected.
 * 3. The magic bytes must be JPEG, PNG or WebP and match the declared mime,
 *    before sharp sees anything; then sharp reads the header: at most 40
 *    megapixels, at most 12 if interlaced, of the declared format, and for a
 *    shop's logo or cover at least the size of 01 AC-FR-MED-003-1.
 * 4. sharp decodes and writes the WebP derivatives; an image it cannot
 *    decode is rejected.
 * 5. Outside any transaction: the derivatives go to the public bucket under
 *    content-addressed keys, and the bytes read in step 2 to the final key
 *    in the private bucket. A store failure throws, and pg-boss retries
 *    (3 times from 30 s, then `dlq.media.process_upload`, 11 §8.2); every
 *    write is to the same key with the same bytes, so a retry repeats it
 *    harmlessly.
 * 6. One transaction: compare-and-set `processing` → `ready` with the final
 *    key, `derived_keys`, `width` and `height`, `sha256` and `processed_at`; and
 *    `media.ready`, which is `catalog.refresh_listing` for each product that
 *    shows the asset (03 §4.1; none yet in R1-S, since `replaceProductMedia`
 *    takes only `ready` assets).
 * 7. After the commit, the upload key is deleted, so a run retried after a
 *    crash before the commit can still read it.
 *
 * A rejection is a compare-and-set to `rejected` with a reason the seller
 * reads, then the upload key is deleted, and the final key too, which an
 * earlier attempt may have written before failing (best effort;
 * `media.cleanup_abandoned` deletes both again later). sharp is loaded
 * before anything is read, outside the checks, so a sharp that cannot load
 * throws and the job is retried rather than rejecting a valid image. Logs
 * carry the asset ID and a reason code, never a key or the file's contents
 * (09 §7.2).
 *
 * A chat photo (`chat_image`, 07 TM-15 and TM-16; chat part C5, proposed)
 * takes steps 1 to 3 as every image does, then a path of its own
 * (`keepPrivateCopies`): two small WebP copies to the private bucket, and
 * nothing of it to the public one, no copy of the original, and no
 * `catalog.refresh_listing`. What it must not keep is deleted by
 * `deletePhotoLeftovers`, which unlike the deletes above is not best effort.
 */
type Payload = JobPayloads['media.process_upload'] & JobEnvelope

export const REJECTIONS = {
  missing: 'The file is no longer there. Upload it again.',
  changed: 'The file changed after it was checked. Upload it again.',
  too_large: 'The file is larger than 10 MB.',
  not_image: 'The file is not a JPEG, PNG or WebP image.',
  wrong_type: 'The file is not of the type declared when the upload started.',
  too_many_pixels: 'The image is larger than 40 megapixels.',
  interlaced: 'An interlaced image may be at most 12 megapixels. Save it without interlacing.',
  unreadable: 'The image could not be read. It may be damaged.',
  small_logo: `A logo must be at least ${SHOP_IMAGE_MIN.logo.width} pixels wide and ${SHOP_IMAGE_MIN.logo.height} pixels high.`,
  small_banner: `A cover must be at least ${SHOP_IMAGE_MIN.banner.width} pixels wide and ${SHOP_IMAGE_MIN.banner.height} pixels high.`,
} as const
export type RejectionCode = keyof typeof REJECTIONS

type Asset = {
  id: string
  shopId: string
  kind: MediaKind
  status: MediaStatus
  mime: string
  originalKey: string
  uploadEtag: string | null
}

const FORMAT_OF_MIME: Record<string, string> = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
}

async function loadAsset(id: string): Promise<Asset | null> {
  const row = await db
    .from('media_assets')
    .where('id', id)
    .select('id', 'shop_id', 'kind', 'status', 'mime', 'original_key', 'upload_etag')
    .first()
  if (!row) return null
  return {
    id: row.id,
    shopId: row.shop_id,
    kind: row.kind,
    status: row.status,
    mime: row.mime,
    originalKey: row.original_key,
    uploadEtag: row.upload_etag,
  }
}

async function deleteQuietly(storage: ObjectStorage, key: string, asset: Asset, ctx: CallContext) {
  await storage.delete('private', key, ctx).catch((error: unknown) => {
    logger.warn(
      { media_asset_id: asset.id, error: (error as Error).name },
      'media.upload_key_not_deleted'
    )
  })
}

/*
 * What a finished chat photo must not have in the store: a `ready` one the
 * uploaded file, which may hold the place the photo was taken in, and a
 * refused or deleted one any object at all. Every key is tried, and a delete
 * that failed throws at the end: pg-boss runs the job again, which finds the
 * photo finished and comes back here. So a store that fails for a moment, or a
 * worker that stops before its deletes, leaves no original behind a photo that
 * is kept for years.
 */
async function deletePhotoLeftovers(
  photo: { id: string; shopId: string; status: MediaStatus },
  storage: ObjectStorage,
  ctx: CallContext
) {
  const keys =
    photo.status === 'ready'
      ? [chatUploadKey(photo.shopId, photo.id)]
      : chatPhotoKeys(photo.shopId, photo.id)
  let failure: unknown = null
  for (const key of keys) {
    try {
      await storage.delete('private', key, ctx)
    } catch (error) {
      failure = error
    }
  }
  if (failure) throw failure
}

// A logo or a cover that would be blurred where the storefront shows it (01 AC-FR-MED-003-1).
function tooSmall(kind: MediaKind, { width, height }: ImageInspection): RejectionCode | null {
  const under = (least: { width: number; height: number }) =>
    width < least.width || height < least.height
  if (kind === 'shop_logo' && under(SHOP_IMAGE_MIN.logo)) return 'small_logo'
  if (kind === 'shop_banner' && under(SHOP_IMAGE_MIN.banner)) return 'small_banner'
  return null
}

// Steps 3 and 4: the checks before and with sharp, then the images that `decode` makes.
async function validate<T>(
  bytes: Buffer,
  { kind, mime }: Pick<Asset, 'kind' | 'mime'>,
  codec: ImageCodec,
  decode: (inspection: ImageInspection) => Promise<T[]>
): Promise<{ rejection: RejectionCode } | { inspection: ImageInspection; images: T[] }> {
  const sniffed = sniffImageType(bytes)
  if (!sniffed) return { rejection: 'not_image' }
  if (sniffed !== mime) return { rejection: 'wrong_type' }
  let inspection: ImageInspection
  try {
    inspection = await codec.inspect(bytes)
  } catch (error) {
    const pixels = /pixel limit/i.test((error as Error).message ?? '')
    return { rejection: pixels ? 'too_many_pixels' : 'unreadable' }
  }
  if (inspection.format !== FORMAT_OF_MIME[mime]) return { rejection: 'wrong_type' }
  const pixels = inspection.width * inspection.height
  if (pixels > MAX_IMAGE_PIXELS) return { rejection: 'too_many_pixels' }
  if (inspection.interlaced && pixels > MAX_INTERLACED_PIXELS) return { rejection: 'interlaced' }
  const small = tooSmall(kind, inspection)
  if (small) return { rejection: small }
  try {
    return { inspection, images: await decode(inspection) }
  } catch {
    return { rejection: 'unreadable' }
  }
}

async function reject(asset: Asset, code: RejectionCode, storage: ObjectStorage, ctx: CallContext) {
  const rejected = await jobTx((trx) =>
    trx
      .from('media_assets')
      .where({ id: asset.id, status: 'processing' })
      .update({
        status: 'rejected',
        rejection_reason: REJECTIONS[code],
        processed_at: trx.knexRawQuery('now()'),
      })
      .returning('id')
  )
  if (rejected.length === 0) return
  logger.info({ media_asset_id: asset.id, reason: code }, 'media.rejected')
  if (asset.kind === 'chat_image') {
    return deletePhotoLeftovers({ ...asset, status: 'rejected' }, storage, ctx)
  }
  await deleteQuietly(storage, asset.originalKey, asset, ctx)
  await deleteQuietly(storage, finalKey(asset.shopId, asset.id), asset, ctx)
}

// An upload that step 2 has read, and what the rest of its path needs.
type Upload = {
  asset: Asset
  body: Buffer
  codec: ImageCodec
  storage: ObjectStorage
  ctx: CallContext
}

// Steps 3 to 7 of every kind but a chat photo: public derivatives, and the original kept.
async function publishDerivatives({ asset, body, codec, storage, ctx }: Upload): Promise<void> {
  // A logo is shown square, so its derivatives are: a wide one, scaled by its width, would be a few
  // pixels high where the storefront shows it small.
  const square = asset.kind === 'shop_logo'
  const checked = await validate(body, asset, codec, ({ width, height }) =>
    codec.derive(body, derivedWidthsFor(square ? Math.min(width, height) : width), { square })
  )
  if ('rejection' in checked) return reject(asset, checked.rejection, storage, ctx)

  const sha256 = createHash('sha256').update(body).digest()
  const derivedKeys: Record<string, string> = {}
  for (const derivative of checked.images) {
    const key = derivedKey(asset.id, sha256.toString('hex'), derivative.width)
    await storage.put(
      'public',
      key,
      derivative.body,
      { contentType: 'image/webp', cacheControl: DERIVED_CACHE_CONTROL },
      ctx
    )
    derivedKeys[String(derivative.width)] = key
  }
  const final = finalKey(asset.shopId, asset.id)
  await storage.put('private', final, body, { contentType: asset.mime }, ctx)

  const ready = await jobTx(async (trx) => {
    const updated = await trx
      .from('media_assets')
      .where({ id: asset.id, status: 'processing' })
      .update({
        status: 'ready',
        original_key: final,
        derived_keys: JSON.stringify(derivedKeys),
        width: checked.inspection.width,
        height: checked.inspection.height,
        sha256,
        processed_at: trx.knexRawQuery('now()'),
      })
      .returning('id')
    if (updated.length === 0) return false
    // `media.ready` (03 §4.1): each product that shows the asset recomputes its listing row.
    const products = await trx
      .from('product_media')
      .where('media_asset_id', asset.id)
      .distinct('product_id')
    for (const product of products) {
      await sendJob(trx, 'catalog.refresh_listing', {
        product_id: product.product_id as string,
        request_id: ctx.requestId,
        causation_id: null,
      })
    }
    return true
  })
  if (!ready) return
  logger.info({ media_asset_id: asset.id, widths: checked.images.length }, 'media.ready')
  await deleteQuietly(storage, asset.originalKey, asset, ctx)
}

/*
 * Steps 3 to 7 of a chat photo (03 §7.5 "Chat photos"). Both copies are always
 * written, to keys that follow from the IDs, so a retry repeats them
 * harmlessly. `original_key` becomes the larger copy's key, since no original
 * is kept; `width` and `height` are the uploaded picture's as displayed, as for
 * every image, and `sha256` is the uploaded file's.
 *
 * The compare-and-set misses when the photo was finished while this run
 * worked. What its row says then decides what stays: the clean-up marked it
 * `deleted`, or another run of the same job refused it, and the copies just
 * written must go; or that other run made it `ready`, and the copies, which
 * are the same, are the ones its readers see.
 */
async function keepPrivateCopies({ asset, body, codec, storage, ctx }: Upload): Promise<void> {
  const sides = CHAT_PHOTO_SIZES.map((size) => CHAT_PHOTO_SIDES[size])
  const checked = await validate(body, asset, codec, () => codec.fit(body, sides))
  if ('rejection' in checked) return reject(asset, checked.rejection, storage, ctx)

  for (const [index, size] of CHAT_PHOTO_SIZES.entries()) {
    const key = chatCopyKey(asset.shopId, asset.id, size)
    await storage.put('private', key, checked.images[index], { contentType: 'image/webp' }, ctx)
  }

  const sha256 = createHash('sha256').update(body).digest()
  const ready = await jobTx((trx) =>
    trx
      .from('media_assets')
      .where({ id: asset.id, status: 'processing' })
      .update({
        status: 'ready',
        original_key: chatCopyKey(asset.shopId, asset.id, 'full'),
        width: checked.inspection.width,
        height: checked.inspection.height,
        sha256,
        processed_at: trx.knexRawQuery('now()'),
      })
      .returning('id')
  )
  if (ready.length > 0) {
    logger.info({ media_asset_id: asset.id }, 'media.ready')
    return deletePhotoLeftovers({ ...asset, status: 'ready' }, storage, ctx)
  }
  const finished = await loadAsset(asset.id)
  await deletePhotoLeftovers(finished ?? { ...asset, status: 'deleted' }, storage, ctx)
}

export async function processUpload(
  payload: Payload,
  options: { codec?: ImageCodec } = {}
): Promise<void> {
  const codec = options.codec ?? sharpImageCodec
  const asset = await loadAsset(payload.media_asset_id)
  if (!asset || asset.status === 'pending_upload') return
  const storage = await app.container.make(ObjectStorage)
  const ctx: CallContext = { requestId: payload.request_id, timeoutMs: 30_000 }
  // Step 1: an earlier run finished the asset; what that run should have deleted may have outlived
  // a crash: the upload key of a `ready` one, and whatever a chat photo must not keep.
  if (asset.status !== 'processing') {
    if (asset.kind === 'chat_image') return deletePhotoLeftovers(asset, storage, ctx)
    if (asset.status === 'ready') {
      await deleteQuietly(storage, uploadKey(asset.shopId, asset.id), asset, ctx)
    }
    return
  }

  // A sharp that cannot load is an outage of the worker, not a bad file: it throws for a retry.
  await codec.load()

  // A `processing` row always has its ETag (`media_assets_upload_check`).
  const read = await storage.read(
    'private',
    asset.originalKey,
    { ifMatch: asset.uploadEtag ?? '', maxBytes: MEDIA_MAX_BYTES },
    ctx
  )
  if (read.outcome !== 'read') return reject(asset, read.outcome, storage, ctx)

  const upload = { asset, body: read.body, codec, storage, ctx }
  return asset.kind === 'chat_image' ? keepPrivateCopies(upload) : publishDerivatives(upload)
}
