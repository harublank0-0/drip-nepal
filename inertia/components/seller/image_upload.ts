import type { MEDIA_UPLOAD_LIMITS } from '@shared/constants/limits'
import { retryWaitSeconds } from '@shared/ui/retry_wait'
import { client } from '~/client'
import type { useApiMutation } from '~/hooks/use_api_mutation'
import { t } from '~/lib/i18n'

/*
 * One picture from the seller's device to `ready` (docs/08 §4.3; ADR-0013; 02 J-10 step 5): the
 * steps that the product photos (`ImageUploader`) and the store's logo and cover (`StorePicture`)
 * share. `createMediaUpload` answers a presigned URL, the browser PUTs the bytes there with the
 * signed `headers`, `completeMediaUpload` hands the object to the worker, and `getMediaUpload` is
 * read every 2 seconds, for at most 2 minutes, until the picture is `ready` or `rejected` with the
 * reason the seller sees. 2 seconds keeps a whole gallery well inside `api_user`'s 300 requests a
 * minute (06 §9.1). A PUT that makes no progress for 60 seconds is stopped as failed.
 *
 * `run` is the caller's `useApiMutation().run`, so the page-level codes of 08 §8.3 apply.
 * `wanted` says whether the picture is still asked for: once it is not, nothing more is sent.
 */
export type UploadStep = 'uploading' | 'finishing' | 'processing'

export type UploadResult =
  | { kind: 'ready'; assetId: string; keys: Record<string, string> | null }
  | { kind: 'rejected' | 'failed'; reason: string }
  // RATE_LIMITED before anything was stored: the caller may start again after the wait.
  | { kind: 'paused'; retryAfter: unknown }
  // Not wanted any more, or, while it still is, the sign-in page is on its way.
  | { kind: 'stopped' }

const POLL_MS = 2000
const POLL_LIMIT_MS = 120_000
// A PUT with no progress for this long is stopped [Assumption, 08 §8.4 slow links].
const STALL_MS = 60_000

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type ImageType = (typeof MEDIA_UPLOAD_LIMITS.imageTypes)[number]

// The bodies of `createMediaUpload` and `completeMediaUpload` (`MediaUpload`, `SellerMediaAsset`):
// their controllers send through `response`, so the typed client cannot infer them.
type CreatedUpload = {
  data: { media_asset_id: string; upload_url: string; headers: Record<string, string> }
}
type FinishedUpload = { data: { status: string; rejection_reason: string | null } }

/*
 * The PUT to storage with progress; resolves with storage's HTTP status, or
 * 0 when nothing came back: a network failure, an abort, or no progress for
 * `STALL_MS`. `register` receives the request, so "Remove" and leaving the
 * page can abort it.
 */
function putFile(
  url: string,
  headers: Record<string, string>,
  file: File,
  onProgress: (fraction: number) => void,
  register: (request: XMLHttpRequest | null) => void
) {
  return new Promise<number>((resolve) => {
    const request = new XMLHttpRequest()
    let lastProgress = Date.now()
    const stall = window.setInterval(() => {
      if (Date.now() - lastProgress > STALL_MS) request.abort()
    }, 5000)
    const settle = (status: number) => {
      window.clearInterval(stall)
      register(null)
      resolve(status)
    }
    request.open('PUT', url)
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value)
    request.upload.onprogress = (event) => {
      lastProgress = Date.now()
      if (event.lengthComputable) onProgress(event.loaded / event.total)
    }
    request.onload = () => settle(request.status)
    request.onerror = () => settle(0)
    request.onabort = () => settle(0)
    register(request)
    request.send(file)
  })
}

