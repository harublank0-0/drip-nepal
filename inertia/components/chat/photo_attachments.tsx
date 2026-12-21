import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ImagePlusIcon, Loader2Icon, XIcon } from 'lucide-react'
import { CHAT_PHOTO_LAYOUT, CHAT_PHOTO_LIMITS } from '@shared/constants/limits'
import {
  canRetry,
  stateWord,
  type Photo,
  type PhotoReason,
  type SendGate,
} from '@shared/ui/chat_photos'
import type { ChatPhotos, PhotoTile } from '~/hooks/use_chat_photos'
import { t } from '~/lib/chat_text'
import { Button } from '~/components/ui/button'
import { Progress } from '~/components/ui/progress'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'

/*
 * A message's photos before it is sent (docs/08 §3.1 "Photos in chat", §4.3 `PhotoAttachments`,
 * §6.4, §9.1; chat part C5; T-UI-078): the button "Add photos", which stands left of the message
 * field, and the strip above it. `Composer` places the two (`photoSlot`); `useChatPhotos` holds
 * the photos, and the parent shows them only where photos can be added (`canAttach`).
 *
 * - "Add photos" is a 44 px icon button that opens the device's own picker: a hidden file input
 *   with the three types of every image upload, `multiple`, and no `capture`, which on Android
 *   would open only the camera. After a choice the focus stays on it.
 * - The strip is a list named "Photos to send", one 64 px tile for each photo in the order chosen,
 *   which scrolls sideways at 320 px rather than wrap. A tile shows the photo made smaller from its
 *   `blob:` preview (`alt=""`; a plain tile until then), its state in hidden words, a thin bar while
 *   it goes up and a spinner, still when motion is reduced, while it is checked. "Remove photo {n}"
 *   is a solid chip in its corner: a 44 px hit area inside the tile, so it never overlaps a
 *   neighbour's, with a 36 px chip whose × is the page's colour on ink, so no contrast depends on
 *   the photo.
 * - Under the strip: a line for each photo that was not added, `role="alert"`, with "Try photo {n}
 *   again" where that helps; the room line, `role="alert"`; and the wait of a 429 (`RateLimitNotice`).
 * - While a send runs, "Add photos" and every Remove are `aria-disabled`, so what goes is what shows.
 * - After a Remove the focus goes to the next photo's Remove, else the one before, else "Add photos"
 *   (§9.1 "Item removed"); after "Try photo {n} again" to that photo's Remove, since its line goes.
 *
 * Nothing here is a control inside another control.
 */
export type PhotoSlotProps = {
  // The prefix of the controls' IDs, which the focus moves between.
  idBase: string
  photos: ChatPhotos
  // A send runs.
  sending: boolean
}

export function photoSlot(props: PhotoSlotProps): { strip: ReactNode; attach: ReactNode } {
  return { strip: <PhotoStrip {...props} />, attach: <AddPhotos {...props} /> }
}

/*
 * What the composer takes of the photos, for the window and the seller's thread alike: the slot
 * where photos may be added (`attachable`, from `canAttach`), absent elsewhere, and Send's gate for
 * the text in the field, always.
 */
export function composerPhotos(input: PhotoSlotProps & { attachable: boolean; text: string }): {
  photos: { strip: ReactNode; attach: ReactNode } | null
  gate: SendGate
} {
  const { attachable, text, ...slot } = input
  return {
    photos: attachable ? photoSlot(slot) : null,
    gate: slot.photos.gate(text, slot.sending),
  }
}

const addId = (idBase: string) => `${idBase}-add`
const removeId = (idBase: string, key: string) => `${idBase}-remove-${key}`

function AddPhotos({ idBase, photos, sending }: PhotoSlotProps) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          photos.choose(event.target.files)
          // The same photo can be chosen again after it was removed.
          event.target.value = ''
        }}
      />
      <Button
        id={addId(idBase)}
        type="button"
        variant="outline"
        size="icon"
        aria-disabled={sending || undefined}
        className="size-11 shrink-0 rounded-full aria-disabled:opacity-50"
        onClick={() => {
          if (!sending) input.current?.click()
        }}
      >
        <ImagePlusIcon aria-hidden="true" />
        <span className="sr-only">{t('chat.photos.add')}</span>
      </Button>
    </>
  )
}

// The words of why a photo was not added (docs/08 §3.1, the second table).
const REASON = {
  not_photo: 'chat.photos.not_photo',
  cannot_open: 'chat.photos.cannot_open',
  too_large: 'chat.photos.too_large',
  no_connection: 'chat.photos.no_connection',
  busy: 'chat.photos.busy',
  too_slow: 'chat.photos.too_slow',
  unavailable: 'chat.photos.unavailable',
  upload_failed: 'chat.photos.upload_failed',
} as const satisfies Record<Exclude<PhotoReason, 'rejected'>, Parameters<typeof t>[0]>

