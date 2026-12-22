import { test } from '@japa/runner'
import { createHash, randomUUID } from 'node:crypto'
import type { Assert } from '@japa/assert'
import type { Group } from '@japa/runner/core'
import db from '@adonisjs/lucid/services/db'
import sharp from 'sharp'
import { ProviderCallInsideTransaction } from '#exceptions/programming_errors'
import { ProviderUnavailableError } from '#exceptions/provider_errors'
import { completeMediaUpload } from '#modules/media/actions/complete_media_upload'
import { insertUpload, signUpload } from '#modules/media/actions/create_media_upload'
import {
  deleteReleasedPhotos,
  keepChatPhotos,
  readChatPhoto,
  releaseChatPhotos,
} from '#modules/media/actions/private_photos'
import {
  chatCopyKey,
  chatPhotoKeys,
  chatUploadKey,
  uploadKey,
} from '#modules/media/domain/media_keys'
import { CHAT_PHOTO_COPY_MAX_BYTES } from '#modules/media/domain/media_limits'
import { sharpImageCodec, type ImageCodec } from '#modules/media/internal/image_codec'
import { cleanupAbandoned } from '#modules/media/jobs/cleanup_abandoned'
import { REJECTIONS, processUpload } from '#modules/media/jobs/process_upload'
import {
  CHAT_PHOTO_SIZES,
  chatPhotoSizes,
  type ChatPhotoSize,
  type MediaStatus,
} from '#modules/media/queries'
import { withTx } from '#modules/platform/tx'
import { queued, useJobBoss } from '#tests/support/jobs'
import { captureLogs } from '#tests/support/logs'
import { fakeObjectStorage, type MemoryObjectStorage } from '#tests/support/object_storage'
import { insertChatImage, insertShop, insertUser } from '#tests/support/schema_rows'

/*
 * T-MED-008: the path of a chat photo through `media` (docs/03 §7.5 "Chat
 * photos", 04a §7.13 "Chat photos", 07 TM-15 and TM-16; chat part C5), with
 * real sharp and the in-memory `ObjectStorage` (docs/10 §3.6).
 *
 * - The worker: a phone photo, turned by its EXIF orientation and with GPS,
 *   becomes two upright private WebP copies without any metadata, and nothing
 *   else of it is left, in either bucket; a small one is not enlarged; what
 *   every image is refused for is refused here, with the same reasons and no
 *   object left. A store failure is retried. What is not deleted at once is
 *   deleted by the retry, also behind a photo that is finished.
 * - The races: the clean-up, or another run of the same job, finishes the
 *   photo while a run still works on it.
 * - The clean-up by `delete_after`: its margin, each status, and a delete that
 *   fails.
 * - What `messaging` calls: keep, release, delete and read. The order in which
 *   the first two lock is in `tests/concurrency/media/chat_photos.spec.ts`.
 *
 * A functional test runs in one transaction, so `now()` stands still in it.
 */

type Fixture = { shopId: string; storage: MemoryObjectStorage }

