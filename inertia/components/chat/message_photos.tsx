import { useRef, useState, type ReactNode } from 'react'
import type { MessagePhoto } from '@shared/ui/chat_thread'
import {
  photoLayout,
  removedCount,
  thumbnailToFocus,
  type PhotoLayout,
} from '@shared/ui/thread_photos'
import { t } from '~/lib/chat_text'
import { cn } from '~/lib/utils'
import { PhotoViewer } from '~/components/chat/photo_viewer'

/*
 * One message's photos in the thread (docs/08 §3.1 "Photos in chat" "In the thread", §4.3
 * `MessagePhotos`, §10.4; docs/09 §13.12 rule 11; 02 J-21 step 10, J-22 step 11; chat part C5;
 * T-UI-079). `MessageList` draws it before the message's text bubble, on the writer's side, and the
 * rules are `shared/ui/thread_photos.ts`.
 *
 * - One photo keeps its own shape from the `width` and `height` of the API, which the `<img>`
 *   carries, so the browser knows its box before the picture loads and nothing moves: the list's
 *   scroll to the bottom sees its final height. It is at most 15rem wide and 20rem high, cropped
 *   (`object-cover`) only when the height is capped. 2 to 5 photos sit in square cells, 2 columns for
 *   2 and 4 and 3 for 3 and 5, at most 15rem wide, so the cells are fixed by CSS.
 * - Each picture is the small copy (`thumb_url`), lazy and decoded off the main thread, on
 *   `--surface-media`, inside a button named "Open photo {n} of {total}", or "Open the photo" when it
 *   is alone, with `alt=""` (the button has the name). `{total}` is the photos still listed
 *   (`photos.length`), never `photo_count`; the photos that are gone get no tile, and one muted line
 *   under the grid says how many (`removedCount`).
 * - A picture that does not load (removed meanwhile, the chat gone from this browser, no network)
 *   becomes a plain box "Photo not available", no longer a button, and is not asked for again: the
 *   state is kept by the photo's ID.
 * - A press opens the full view (`PhotoViewer`) at that photo. When it closes the focus goes back to
 *   the thumbnail that opened it, else the nearest one left (`thumbnailToFocus`), else the
 *   message's text, or, for photos alone, its first cell (or, with none left, the line under the
 *   grid). Only what can take the focus this way is `tabindex="-1"`: the first cell and that line of a
 *   message of photos alone, and the text bubble of a message that has photos (`MessageList`).
 *
 * Every address is the one the answer gave, used as it is: no other is built, and none is logged or
 * kept anywhere.
 */
// A cell and the line under the grid take the focus from the full view and need a ring like a control (§6.3).
const RING = 'focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2'

const FRAME =
  'bg-surface-media focus-visible:outline-ring block size-full overflow-hidden focus-visible:outline-2 focus-visible:-outline-offset-2'

const COLUMNS: Record<Exclude<PhotoLayout, 'single'>, string> = {
  grid2: 'grid-cols-2',
  grid3: 'grid-cols-3',
}