export async function uploadImage({
  shopSlug,
  kind,
  file,
  run,
  wanted,
  onStep,
  onProgress,
  register,
}: {
  shopSlug: string
  kind: 'product_image' | 'shop_logo' | 'shop_banner'
  // `fileProblem` has passed it, so its type is one that is offered.
  file: File
  run: ReturnType<typeof useApiMutation>['run']
  wanted: () => boolean
  onStep: (step: UploadStep) => void
  // Percent, 0 to 100.
  onProgress: (percent: number) => void
  register: (request: XMLHttpRequest | null) => void
}): Promise<UploadResult> {
  const failed = (reason: string | null | undefined): UploadResult => ({
    kind: 'failed',
    reason: reason ?? t('common.form.failed'),
  })
  const stopped: UploadResult = { kind: 'stopped' }

  onStep('uploading')
  let assetId = ''
  for (let attempt = 0; ; attempt++) {
    onProgress(0)
    const created = await run(() =>
      client.request('createMediaUpload', {
        params: { shopSlug },
        body: { kind, mime: file.type as ImageType, bytes: file.size },
        timeout: 30_000,
      })
    )
    if (!wanted()) return stopped
    // Null: RATE_LIMITED still holds the calls.
    if (!created) return { kind: 'paused', retryAfter: 1 }
    if (!created.ok) {
      if ('offline' in created) return failed(t('common.form.offline'))
      const { problem } = created
      if (problem.code === 'UNAUTHENTICATED') return stopped
      if (problem.code === 'RATE_LIMITED') {
        return { kind: 'paused', retryAfter: problem.retry_after_seconds }
      }
      return failed(problem.detail)
    }
    const started = (created.data as unknown as CreatedUpload).data
    assetId = started.media_asset_id
    const status = await putFile(
      started.upload_url,
      started.headers,
      file,
      (fraction) => onProgress(Math.round(fraction * 100)),
      register
    )
    if (!wanted()) return stopped
    if (status >= 200 && status < 300) break
    // Storage answers 403 to a URL that expired on a slow link: a new one is asked for once
    // (08 §4.3); the asset left without its bytes is `media.cleanup_abandoned`'s (03 §9).
    if (status === 403 && attempt === 0) continue
    return failed(t('seller.photos.put_failed'))
  }

  onStep('finishing')
  onProgress(100)
  // The bytes are stored: RATE_LIMITED waits and finishes again rather than failing the file.
  let finished
  for (;;) {
    finished = await run(() =>
      client.request('completeMediaUpload', {
        params: { shopSlug, mediaAssetId: assetId },
        timeout: 30_000,
      })
    )
    if (!wanted()) return stopped
    const limited =
      finished === null ||
      (!finished.ok && 'problem' in finished && finished.problem.code === 'RATE_LIMITED')
    if (!limited) break
    const retryAfter =
      finished && !finished.ok && 'problem' in finished ? finished.problem.retry_after_seconds : 1
    await wait(retryWaitSeconds(retryAfter) * 1000)
    if (!wanted()) return stopped
  }
  if (!finished) return stopped
  if (!finished.ok) {
    if ('offline' in finished) return failed(t('common.form.offline'))
    if (finished.problem.code === 'UNAUTHENTICATED') return stopped
    return failed(finished.problem.detail)
  }
  const asset = (finished.data as unknown as FinishedUpload).data
  if (asset.status === 'rejected') {
    return { kind: 'rejected', reason: asset.rejection_reason ?? t('common.form.failed') }
  }

  onStep('processing')
  const startedAt = Date.now()
  let pausedUntil = 0
  let serverErrors = 0
  while (Date.now() - startedAt < POLL_LIMIT_MS) {
    await wait(Math.max(POLL_MS, pausedUntil - Date.now()))
    if (!wanted()) return stopped
    const read = await run(() =>
      client.request('getMediaUpload', {
        params: { shopSlug, mediaAssetId: assetId },
        timeout: 15_000,
      })
    )
    if (!wanted()) return stopped
    // A network failure, or RATE_LIMITED holding the calls, is tried again on the next tick.
    if (!read || (!read.ok && 'offline' in read)) continue
    if (!read.ok) {
      const { problem } = read
      if (problem.code === 'UNAUTHENTICATED') return stopped
      if (problem.code === 'RATE_LIMITED') {
        pausedUntil = Date.now() + retryWaitSeconds(problem.retry_after_seconds) * 1000
        continue
      }
      // A passing server error is read again; the third in one poll fails the file (08 §8.4).
      if (problem.status >= 500 && ++serverErrors < 3) continue
      return failed(problem.detail)
    }
    const polled = read.data.data
    if (polled.status === 'ready') return { kind: 'ready', assetId, keys: polled.keys }
    if (polled.status === 'rejected') {
      return { kind: 'rejected', reason: polled.rejection_reason ?? t('common.form.failed') }
    }
  }
  return failed(t('seller.photos.too_slow'))
}
