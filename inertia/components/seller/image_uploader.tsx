import { useEffect, useRef, useState } from 'react'
import { MEDIA_UPLOAD_LIMITS } from '@shared/constants/limits'
import { retryWaitSeconds } from '@shared/ui/retry_wait'
import { MAX_GALLERY, fileProblem, maxUploadMegabytes, roomLeft } from '@shared/ui/product_media'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { announce } from '~/lib/announce'
import { PENDING_BUTTON } from '~/lib/forms'
import { t } from '~/lib/i18n'
import { uploadImage, type UploadStep } from '~/components/seller/image_upload'
import { Button } from '~/components/ui/button'
import { Progress } from '~/components/ui/progress'
import { TextField } from '~/components/forms/text_field'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
import { ErrorMessage } from '~/components/forms/form_field_error'

/*
 * `ImageUploader` (docs/08 §4.3; ADR-0013; 02 J-10 step 5; R1-S part 2g-ii):
 * the files a seller chooses, uploaded one at a time straight to storage.
 *
 * Each file asks for its presigned URL only when its turn comes, so the
 * URL's 10 minutes hold on a slow link; the steps of one upload are
 * `uploadImage`'s (`inertia/components/seller/image_upload.ts`). A ready image goes to the
 * gallery through `onReady`; a failure keeps the file with "Try again",
 * which starts its upload over with a new URL. "Remove" takes any file out
 * of the queue, stopping its upload. A stalled upload is stopped as failed,
 * so it never holds the queue.
 *
 * The calls go through `useApiMutation`, so the page-level codes of 08 §8.3
 * apply: `UNAUTHENTICATED` visits the sign-in page, and `RATE_LIMITED`
 * pauses the queue until `Retry-After` has passed, the file kept waiting.
 *
 * Each file is previewed with an object URL (`blob:`, 08 note 56) while it
 * uploads, with its alt text to write meanwhile, which the gallery takes
 * with the image (`onReady` hands the URL over); the gallery revokes it
 * when the photos are saved, the image is removed or the page goes. A file of another
 * type or above the size limit is refused before any request (`fileProblem`).
 */
export type ReadyImage = {
  assetId: string
  keys: Record<string, string> | null
  preview: string
  // The alt text written while the file uploaded.
  alt: string
  // Whether the seller was typing that alt text, so the gallery's field takes the focus.
  focused: boolean
}

type UploadState = 'waiting' | UploadStep | 'rejected' | 'failed'

type Upload = {
  id: string
  file: File
  preview: string
  state: UploadState
  progress: number
  reason: string | null
  alt: string
}

const ADD_ID = 'photos-add'
const RATE_LIMIT_ID = 'photos-upload-rate-limit'

