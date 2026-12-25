import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ImageIcon } from 'lucide-react'
import { MEDIA_UPLOAD_LIMITS, SHOP_IMAGE_MIN } from '@shared/constants/limits'
import { fileProblem, maxUploadMegabytes } from '@shared/ui/product_media'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { PENDING_BUTTON } from '~/lib/forms'
import { t } from '~/lib/i18n'
import { uploadImage, type UploadStep } from '~/components/seller/image_upload'
import { cn } from '~/lib/utils'
import { ConfirmDialog } from '~/components/common/confirm_dialog'
import { ErrorMessage } from '~/components/forms/form_field_error'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
import { PhotoThumb } from '~/components/seller/photo_thumb'
import { Button } from '~/components/ui/button'
import { Progress } from '~/components/ui/progress'

/*
 * The store's logo or cover on the settings page (docs/08 §2.5; 01 FR-MED-003, AC-FR-MED-003-1;
 * store part S4b): the picture as customers see it, cropped the same way, and the buttons to
 * replace or remove it. A chosen file is uploaded at once (`uploadImage`), shown from the device
 * meanwhile, and becomes the store's picture when it is ready (`onUse`, which saves the shop);
 * nothing waits for the form's save button. A file that failed can be tried again; one that is
 * uploaded and only could not be saved is not uploaded twice. Until it is being saved it can be let
 * go with Cancel, and the store keeps the picture it has.
 *
 * Without `editable` it is the picture alone.
 */
export type PictureKind = 'logo' | 'banner'

type Attempt = {
  file: File
  preview: string
  state: UploadStep | 'saving' | 'failed' | 'rejected'
  progress: number
  reason: string | null
  // The upload once it is ready, to save without sending the file again.
  assetId: string | null
  // The picture it is to replace, as the seller saw it when the file was chosen or tried again.
  replaces: string | null
}

const FRAME: Record<PictureKind, string> = {
  logo: 'size-24 rounded-sm',
  banner: 'aspect-[3/1] w-full rounded-sm',
}
const SIZES: Record<PictureKind, string> = {
  logo: '6rem',
  banner: '(min-width: 48rem) 42rem, 100vw',
}
const STATE_LABEL = {
  uploading: 'seller.photos.state.uploading',
  finishing: 'seller.photos.state.finishing',
  processing: 'seller.photos.state.processing',
  saving: 'seller.store.picture_saving',
} as const

function helpFor(kind: PictureKind) {
  const size = maxUploadMegabytes()
  return kind === 'logo'
    ? t('seller.store.logo_help', { ...SHOP_IMAGE_MIN.logo, size })
    : t('seller.store.banner_help', { ...SHOP_IMAGE_MIN.banner, size })
}