function reasonText(photo: Photo): string {
  const { status } = photo
  if (status.kind !== 'failed') return ''
  // The server's own words for a photo its check refused, or ours when it gave none.
  if (status.reason === 'rejected') return status.text ?? t('chat.photos.rejected')
  return t(REASON[status.reason])
}

function PhotoStrip({ idBase, photos, sending }: PhotoSlotProps) {
  const { tiles, roomRefused, roomTurn, retryIn } = photos
  // Where the focus goes once the strip has drawn what a Remove or a Try again left of it.
  const [focusTo, setFocusTo] = useState<{ id: string; turn: number } | null>(null)
  useEffect(() => {
    if (focusTo !== null) document.getElementById(focusTo.id)?.focus()
  }, [focusTo])

  const moveFocus = (id: string) =>
    setFocusTo((previous) => ({ id, turn: (previous?.turn ?? 0) + 1 }))

  function remove(gone: PhotoTile) {
    if (sending) return
    const key = gone.photo.key
    const index = tiles.findIndex((item) => item.photo.key === key)
    const rest = tiles.filter((item) => item.photo.key !== key)
    const neighbour = rest.length === 0 ? null : rest[Math.min(index, rest.length - 1)]
    photos.remove(key)
    moveFocus(neighbour === null ? addId(idBase) : removeId(idBase, neighbour.photo.key))
  }

  function retry(again: PhotoTile) {
    photos.retry(again.photo.key)
    moveFocus(removeId(idBase, again.photo.key))
  }

  if (tiles.length === 0 && !roomRefused && retryIn === 0) return null
  const failed = tiles.filter((item) => item.photo.status.kind === 'failed')
  const tileSize = CHAT_PHOTO_LAYOUT.stripTilePx
  const targetSize = CHAT_PHOTO_LAYOUT.removeTargetPx
  const chipSize = CHAT_PHOTO_LAYOUT.removeVisiblePx

  return (
    <div className="flex flex-col gap-1">
      {tiles.length > 0 ? (
        <ul aria-label={t('chat.photos.list')} className="flex gap-2 overflow-x-auto p-1">
          {tiles.map((item) => {
            const { status } = item.photo
            return (
              <li
                key={item.photo.key}
                className="bg-muted relative shrink-0 overflow-hidden rounded-md"
                style={{ width: tileSize, height: tileSize }}
              >
                {item.preview === null ? null : (
                  <img src={item.preview} alt="" className="size-full object-cover" />
                )}
                <span className="sr-only">
                  {t('chat.photos.state', { state: stateWord(item.photo), n: item.n })}
                </span>
                {status.kind === 'uploading' ? (
                  <Progress
                    value={status.progress}
                    aria-hidden="true"
                    className="absolute inset-x-1 bottom-1 w-auto"
                  />
                ) : null}
                {status.kind === 'checking' ? (
                  <Loader2Icon
                    aria-hidden="true"
                    className="bg-background absolute bottom-1 left-1 size-4 rounded-full motion-safe:animate-spin"
                  />
                ) : null}
                <button
                  id={removeId(idBase, item.photo.key)}
                  type="button"
                  aria-disabled={sending || undefined}
                  onClick={() => remove(item)}
                  className="group/remove focus-visible:outline-ring absolute top-0 right-0 flex items-start justify-end p-1 focus-visible:outline-2 focus-visible:-outline-offset-2"
                  style={{ width: targetSize, height: targetSize }}
                >
                  <span
                    className="bg-foreground text-background ring-background flex items-center justify-center rounded-full ring-2 group-aria-disabled/remove:opacity-50"
                    style={{ width: chipSize, height: chipSize }}
                  >
                    <XIcon aria-hidden="true" className="size-4" />
                  </span>
                  <span className="sr-only">{t('chat.photos.remove', { n: item.n })}</span>
                </button>
              </li>
            )
          })}
        </ul>
      ) : null}
      {failed.map((item) => (
        <div key={item.photo.key} className="flex flex-wrap items-center gap-x-2">
          <p role="alert" className="text-destructive text-sm">
            {t('chat.photos.failed', { n: item.n, reason: reasonText(item.photo) })}
          </p>
          {canRetry(item.photo) ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => retry(item)}
            >
              {t('chat.photos.retry', { n: item.n })}
            </Button>
          ) : null}
        </div>
      ))}
      {roomRefused ? (
        // A new element for each refused choice, so that the same words are said again.
        <p key={roomTurn} role="alert" className="text-destructive text-sm">
          {t('chat.photos.room', { max: CHAT_PHOTO_LIMITS.perMessage })}
        </p>
      ) : null}
      <RateLimitNotice seconds={retryIn} />
    </div>
  )
}