export function MessagePhotos({
  photos,
  photoCount,
  mine,
  name,
  alone,
  focusText,
}: {
  // The photos still there, in order, and how many the message was sent with.
  photos: readonly MessagePhoto[]
  photoCount: number
  // Whether the reader sent them, and the name of the writer otherwise, for the full view's words.
  mine: boolean
  name: string
  // Whether the message has no text, and where the focus goes when no thumbnail is left to take it.
  alone: boolean
  focusText: () => HTMLElement | null
}) {
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set())
  const [view, setView] = useState({ open: false, index: 0 })
  const buttons = useRef(new Map<string, HTMLButtonElement>())
  const cells = useRef(new Map<string, HTMLElement>())
  const removedLine = useRef<HTMLParagraphElement>(null)
  // The place of the thumbnail that opened the full view, which it gives the focus back to.
  const opener = useRef(0)

  const layout = photoLayout(photos.length)
  const removed = removedCount({ photo_count: photoCount, photos })
  const total = photos.length

  function open(index: number) {
    opener.current = index
    setView({ open: true, index })
  }

  function giveUp(photo: MessagePhoto) {
    setBroken((held) => (held.has(photo.id) ? held : new Set(held).add(photo.id)))
  }

  function returnFocus() {
    const at = thumbnailToFocus(
      opener.current,
      photos.map((photo) => buttons.current.has(photo.id))
    )
    const thumb = at === null ? undefined : buttons.current.get(photos[at].id)
    const first = photos.length === 0 ? undefined : cells.current.get(photos[0].id)
    const target = thumb ?? (alone ? first : focusText()) ?? first ?? removedLine.current
    target?.focus()
  }

  function tile(photo: MessagePhoto, index: number): ReactNode {
    if (broken.has(photo.id)) {
      // A grid cell is fixed by CSS already. The one photo keeps its box: an empty `svg` of the same
      // width, height and caps is what holds it, and the words sit inside it.
      return layout === 'single' ? (
        <span className="bg-surface-media text-muted-foreground relative block overflow-hidden rounded-xl">
          <svg
            aria-hidden="true"
            width={photo.width}
            height={photo.height}
            viewBox={`0 0 ${photo.width} ${photo.height}`}
            className="block h-auto max-h-[20rem] min-h-11 max-w-[15rem] min-w-11"
          />
          <span className="absolute inset-0 flex items-center justify-center p-2 text-center text-xs">
            {t('chat.thread.photo_missing')}
          </span>
        </span>
      ) : (
        <span className="bg-surface-media text-muted-foreground flex size-full items-center justify-center p-2 text-center text-xs">
          {t('chat.thread.photo_missing')}
        </span>
      )
    }
    return (
      <button
        type="button"
        ref={(node) => {
          if (node === null) buttons.current.delete(photo.id)
          else buttons.current.set(photo.id, node)
        }}
        aria-label={
          total === 1
            ? t('chat.thread.open_photo_one')
            : t('chat.thread.open_photo', { n: index + 1, total })
        }
        onClick={() => open(index)}
        className={cn(FRAME, layout === 'single' && 'size-auto rounded-xl')}
      >
        <img
          src={photo.thumb_url}
          width={photo.width}
          height={photo.height}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => giveUp(photo)}
          className={
            layout === 'single'
              ? 'block h-auto max-h-[20rem] min-h-11 max-w-[15rem] min-w-11 object-cover'
              : 'size-full object-cover'
          }
        />
      </button>
    )
  }

  return (
    <div className={cn('flex w-full flex-col gap-1', mine ? 'items-end' : 'items-start')}>
      {layout === null ? null : (
        <div
          className={cn(
            layout === 'single'
              ? 'flex max-w-full'
              : cn('grid w-[15rem] max-w-full gap-1', COLUMNS[layout])
          )}
        >
          {photos.map((photo, index) => (
            <div
              key={photo.id}
              ref={(node) => {
                if (node === null) cells.current.delete(photo.id)
                else cells.current.set(photo.id, node)
              }}
              tabIndex={alone && index === 0 ? -1 : undefined}
              className={cn(
                'rounded-lg',
                RING,
                layout !== 'single' && 'aspect-square overflow-hidden'
              )}
            >
              {tile(photo, index)}
            </div>
          ))}
        </div>
      )}
      {removed === 0 ? null : (
        <p
          ref={removedLine}
          tabIndex={alone && layout === null ? -1 : undefined}
          className={cn('text-muted-foreground text-xs', RING)}
        >
          {t('chat.thread.photos_removed', { count: removed })}
        </p>
      )}
      <PhotoViewer
        open={view.open && total > 0}
        index={view.index}
        photos={photos}
        mine={mine}
        name={name}
        onIndex={(index) => setView({ open: true, index })}
        onClose={() => setView((held) => ({ ...held, open: false }))}
        onReturnFocus={returnFocus}
      />
    </div>
  )
}