export function StorePicture({
  kind,
  shopSlug,
  picture,
  mediaBase,
  editable,
  blocked,
  onUse,
  onDrop,
  children,
}: {
  kind: PictureKind
  shopSlug: string
  picture: { media_asset_id: string; srcset_keys: Record<string, string> } | null
  mediaBase: string
  editable: boolean
  // Another save of the page is on its way.
  blocked: boolean
  // Saves the shop with this picture, or with none, at its turn; whether it was saved. It says why
  // not itself.
  onUse: (mediaAssetId: string | null, replaces: string | null) => Promise<boolean>
  // The file is let go, and with it what went wrong with it.
  onDrop: () => void
  // What went wrong with the last save of this picture.
  children?: ReactNode
}) {
  const mutation = useApiMutation()
  const [attempt, setAttempt] = useState<Attempt | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  const [removing, setRemoving] = useState(false)
  const [asking, setAsking] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const chooseButton = useRef<HTMLButtonElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const removeButton = useRef<HTMLButtonElement>(null)
  // The attempt that is still wanted: a newer file, or leaving the page, ends the one before.
  const turn = useRef(0)
  const request = useRef<XMLHttpRequest | null>(null)
  const preview = useRef<string | null>(null)
  const name = t(`seller.store.${kind}`)
  const headingId = `store-${kind}-heading`

  function forgetPreview() {
    if (preview.current) URL.revokeObjectURL(preview.current)
    preview.current = null
  }

  useEffect(
    () => () => {
      turn.current += 1
      request.current?.abort()
      if (preview.current) URL.revokeObjectURL(preview.current)
      preview.current = null
    },
    []
  )

  const current = picture?.media_asset_id ?? null
  const running = attempt !== null && attempt.state !== 'failed' && attempt.state !== 'rejected'
  // A request of a file let go may still be on its way: the next file waits for it.
  const busy = running || removing || blocked || mutation.pending

  async function keep(file: Attempt, assetId: string, mine: number) {
    const wanted = () => turn.current === mine
    // "Cancel" goes: a save on its way is not taken back.
    if (document.activeElement === cancelButton.current) chooseButton.current?.focus()
    setAttempt({ ...file, assetId, state: 'saving', reason: null })
    const saved = await onUse(assetId, file.replaces)
    if (!wanted()) return
    if (!saved) {
      // The reason stands below the picture (`children`).
      setAttempt({ ...file, assetId, state: 'failed', reason: null })
      return
    }
    setAttempt(null)
    forgetPreview()
  }

  async function start(file: Attempt) {
    const mine = ++turn.current
    const wanted = () => turn.current === mine
    const patch = (change: Partial<Attempt>) => {
      if (wanted()) setAttempt((now) => (now ? { ...now, ...change } : now))
    }
    setRefused(null)
    if (file.assetId !== null) return keep(file, file.assetId, mine)
    setAttempt({ ...file, state: 'uploading', progress: 0, reason: null })
    const result = await uploadImage({
      shopSlug,
      kind: kind === 'logo' ? 'shop_logo' : 'shop_banner',
      file: file.file,
      run: mutation.run,
      wanted,
      onStep: (state) => patch({ state }),
      onProgress: (progress) => patch({ progress }),
      register: (put) => {
        request.current = put
      },
    })
    if (!wanted()) return
    if (result.kind === 'ready') return keep(file, result.assetId, mine)
    if (result.kind === 'stopped') return
    // While a wait runs, its notice stands beside the button and no other reason is shown.
    if (result.kind === 'paused') return patch({ state: 'failed', reason: null })
    // Its `role="alert"` reads the reason out.
    patch({ state: result.kind, reason: result.reason })
  }

  function choose(files: FileList | null) {
    const file = files?.[0]
    if (input.current) input.current.value = ''
    if (!file || busy) return
    const problem = fileProblem(file)
    if (problem) {
      setRefused(
        problem === 'type'
          ? t('seller.photos.refused_type', { name: file.name })
          : t('seller.photos.refused_size', { name: file.name, size: maxUploadMegabytes() })
      )
      return
    }
    // What went wrong with the file before goes with it.
    onDrop()
    forgetPreview()
    preview.current = URL.createObjectURL(file)
    void start({
      file,
      preview: preview.current,
      state: 'uploading',
      progress: 0,
      reason: null,
      assetId: null,
      replaces: current,
    })
  }

  // The file is let go, whether it failed or is still on its way, and the store keeps the picture
  // it has.
  function drop() {
    turn.current += 1
    request.current?.abort()
    setAttempt(null)
    setRefused(null)
    forgetPreview()
    onDrop()
    chooseButton.current?.focus()
  }

  async function remove() {
    if (busy) return
    setRemoving(true)
    const saved = await onUse(null, current)
    setRemoving(false)
    setAsking(false)
    if (saved) drop()
  }

  // The file from the device only while it is on its way: one that failed is not the store's
  // picture, and what the store has shows again beside the reason.
  const fromDevice = running && attempt ? attempt.preview : undefined
  const empty = !fromDevice && !picture

  return (
    <div role="group" aria-labelledby={headingId} className="space-y-3">
      <h3 id={headingId} className="text-sm font-medium">
        {name}
      </h3>
      {empty ? (
        <div
          className={cn(
            'text-muted-foreground flex flex-col items-center justify-center gap-1 border border-dashed text-xs',
            FRAME[kind]
          )}
        >
          <ImageIcon aria-hidden="true" className="size-5" />
          {t('seller.store.picture_none')}
        </div>
      ) : (
        <PhotoThumb
          // A new picture gets a new try, whatever became of the one before.
          key={fromDevice ?? current}
          keys={fromDevice ? null : (picture?.srcset_keys ?? null)}
          mediaBase={mediaBase}
          preview={fromDevice}
          alt={t(`seller.store.${kind}_alt`)}
          sizes={SIZES[kind]}
          className={cn('border object-cover', FRAME[kind], running && 'opacity-60')}
        />
      )}
      {running && attempt ? (
        <div className="max-w-sm space-y-1">
          <p className="text-muted-foreground text-sm">
            {t(STATE_LABEL[attempt.state as keyof typeof STATE_LABEL])}
          </p>
          {attempt.state === 'uploading' ? (
            <Progress
              value={attempt.progress}
              aria-label={t('seller.photos.progress_label', { name: attempt.file.name })}
            />
          ) : null}
        </div>
      ) : null}
      {editable && attempt && !running ? (
        <p className="text-muted-foreground text-sm break-all">
          {t('seller.store.picture_not_saved', { name: attempt.file.name })}
        </p>
      ) : null}
      {/* A file refused just now is newer than what went wrong with the one before. */}
      {editable && (refused || attempt?.reason) ? (
        <p role="alert" className="text-destructive text-sm">
          <ErrorMessage message={refused ?? attempt?.reason ?? ''} />
        </p>
      ) : null}
      {editable ? children : null}
      {editable ? (
        <>
          <input
            ref={input}
            type="file"
            accept={MEDIA_UPLOAD_LIMITS.imageTypes.join(',')}
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            data-store-picture={kind}
            onChange={(event) => choose(event.target.files)}
          />
          <p id={`store-${kind}-help`} className="text-muted-foreground text-sm">
            {helpFor(kind)}
          </p>
          <div className="flex flex-wrap gap-2">
            {attempt?.state === 'failed' ? (
              <Button
                type="button"
                className={BUTTON}
                aria-disabled={busy || mutation.retryIn > 0 || undefined}
                onClick={() => {
                  if (busy || mutation.retryIn > 0) return
                  // This button goes while the file is tried again.
                  chooseButton.current?.focus()
                  void start({ ...attempt, replaces: current })
                }}
              >
                {t('seller.photos.retry')}
                <span className="sr-only"> {name}</span>
              </Button>
            ) : null}
            <Button
              ref={chooseButton}
              type="button"
              variant="outline"
              className={BUTTON}
              aria-describedby={`store-${kind}-help`}
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) input.current?.click()
              }}
            >
              {t(picture ? `seller.store.${kind}_replace` : `seller.store.${kind}_add`)}
            </Button>
            {attempt && attempt.state !== 'saving' ? (
              <Button
                ref={cancelButton}
                type="button"
                variant="ghost"
                className={BUTTON}
                onClick={drop}
              >
                {t('common.form.cancel')}
              </Button>
            ) : null}
            {picture && !attempt ? (
              <Button
                ref={removeButton}
                type="button"
                variant="ghost"
                className={BUTTON}
                aria-disabled={busy || undefined}
                onClick={() => {
                  if (!busy) setAsking(true)
                }}
              >
                {t(`seller.store.${kind}_remove`)}
              </Button>
            ) : null}
          </div>
          <RateLimitNotice seconds={mutation.retryIn} />
          <ConfirmDialog
            open={asking}
            onOpenChange={setAsking}
            title={t(`seller.store.${kind}_remove_title`)}
            consequence={t(`seller.store.${kind}_remove_body`)}
            confirmLabel={t(`seller.store.${kind}_remove`)}
            pendingLabel={t('seller.store.saving')}
            pending={removing}
            onConfirm={() => void remove()}
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              // "Remove" goes with the picture.
              const button = removeButton.current
              if (button?.isConnected) button.focus()
              else chooseButton.current?.focus()
            }}
          />
        </>
      ) : null}
    </div>
  )
}

const BUTTON = `h-11 text-base md:h-9 md:text-sm ${PENDING_BUTTON}`