const XMP = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="27,42.0N"/></rdf:RDF></x:xmpmeta>`

// A phone photo of 4032 × 3024 to be shown turned by 90° (orientation 6), with GPS in its EXIF and
// its XMP and an ICC profile. The red corner, top left in the file, is top right as displayed.
async function phonePhoto() {
  const red = await sharp({ create: { width: 1000, height: 800, channels: 3, background: '#f00' } })
    .png()
    .toBuffer()
  return sharp({ create: { width: 4032, height: 3024, channels: 3, background: '#4a7' } })
    .composite([{ input: red, left: 0, top: 0 }])
    .jpeg()
    .withExif({
      IFD0: { Make: 'SecretPhoneMaker' },
      IFD3: {
        GPSLatitudeRef: 'N',
        GPSLatitude: '27/1 42/1 0/1',
        GPSLongitudeRef: 'E',
        GPSLongitude: '85/1 19/1 0/1',
      },
    })
    .withXmp(XMP)
    .withMetadata({ orientation: 6 })
    .toBuffer()
}

const jpeg = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#4a7' } })
    .jpeg()
    .toBuffer()

// A JPEG whose header claims `width` × `height` (its baseline frame header, SOF0).
async function jpegClaiming(width: number, height: number) {
  const bytes = await jpeg(64, 48)
  const frame = bytes.indexOf(Buffer.from([0xff, 0xc0]))
  bytes.writeUInt16BE(height, frame + 5)
  bytes.writeUInt16BE(width, frame + 7)
  return bytes
}

// What the row of a deleted photo no longer says (docs/04a §7.13).
const NAMES_NOBODY = { uploaded_by: null, upload_etag: null, sha256: null }

// The columns that a status needs (docs/04a §7.13).
function stateValues(shopId: string, id: string, status: MediaStatus) {
  const upload = { upload_etag: '"e"', upload_bytes: 2048 }
  if (status === 'processing') return upload
  if (status === 'rejected') return { rejection_reason: 'The file is empty.' }
  if (status !== 'ready') return {}
  return {
    ...upload,
    original_key: chatCopyKey(shopId, id, 'full'),
    sha256: Buffer.alloc(32),
    processed_at: db.raw('now()'),
    width: 1200,
    height: 900,
  }
}

// A photo in `status`, whose upload began `hoursAgo`, with every object it could have.
async function photo(
  f: Fixture,
  status: MediaStatus,
  hoursAgo = 0,
  values: Record<string, unknown> = {},
  shopId = f.shopId
) {
  const id = randomUUID()
  const began = `now() - make_interval(mins => ?::int)`
  await insertChatImage(shopId, {
    id,
    status,
    original_key: chatUploadKey(shopId, id),
    created_at: db.raw(began, [hoursAgo * 60]),
    delete_after: db.raw(`${began} + interval '24 hours'`, [hoursAgo * 60]),
    ...stateValues(shopId, id, status),
    ...values,
  })
  for (const key of chatPhotoKeys(shopId, id)) f.storage.upload('private', key, 2048, 'image/webp')
  return id
}

// A photo as `completeMediaUpload` leaves it, with only its uploaded file in the store.
async function uploaded(f: Fixture, body: Buffer, mime = 'image/jpeg') {
  const id = randomUUID()
  const key = chatUploadKey(f.shopId, id)
  const etag = `"${id}"`
  await insertChatImage(f.shopId, {
    id,
    status: 'processing',
    original_key: key,
    mime,
    bytes: body.length,
    upload_etag: etag,
    upload_bytes: body.length,
  })
  f.storage.upload('private', key, body, mime, etag)
  return { id, key }
}

// A ready product image of the shop: no function for chat photos may change it.
async function productImageOf(shopId: string) {
  const id = randomUUID()
  await db.table('media_assets').insert({
    id,
    shop_id: shopId,
    kind: 'product_image',
    status: 'ready',
    mime: 'image/jpeg',
    bytes: 2048,
    uploaded_by: await insertUser(),
    ...stateValues(shopId, id, 'ready'),
    original_key: uploadKey(shopId, id),
    derived_keys: JSON.stringify({ 320: 'p/x/y-320.webp' }),
  })
  return id
}

const job = (id: string) => ({ media_asset_id: id, request_id: 'req-worker', causation_id: null })
const assetRow = (id: string) => db.from('media_assets').where('id', id).firstOrFail()
async function statusOf(id: string) {
  const row = await assetRow(id)
  return row.status as MediaStatus
}
async function reasonOf(id: string) {
  const row = await assetRow(id)
  return row.rejection_reason as string | null
}
async function timeOf(id: string) {
  const row = await assetRow(id)
  return row.delete_after as Date | null
}

// The keys of the photo's objects that the store still has, in both buckets.
const objectsOf = (f: Fixture, id: string) =>
  [...f.storage.objects.keys()].filter((key) => key.includes(id)).sort()
const copiesOf = (f: Fixture, id: string, shopId = f.shopId) =>
  CHAT_PHOTO_SIZES.map((size) => `private/${chatCopyKey(shopId, id, size)}`).sort()
const allOf = (f: Fixture, id: string, shopId = f.shopId) =>
  chatPhotoKeys(shopId, id)
    .map((key) => `private/${key}`)
    .sort()

// The real codec, which does `work` once it has made the copies and before they are written.
const codecThatThen = (work: () => Promise<unknown>): ImageCodec => ({
  ...sharpImageCodec,
  fit: async (bytes, sides) => {
    const copies = await sharpImageCodec.fit(bytes, sides)
    await work()
    return copies
  },
})

const outOfTime = (id: string) =>
  db
    .from('media_assets')
    .where('id', id)
    .update({ delete_after: db.raw(`now() - interval '2 hours'`) })

async function assertReady(assert: Assert, f: Fixture, id: string) {
  const row = await assetRow(id)
  assert.equal(row.status, 'ready')
  assert.equal(row.original_key, chatCopyKey(f.shopId, id, 'full'))
  assert.isNull(row.derived_keys)
  assert.deepEqual(objectsOf(f, id), copiesOf(f, id), 'the two private copies and nothing else')
  return row
}

// A shop and an empty store for each test of the group.
function useFixture(group: Group) {
  const f = {} as Fixture
  group.each.setup(async () => {
    const storage = fakeObjectStorage()
    f.storage = storage.fake
    f.shopId = await insertShop()
    return () => storage.restore()
  })
  return f
}

test.group('T-MED-008 the worker keeps two private copies of a chat photo', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  const f = useFixture(group)

  test('T-MED-008 a phone photo becomes two upright private copies without its location, and nothing else', async ({
    assert,
  }) => {
    const original = await phonePhoto()
    const input = await sharp(original).metadata()
    assert.equal(input.orientation, 6)
    const gps = [Buffer.from([0x88, 0x25]), Buffer.from([0x25, 0x88])]
    assert.isTrue(
      gps.some((tag) => input.exif?.includes(tag)),
      'the fixture carries a GPS IFD'
    )
    assert.isTrue(original.includes('SecretPhoneMaker'))
    assert.isTrue(original.includes('GPSLatitude'), 'and the place in its XMP too')
    assert.isDefined(input.icc)

    // The whole way, as `messaging` goes it for a guest, who has no user.
    const target = { shopId: f.shopId, kind: 'chat_image', mime: 'image/jpeg' } as const
    const { id, key, upload } = await signUpload(target, { requestId: 'req-sign' })
    assert.equal(key, `chat-uploads/${f.shopId}/${id}`)
    assert.include(upload.url, key)
    assert.deepEqual(f.storage.presigned, [
      { bucket: 'private', key, contentType: 'image/jpeg', expiresInSeconds: 600 },
    ])
    const inserted = await withTx((trx) =>
      insertUpload(trx, { id, key, ...target, bytes: original.length, uploadedBy: null })
    )
    assert.deepInclude(inserted, { id, kind: 'chat_image', status: 'pending_upload' })
    const pending = await assetRow(id)
    assert.equal(pending.original_key, key)
    assert.isNull(pending.uploaded_by)
    assert.equal(
      pending.delete_after.getTime() - pending.created_at.getTime(),
      24 * 3600 * 1000,
      'a day to be sent'
    )
    f.storage.upload('private', key, original, 'image/jpeg')
    const kinds: string[] = []
    const completed = await completeMediaUpload(
      { shopId: f.shopId, mediaAssetId: id },
      { requestId: null, authorize: (kind) => kinds.push(kind) }
    )
    assert.equal(completed.status, 'processing')
    assert.deepEqual(kinds, ['chat_image'])
    const jobs = await queued<{ media_asset_id: string; request_id: string | null }>(
      'media.process_upload'
    )
    const sent = jobs.filter((queuedJob) => queuedJob.data.media_asset_id === id)
    assert.lengthOf(sent, 1)
    assert.isNull(sent[0].data.request_id)

    const refreshes = await queued('catalog.refresh_listing')
    await processUpload(job(id))

    const row = await assertReady(assert, f, id)
    assert.deepEqual([row.width, row.height], [3024, 4032], 'the uploaded picture as displayed')
    assert.isTrue(Buffer.from(row.sha256).equals(createHash('sha256').update(original).digest()))
    assert.isNotNull(row.processed_at)
    assert.deepEqual(row.delete_after, pending.delete_after, 'its time goes on')
    assert.deepEqual([...f.storage.written].sort(), copiesOf(f, id))
    assert.deepEqual(await queued('catalog.refresh_listing'), refreshes, 'no listing to refresh')

    const sizes = { thumb: [360, 480], full: [1200, 1600] }
    for (const size of CHAT_PHOTO_SIZES) {
      const stored = f.storage.object('private', chatCopyKey(f.shopId, id, size))!
      assert.equal(stored.contentType, 'image/webp')
      const copy = await sharp(stored.body!).metadata()
      assert.equal(copy.format, 'webp')
      assert.deepEqual([copy.width, copy.height], sizes[size], size)
      for (const kind of ['exif', 'xmp', 'icc', 'iptc', 'orientation'] as const) {
        assert.isUndefined(copy[kind], `${size} has no ${kind}`)
      }
      for (const trace of ['SecretPhoneMaker', 'GPSLatitude', 'Exif', 'EXIF', 'XMP ']) {
        assert.isFalse(stored.body!.includes(trace), `${size}: ${trace}`)
      }
      const { data, info } = await sharp(stored.body!).raw().toBuffer({ resolveWithObject: true })
      const red = (x: number, y: number) => {
        const at = (y * info.width + x) * info.channels
        return data[at] > 200 && data[at + 1] < 60 && data[at + 2] < 60
      }
      assert.isTrue(red(info.width - 5, 5), `${size} stands upright`)
      assert.isFalse(red(5, 5), size)
      assert.isFalse(red(5, info.height - 5), size)
    }
  })

  test('T-MED-008 a small photo is not enlarged, and has both copies', async ({ assert }) => {
    const png = await sharp({
      create: {
        width: 200,
        height: 100,
        channels: 4,
        background: { r: 9, g: 9, b: 9, alpha: 0.5 },
      },
    })
      .png()
      .toBuffer()
    const { id } = await uploaded(f, png, 'image/png')
    await processUpload(job(id))
    const row = await assertReady(assert, f, id)
    assert.deepEqual([row.width, row.height], [200, 100])
    for (const size of CHAT_PHOTO_SIZES) {
      const stored = f.storage.object('private', chatCopyKey(f.shopId, id, size))!
      const copy = await sharp(stored.body!).metadata()
      assert.deepEqual([copy.width, copy.height], [200, 100], size)
    }
  })

  test('T-MED-008 {name} is rejected as for a product image, and no object stays')
    .with([
      {
        name: 'an SVG labelled image/jpeg',
        body: async () => Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
        reason: REJECTIONS.not_image,
      },
      {
        name: 'a PNG declared as image/jpeg',
        body: () =>
          sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } })
            .png()
            .toBuffer(),
        reason: REJECTIONS.wrong_type,
      },
      {
        name: 'a photo of 41 megapixels',
        body: () => jpegClaiming(8200, 5000),
        reason: REJECTIONS.too_many_pixels,
      },
      {
        name: 'a damaged photo',
        body: async () => {
          const whole = await jpeg(64, 48)
          return whole.subarray(0, 200)
        },
        reason: REJECTIONS.unreadable,
      },
      {
        name: 'a photo cut short, which fails only when it is decoded',
        body: async () => {
          const noise = Buffer.alloc(400 * 300 * 3)
          for (let index = 0; index < noise.length; index++) noise[index] = (index * 7919) % 251
          const whole = await sharp(noise, { raw: { width: 400, height: 300, channels: 3 } })
            .jpeg({ quality: 90 })
            .toBuffer()
          return whole.subarray(0, Math.floor(whole.length * 0.6))
        },
        reason: REJECTIONS.unreadable,
      },
    ])
    .run(async ({ assert }, row) => {
      const { id } = await uploaded(f, await row.body())
      // As if an earlier attempt had written its copies and then failed.
      for (const size of CHAT_PHOTO_SIZES) {
        f.storage.upload('private', chatCopyKey(f.shopId, id, size), 100, 'image/webp')
      }
      await processUpload(job(id))
      const rejected = await assetRow(id)
      assert.equal(rejected.status, 'rejected')
      assert.equal(rejected.rejection_reason, row.reason)
      assert.deepEqual(objectsOf(f, id), [])
      assert.deepEqual(f.storage.written, [])
    })

  test('T-MED-008 a photo overwritten after it was checked, or gone, is rejected unread', async ({
    assert,
  }) => {
    const overwritten = await uploaded(f, await jpeg(64, 48))
    f.storage.upload('private', overwritten.key, await jpeg(64, 64), 'image/jpeg')
    await processUpload(job(overwritten.id))
    assert.equal(await reasonOf(overwritten.id), REJECTIONS.changed)
    assert.deepEqual(objectsOf(f, overwritten.id), [])

    const gone = await uploaded(f, await jpeg(64, 48))
    f.storage.objects.delete(`private/${gone.key}`)
    await processUpload(job(gone.id))
    assert.equal(await reasonOf(gone.id), REJECTIONS.missing)
  })

  test('T-MED-008 a store that fails to write leaves the photo processing; the retry finishes it', async ({
    assert,
  }) => {
    const { id, key } = await uploaded(f, await jpeg(700, 400))
    f.storage.failNextOn('put', new ProviderUnavailableError('s3', 'put'))
    await assert.rejects(() => processUpload(job(id)), ProviderUnavailableError)
    assert.equal(await statusOf(id), 'processing')
    assert.isTrue(f.storage.has('private', key), 'the upload is kept for the retry')

    await processUpload(job(id))
    await assertReady(assert, f, id)
  })

  test('T-MED-008 an upload that could not be deleted fails the run, and the retry deletes it', async ({
    assert,
  }) => {
    const { id, key } = await uploaded(f, await jpeg(700, 400))
    f.storage.failNextOn('delete', new ProviderUnavailableError('s3', 'delete'))
    await assert.rejects(() => processUpload(job(id)), ProviderUnavailableError)
    assert.equal(await statusOf(id), 'ready', 'the photo can be sent all the same')
    assert.isTrue(f.storage.has('private', key))
    await processUpload(job(id))
    await assertReady(assert, f, id)
    assert.lengthOf(f.storage.reads, 1, 'the retry only deletes')

    // A refused one: the other objects go at once, and the retry deletes what stayed.
    const refused = await uploaded(f, Buffer.from('not a picture'))
    const thumb = chatCopyKey(f.shopId, refused.id, 'thumb')
    f.storage.upload('private', thumb, 100, 'image/webp')
    f.storage.failNextOn('delete', new ProviderUnavailableError('s3', 'delete'))
    await assert.rejects(() => processUpload(job(refused.id)), ProviderUnavailableError)
    assert.equal(await statusOf(refused.id), 'rejected')
    assert.deepEqual(objectsOf(f, refused.id), [`private/${refused.key}`])
    await processUpload(job(refused.id))
    assert.deepEqual(objectsOf(f, refused.id), [])
  })

  test('T-MED-008 a run for a finished photo deletes again what it must not keep', async ({
    assert,
  }) => {
    const ready = await photo(f, 'ready')
    await processUpload(job(ready))
    assert.deepEqual(objectsOf(f, ready), copiesOf(f, ready), 'the upload goes, the copies stay')
    for (const status of ['rejected', 'deleted'] as const) {
      const id = await photo(f, status)
      await processUpload(job(id))
      assert.deepEqual(objectsOf(f, id), [], status)
      assert.equal(await statusOf(id), status)
    }
    // One that is not finished uploading has no run yet: nothing is touched.
    const pending = await photo(f, 'pending_upload')
    await processUpload(job(pending))
    assert.deepEqual(objectsOf(f, pending), allOf(f, pending))
    assert.deepEqual(f.storage.reads, [])
    assert.deepEqual(f.storage.written, [])
  })

  test('T-MED-008 a photo finished after the clean-up marked it leaves no object', async ({
    assert,
  }) => {
    const { id } = await uploaded(f, await jpeg(700, 400))
    const codec = codecThatThen(async () => {
      await outOfTime(id)
      await cleanupAbandoned(null)
      assert.equal(await statusOf(id), 'deleted', 'the clean-up came first')
    })
    await processUpload(job(id), { codec })
    assert.deepEqual([...f.storage.written].sort(), copiesOf(f, id), 'the copies were written')
    assert.deepEqual(objectsOf(f, id), [])
    assert.equal(await statusOf(id), 'deleted')
  })

  test('T-MED-008 a worker that stops after the clean-up marked the photo: the retry deletes its copy', async ({
    assert,
  }) => {
    const { id } = await uploaded(f, await jpeg(700, 400))
    const codec = codecThatThen(async () => {
      await outOfTime(id)
      await cleanupAbandoned(null)
    })
    const put = f.storage.put.bind(f.storage)
    let puts = 0
    f.storage.put = async (...args) => {
      puts += 1
      if (puts === 2) throw new ProviderUnavailableError('s3', 'put')
      return put(...args)
    }
    await assert.rejects(() => processUpload(job(id), { codec }), ProviderUnavailableError)
    assert.lengthOf(objectsOf(f, id), 1, 'one copy was written after the clean-up')
    await processUpload(job(id))
    assert.deepEqual(objectsOf(f, id), [])
  })

  test('T-MED-008 two runs of one job: a ready photo keeps its copies, a refused one has none', async ({
    assert,
  }) => {
    const twice = await uploaded(f, await jpeg(700, 400))
    const again = codecThatThen(() => processUpload(job(twice.id)))
    await processUpload(job(twice.id), { codec: again })
    assert.lengthOf(f.storage.written, 4, 'both runs wrote both copies')
    await assertReady(assert, f, twice.id)

    // The upload was overwritten while the first run worked, so the second refuses the photo.
    const refused = await uploaded(f, await jpeg(700, 400))
    const overwritten = codecThatThen(async () => {
      f.storage.upload('private', refused.key, await jpeg(64, 64), 'image/jpeg')
      await processUpload(job(refused.id))
      assert.equal(await statusOf(refused.id), 'rejected')
    })
    await processUpload(job(refused.id), { codec: overwritten })
    assert.equal(await statusOf(refused.id), 'rejected')
    assert.deepEqual(objectsOf(f, refused.id), [])
  })
})

test.group('T-MED-008 the clean-up of chat photos', (group) => {
  const f = useFixture(group)
  const states = ['pending_upload', 'processing', 'ready', 'rejected'] as const

  test('T-MED-008 a photo goes an hour after its time, in every status, with all its objects', async ({
    assert,
  }) => {
    const kept: [string, MediaStatus][] = []
    const gone: string[] = []
    for (const status of states) {
      kept.push([await photo(f, status, 23), status])
      kept.push([await photo(f, status, 24.5), status]) // past its time, within the margin
      gone.push(await photo(f, status, 25.5))
    }
    assert.deepEqual(await cleanupAbandoned('req-cleanup'), { deleted: 4 })
    for (const id of gone) {
      assert.equal(await statusOf(id), 'deleted')
      assert.deepEqual(objectsOf(f, id), [])
      assert.deepInclude(await assetRow(id), NAMES_NOBODY)
    }
    for (const [id, status] of kept) {
      assert.equal(await statusOf(id), status)
      assert.deepEqual(objectsOf(f, id), allOf(f, id), status)
    }
    assert.deepEqual(await cleanupAbandoned(null), { deleted: 0 }, 'a second run finds nothing')
  })

  test('T-MED-008 a photo that a message holds stays, however old', async ({ assert }) => {
    const id = await photo(f, 'ready', 365 * 24, { delete_after: null })
    assert.deepEqual(await cleanupAbandoned(null), { deleted: 0 })
    assert.equal(await statusOf(id), 'ready')
    assert.deepEqual(objectsOf(f, id), allOf(f, id))
  })

  test('T-MED-008 a photo that cannot be deleted stops neither the next nor the other uploads', async ({
    assert,
  }) => {
    const stuck = await photo(f, 'ready', 30)
    const next = await photo(f, 'ready', 26)
    const [product] = await db
      .table('media_assets')
      .insert({
        shop_id: f.shopId,
        kind: 'product_image',
        original_key: 'originals/x/y',
        mime: 'image/jpeg',
        bytes: 2048,
        uploaded_by: await insertUser(),
        created_at: db.raw(`now() - interval '30 hours'`),
      })
      .returning('id')
    // The photo whose time passed first comes first.
    f.storage.failNextOn('delete', new ProviderUnavailableError('s3', 'delete'))
    const lines = await captureLogs(async () => {
      await assert.rejects(() => cleanupAbandoned(null), ProviderUnavailableError)
    })
    assert.equal(await statusOf(stuck), 'ready')
    assert.equal(await statusOf(next), 'deleted')
    assert.equal(await statusOf(product.id), 'deleted')
    const summary = lines.filter((line) => line.message === 'media.cleanup_abandoned')
    assert.deepEqual(
      summary.map((line) => line.fields),
      [{ deleted: 2, failed: 1, left: 1 }]
    )

    assert.deepEqual(await cleanupAbandoned(null), { deleted: 1 })
    assert.equal(await statusOf(stuck), 'deleted')
    assert.deepEqual(objectsOf(f, stuck), [])
  })

  test('T-MED-008 a photo that the worker finishes during the clean-up waits for the next run', async ({
    assert,
  }) => {
    const id = await photo(f, 'processing', 26)
    const remove = f.storage.delete.bind(f.storage)
    let finished = false
    f.storage.delete = async (...args) => {
      await remove(...args)
      if (finished) return
      finished = true
      await db
        .from('media_assets')
        .where('id', id)
        .update({ status: 'ready', ...stateValues(f.shopId, id, 'ready') })
    }
    assert.deepEqual(await cleanupAbandoned(null), { deleted: 0 })
    assert.equal(await statusOf(id), 'ready')
    assert.deepEqual(await cleanupAbandoned(null), { deleted: 1 })
    assert.equal(await statusOf(id), 'deleted')
  })
})

test.group('T-MED-008 what messaging does with a chat photo', (group) => {
  const f = useFixture(group)

  test('T-MED-008 keepChatPhotos keeps only a ready chat photo of the shop, in time', async ({
    assert,
  }) => {
    const otherShop = await insertShop()
    const good = [await photo(f, 'ready'), await photo(f, 'ready', 23)]
    const productImage = await productImageOf(f.shopId)
    const refused = [
      await photo(f, 'ready', 0, { delete_after: db.raw(`now() - interval '1 second'`) }),
      await photo(f, 'ready', 24.5), // past its time, though the clean-up has not come yet
      await photo(f, 'ready', 0, { delete_after: null }), // kept by another message
      await photo(f, 'pending_upload'),
      await photo(f, 'processing'),
      await photo(f, 'rejected'),
      await photo(f, 'deleted'),
      await photo(f, 'ready', 0, {}, otherShop),
      productImage,
    ]
    const before = await db.from('media_assets').whereIn('id', refused).orderBy('id')

    const kept = await withTx((trx) =>
      keepChatPhotos(trx, f.shopId, [...refused, randomUUID(), ...good])
    )
    assert.deepEqual([...kept].sort(), [...good].sort())
    for (const id of good) assert.isNull(await timeOf(id))
    assert.deepEqual(await db.from('media_assets').whereIn('id', refused).orderBy('id'), before)

    const again = await withTx((trx) => keepChatPhotos(trx, f.shopId, good))
    assert.deepEqual([...again], [], 'nobody keeps a photo twice')
    assert.deepEqual([...(await withTx((trx) => keepChatPhotos(trx, f.shopId, [])))], [])
  })

  test('T-MED-008 released photos are deleted at once, and only they', async ({ assert }) => {
    const otherShop = await insertShop()
    const uploader = { uploaded_by: await insertUser() }
    const sent = await photo(f, 'ready', 48, { delete_after: null, ...uploader })
    const working = await photo(f, 'processing', 0, uploader)
    const other = await photo(f, 'ready', 48, { delete_after: null, ...uploader })
    const foreign = await photo(f, 'ready', 48, { delete_after: null }, otherShop)
    // Due for the nightly run, and older than every released photo, which the clean-up takes first
    // when nothing limits it to the IDs it is given, but nobody released it.
    const due = await photo(f, 'ready', 30)
    const productImage = await productImageOf(f.shopId)
    const productImageBefore = await assetRow(productImage)

    const gone = await photo(f, 'deleted')

    const released = await withTx((trx) =>
      releaseChatPhotos(trx, f.shopId, [sent, working, gone, foreign, productImage])
    )
    assert.sameMembers(released, [sent, working], 'the IDs it released')
    assert.deepEqual(await withTx((trx) => releaseChatPhotos(trx, f.shopId, [])), [])
    assert.isNull(await timeOf(foreign), 'another shop’s is not released')
    assert.deepEqual(await assetRow(productImage), productImageBefore, 'a product image is not')
    const kept = await withTx((trx) => keepChatPhotos(trx, f.shopId, [sent]))
    assert.equal(kept.size, 0, 'a released photo is not sent again')

    const ids = [other, sent, foreign, working]
    assert.deepEqual(await deleteReleasedPhotos(ids, 'req-delete'), { deleted: 2 })
    for (const id of [sent, working]) {
      assert.equal(await statusOf(id), 'deleted')
      assert.deepEqual(objectsOf(f, id), [])
      assert.deepInclude(await assetRow(id), NAMES_NOBODY)
    }
    assert.equal(await statusOf(other), 'ready', 'one that was not released stays')
    assert.deepInclude(await assetRow(other), { ...uploader, upload_etag: '"e"' })
    assert.deepEqual(objectsOf(f, other), allOf(f, other))
    assert.deepEqual(objectsOf(f, foreign), allOf(f, foreign, otherShop))
    assert.equal(await statusOf(due), 'ready', 'one that is due but not in the IDs stays')
    assert.deepEqual(objectsOf(f, due), allOf(f, due))
    assert.deepEqual(await deleteReleasedPhotos(ids, null), { deleted: 0 })
    assert.deepEqual(await deleteReleasedPhotos([], null), { deleted: 0 })
    assert.deepEqual(await assetRow(productImage), productImageBefore)
  })

  test('T-MED-008 a released photo that the store would not delete is left to the nightly run', async ({
    assert,
  }) => {
    const id = await photo(f, 'ready', 48, { delete_after: null })
    await withTx((trx) => releaseChatPhotos(trx, f.shopId, [id]))
    f.storage.failNextOn('delete', new ProviderUnavailableError('s3', 'delete'))
    await assert.rejects(() => deleteReleasedPhotos([id], null), ProviderUnavailableError)
    assert.equal(await statusOf(id), 'ready')
    assert.deepEqual(await cleanupAbandoned(null), { deleted: 1 })
    assert.deepEqual(objectsOf(f, id), [])
  })

  test('T-MED-008 readChatPhoto answers the copy asked for, null when it is gone', async ({
    assert,
  }) => {
    const { id } = await uploaded(f, await jpeg(2000, 1000))
    await processUpload(job(id))
    const ctx = { requestId: 'req-view' }
    for (const size of CHAT_PHOTO_SIZES) {
      const body = await readChatPhoto(f.shopId, id, size, ctx)
      const stored = f.storage.object('private', chatCopyKey(f.shopId, id, size))!
      assert.isTrue(body?.equals(stored.body!), size)
    }
    f.storage.failNextOn('read', new ProviderUnavailableError('s3', 'read'))
    await assert.rejects(() => readChatPhoto(f.shopId, id, 'full', ctx), ProviderUnavailableError)
    f.storage.objects.delete(`private/${chatCopyKey(f.shopId, id, 'thumb')}`)
    assert.isNull(await readChatPhoto(f.shopId, id, 'thumb', ctx))
    assert.isNull(await readChatPhoto(await insertShop(), id, 'full', ctx))
  })

  test('T-MED-008 readChatPhoto answers no size but the two it keeps', async ({ assert }) => {
    const id = randomUUID()
    const ctx = { requestId: 'req-view' }
    // Each of these is an object of the store that a key built from the size would reach.
    const strays = ['original', '../thumb', 'full/', 'FULL', '', '__proto__']
    for (const size of [...CHAT_PHOTO_SIZES, ...strays]) {
      const key = `chat/${f.shopId}/${id}/${size}`
      f.storage.upload('private', key, Buffer.from('a copy'), 'image/webp')
    }
    for (const size of strays) {
      assert.isNull(await readChatPhoto(f.shopId, id, size as ChatPhotoSize, ctx), size)
    }
    assert.deepEqual(f.storage.reads, [], 'the store was not asked')
    for (const size of CHAT_PHOTO_SIZES) {
      const copy = await readChatPhoto(f.shopId, id, size, ctx)
      assert.isTrue(copy?.equals(Buffer.from('a copy')), size)
    }
  })

  test('T-MED-008 readChatPhoto reads no more than the size of a copy', async ({ assert }) => {
    const id = randomUUID()
    const key = chatCopyKey(f.shopId, id, 'full')
    const ctx = { requestId: null }
    f.storage.upload('private', key, Buffer.alloc(CHAT_PHOTO_COPY_MAX_BYTES), 'image/webp')
    const atTheLimit = await readChatPhoto(f.shopId, id, 'full', ctx)
    assert.equal(atTheLimit?.length, CHAT_PHOTO_COPY_MAX_BYTES)
    f.storage.upload('private', key, Buffer.alloc(CHAT_PHOTO_COPY_MAX_BYTES + 1), 'image/webp')
    assert.isNull(await readChatPhoto(f.shopId, id, 'full', ctx))
  })

  test('T-MED-008 chatPhotoSizes answers the sizes of ready chat photos of the shop only', async ({
    assert,
  }) => {
    const otherShop = await insertShop()
    const size = { delete_after: null, width: 3024, height: 4032 }
    const ready = await photo(f, 'ready', 48, size)
    const foreign = await photo(f, 'ready', 48, { ...size, width: 640, height: 480 }, otherShop)
    const others = [await photo(f, 'processing'), await photo(f, 'deleted'), randomUUID()]
    const sizes = await chatPhotoSizes(db.connection(), f.shopId, [ready, foreign, ...others])
    assert.deepEqual([...sizes], [[ready, { width: 3024, height: 4032 }]])
    const theirs = await chatPhotoSizes(db.connection(), otherShop, [ready, foreign, ...others])
    assert.deepEqual([...theirs], [[foreign, { width: 640, height: 480 }]])
    assert.deepEqual([...(await chatPhotoSizes(db.connection(), f.shopId, []))], [])
  })

  test('T-ARCH-003 a chat photo is signed, read and deleted outside a transaction only', async ({
    assert,
  }) => {
    const id = await photo(f, 'ready', 48, { delete_after: null })
    await withTx((trx) => releaseChatPhotos(trx, f.shopId, [id]))
    const ctx = { requestId: null }
    const target = { shopId: f.shopId, kind: 'chat_image', mime: 'image/jpeg' } as const
    const calls: (() => Promise<unknown>)[] = [
      () => signUpload(target, ctx),
      () => readChatPhoto(f.shopId, id, 'full', ctx),
      () => deleteReleasedPhotos([id], null),
    ]
    for (const call of calls) {
      await assert.rejects(() => withTx(() => call()), ProviderCallInsideTransaction)
    }
    assert.deepEqual(objectsOf(f, id), allOf(f, id))
  })

  test('T-MED-008 no log line holds a key or an address', async ({ assert }) => {
    const good = await uploaded(f, await jpeg(64, 48))
    const bad = await uploaded(f, Buffer.from('not a picture'))
    const old = await photo(f, 'ready', 30)
    const lines = await captureLogs(async () => {
      await processUpload(job(good.id))
      await processUpload(job(bad.id))
      f.storage.failNextOn('delete', new ProviderUnavailableError('s3', 'delete'))
      await cleanupAbandoned(null).catch(() => undefined)
      await cleanupAbandoned(null)
      await readChatPhoto(f.shopId, good.id, 'full', { requestId: null })
    })
    const messages = lines.map((line) => line.message)
    for (const message of [
      'media.ready',
      'media.rejected',
      'media.cleanup_object_not_deleted',
      'media.cleanup_abandoned',
    ]) {
      assert.include(messages, message)
    }
    assert.equal(await statusOf(old), 'deleted')
    const text = JSON.stringify(lines)
    assert.notInclude(text, 'chat-uploads/')
    assert.notInclude(text, `chat/${f.shopId}`)
    assert.notInclude(text, 'storage.test')
  })
})