const STATE_LABEL: Record<UploadState, Parameters<typeof t>[0]> = {
  waiting: 'seller.photos.state.waiting',
  uploading: 'seller.photos.state.uploading',
  finishing: 'seller.photos.state.finishing',
  processing: 'seller.photos.state.processing',
  rejected: 'seller.photos.state.rejected',
  failed: 'seller.photos.state.failed',
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const MEGABYTE = 1_048_576

// "2.4 MB", "830 KB", in the units of the size limit.
function sizeText(bytes: number) {
  return bytes >= MEGABYTE
    ? t('seller.photos.size_mb', { size: String(Math.round((bytes / MEGABYTE) * 10) / 10) })
    : t('seller.photos.size_kb', { size: Math.max(1, Math.round(bytes / 1024)) })
}

export function ImageUploader({
  shopSlug,
  galleryCount,
  onReady,
  onBusyChange,
}: {
  shopSlug: string
  // The images in the gallery, saved or not; the room left counts them and these files.
  galleryCount: number
  onReady: (image: ReadyImage) => void
  // Whether any file is still on its way, so the gallery waits before saving.
  onBusyChange: (busy: boolean) => void
}) {
  const mutation = useApiMutation()
  const [uploads, setUploads] = useState<Upload[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  const [focusTarget, setFocusTarget] = useState<{ id: string; turn: number } | null>(null)
  const running = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)
  // The latest list, for the queue that runs outside React's renders.
  const current = useRef<Upload[]>([])
  useEffect(() => {
    current.current = uploads
  })
  const mounted = useRef(true)
  // The files removed while their upload ran, and each running PUT, to stop it.
  const removed = useRef(new Set<string>())
  const requests = useRef(new Map<string, XMLHttpRequest>())
  // Epoch milliseconds until which RATE_LIMITED holds the queue.
  const pausedUntil = useRef(0)
  // Set on UNAUTHENTICATED: the sign-in page is on its way, so no other file starts.
  const stopped = useRef(false)
  // Whether RATE_LIMITED holds the queue: waiting files then do not hold up a save.
  const [held, setHeld] = useState(false)

  const busy = uploads.some(
    (upload) =>
      ['uploading', 'finishing', 'processing'].includes(upload.state) ||
      (upload.state === 'waiting' && !held)
  )
  const left = roomLeft(galleryCount, uploads.length)
  const sizeLimit = maxUploadMegabytes()
  useEffect(() => {
    onBusyChange(busy)
  }, [busy, onBusyChange])

  useEffect(() => {
    if (focusTarget) document.getElementById(focusTarget.id)?.focus()
  }, [focusTarget])

  useEffect(() => {
    mounted.current = true
    const puts = requests.current
    return () => {
      mounted.current = false
      for (const request of puts.values()) request.abort()
      for (const upload of current.current) URL.revokeObjectURL(upload.preview)
    }
  }, [])

  const alive = (id: string) => mounted.current && !removed.current.has(id)

  function patch(id: string, change: Partial<Upload>) {
    if (!alive(id)) return
    setUploads((list) =>
      list.map((upload) => (upload.id === id ? { ...upload, ...change } : upload))
    )
  }

  function fail(upload: Upload, state: 'rejected' | 'failed', reason: string) {
    if (!alive(upload.id)) return
    // A refused file loses its alt text field: focus moves to its "Remove".
    if (state === 'rejected' && document.activeElement?.id === `upload-${upload.id}-alt`) {
      focusAfter(`upload-${upload.id}-remove`)
    }
    patch(upload.id, { state, reason, progress: 0 })
    announce(t('seller.photos.announce_failed', { name: upload.file.name }))
  }

  function focusAfter(id: string) {
    setFocusTarget((previous) => ({ id, turn: (previous?.turn ?? 0) + 1 }))
  }

  // The file goes back to the queue, which waits until `Retry-After` has passed.
  function pause(upload: Upload, retryAfter: unknown) {
    pausedUntil.current = Date.now() + retryWaitSeconds(retryAfter) * 1000
    setHeld(true)
    patch(upload.id, { state: 'waiting', progress: 0 })
  }

  // One file, start to finish; it stops wherever the file is removed or the page goes.
  async function uploadOne(upload: Upload) {
    const id = upload.id
    patch(id, { reason: null })
    const result = await uploadImage({
      shopSlug,
      kind: 'product_image',
      file: upload.file,
      run: mutation.run,
      wanted: () => alive(id),
      onStep: (state) => patch(id, { state }),
      onProgress: (progress) => patch(id, { progress }),
      register: (request) => {
        if (request) requests.current.set(id, request)
        else requests.current.delete(id)
      },
    })
    if (!alive(id)) return
    if (result.kind === 'stopped') {
      stopped.current = true
      return
    }
    if (result.kind === 'paused') return pause(upload, result.retryAfter)
    if (result.kind !== 'ready') return fail(upload, result.kind, result.reason)
    const typed = current.current.find((item) => item.id === id)
    onReady({
      assetId: result.assetId,
      keys: result.keys,
      preview: upload.preview,
      alt: typed?.alt ?? '',
      focused: document.activeElement?.id === `upload-${id}-alt`,
    })
    // The gallery owns the preview now; the uploader forgets the file.
    setUploads((list) => list.filter((item) => item.id !== id))
    announce(t('seller.photos.announce_ready', { name: upload.file.name }))
  }

  // Runs the waiting files one at a time (08 §10.4: one at a time on slow links).
  async function runQueue() {
    if (running.current) return
    running.current = true
    try {
      for (;;) {
        if (!mounted.current || stopped.current) break
        const holdFor = pausedUntil.current - Date.now()
        if (holdFor > 0) {
          await wait(holdFor)
          continue
        }
        setHeld(false)
        const next = current.current.find(
          (upload) => upload.state === 'waiting' && !removed.current.has(upload.id)
        )
        if (!next) break
        await uploadOne(next)
        // Let React apply the last patch before the next look at the list.
        await wait(0)
      }
    } finally {
      running.current = false
    }
  }

  useEffect(() => {
    if (uploads.some((upload) => upload.state === 'waiting')) void runQueue()
    // runQueue reads the list through `current`; it only needs a nudge.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uploads])

  function choose(files: FileList | null) {
    if (!files) return
    const refused: string[] = []
    const accepted: Upload[] = []
    for (const file of [...files]) {
      const problem = fileProblem(file)
      if (problem) {
        refused.push(
          problem === 'type'
            ? t('seller.photos.refused_type', { name: file.name })
            : t('seller.photos.refused_size', { name: file.name, size: sizeLimit })
        )
        continue
      }
      if (accepted.length >= left) {
        refused.push(t('seller.photos.refused_room', { name: file.name, max: MAX_GALLERY }))
        continue
      }
      accepted.push({
        id: crypto.randomUUID(),
        file,
        preview: URL.createObjectURL(file),
        state: 'waiting',
        progress: 0,
        reason: null,
        alt: '',
      })
    }
    setNotice(refused.length > 0 ? refused.join(' ') : null)
    if (accepted.length > 0) setUploads((list) => [...list, ...accepted])
    if (inputRef.current) inputRef.current.value = ''
  }

  function retry(upload: Upload) {
    patch(upload.id, { state: 'waiting', reason: null, progress: 0 })
    // The pressed button goes; the file's alt text field stays.
    focusAfter(`upload-${upload.id}-alt`)
  }

  function remove(upload: Upload) {
    removed.current.add(upload.id)
    requests.current.get(upload.id)?.abort()
    URL.revokeObjectURL(upload.preview)
    const index = uploads.findIndex((item) => item.id === upload.id)
    const rest = uploads.filter((item) => item.id !== upload.id)
    // A functional update, so a change the queue made since this render is kept.
    setUploads((list) => list.filter((item) => item.id !== upload.id))
    // The next file's "Remove", or the previous one's, or "Add photos" (08 §9.1 "Item removed").
    const neighbour = rest[Math.min(index, rest.length - 1)]
    focusAfter(neighbour ? `upload-${neighbour.id}-remove` : ADD_ID)
    announce(t('seller.photos.announce_removed', { name: upload.file.name }))
  }

  return (
    <div className="space-y-3">
      <input
        ref={inputRef}
        id="photos-file"
        type="file"
        accept={MEDIA_UPLOAD_LIMITS.imageTypes.join(',')}
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => choose(event.target.files)}
      />
      <Button
        id={ADD_ID}
        type="button"
        variant="outline"
        className={`h-11 text-base md:h-9 md:text-sm ${PENDING_BUTTON}`}
        aria-describedby="photos-add-help"
        onClick={() => {
          if (left > 0) inputRef.current?.click()
        }}
        aria-disabled={left === 0 || undefined}
      >
        {t('seller.photos.add')}
      </Button>
      <p id="photos-add-help" className="text-muted-foreground text-sm">
        {left === 0
          ? t('seller.photos.full')
          : t('seller.photos.add_help', { room: left, size: sizeLimit })}
      </p>
      <RateLimitNotice id={RATE_LIMIT_ID} seconds={mutation.retryIn} />
      {notice && (
        <p role="alert" className="text-destructive text-sm">
          <ErrorMessage message={notice} />
        </p>
      )}
      {uploads.length > 0 && (
        <ul className="space-y-2" aria-label={t('seller.photos.uploads_label')}>
          {uploads.map((upload) => (
            <li key={upload.id} className="bg-card flex items-start gap-3 rounded-md border p-3">
              <img src={upload.preview} alt="" className="size-14 shrink-0 rounded object-cover" />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-sm font-medium break-all">{upload.file.name}</p>
                <p className="text-muted-foreground text-xs">
                  {t('seller.photos.size_state', {
                    size: sizeText(upload.file.size),
                    state: t(STATE_LABEL[upload.state]),
                  })}
                </p>
                {upload.state === 'uploading' && (
                  <Progress
                    value={upload.progress}
                    aria-label={t('seller.photos.progress_label', { name: upload.file.name })}
                  />
                )}
                {upload.reason && (
                  <p className="text-destructive text-sm">
                    <ErrorMessage message={upload.reason} />
                  </p>
                )}
                {upload.state !== 'rejected' && (
                  <TextField
                    id={`upload-${upload.id}-alt`}
                    label={t('seller.photos.upload_alt', { name: upload.file.name })}
                    value={upload.alt}
                    errors={[]}
                    onChange={(value) => patch(upload.id, { alt: value })}
                    onBlur={() => undefined}
                  />
                )}
                <div className="flex flex-wrap gap-2 pt-1">
                  {upload.state === 'failed' && (
                    <Button type="button" variant="outline" size="sm" onClick={() => retry(upload)}>
                      {t('seller.photos.retry')}
                      <span className="sr-only"> {upload.file.name}</span>
                    </Button>
                  )}
                  <Button
                    id={`upload-${upload.id}-remove`}
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => remove(upload)}
                  >
                    {t('seller.photos.remove_upload')}
                    <span className="sr-only"> {upload.file.name}</span>
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
