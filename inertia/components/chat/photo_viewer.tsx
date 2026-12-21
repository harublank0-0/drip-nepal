import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent } from 'react'
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from 'lucide-react'
import type { BackHold } from '@shared/ui/back_guard'
import type { MessagePhoto } from '@shared/ui/chat_thread'
import { viewerStep } from '@shared/ui/thread_photos'
import { backGuard } from '~/lib/back_guard'
import { t } from '~/lib/chat_text'
import { cn } from '~/lib/utils'
import { Button } from '~/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogTitle } from '~/components/ui/dialog'

/*
 * One photo full size, opened from a thumbnail of the thread (docs/08 §3.1 "Photos in chat" "Full
 * size", §4.3 `PhotoViewer`, §6.4, §9.1; docs/09 §13.12 rules 9, 10 and 15; chat part C5; T-UI-079).
 * It is in the chat window's chunk and on the seller's Messages page, never in the launcher's.
 *
 * - A modal `dialog`, full screen below `md` and a centred panel from `md`: focus is trapped, and
 *   Escape closes it and not the chat window under it, since both are layers of one stack and only
 *   the top one hears the key. Its heading is the visible counter "Photo {n} of {total}", where
 *   `{total}` is the photos still listed (`photos.length`) and the counter is read out when a step
 *   changes it.
 * - The picture is the large copy (`full_url`) with its `width` and `height`, fitted to the plate
 *   behind it (`object-contain`), whose size does not depend on the picture, so nothing moves while it
 *   loads. Its alt says whose it is: "Photo {n} of {total} you sent" or "... from {name}". While it
 *   loads the plate says "Loading photo…" to a screen reader; one that does not load says "This
 *   photo can't be shown." and is not asked for again.
 * - "Previous photo" and "Next photo" show only for two photos or more, and so do the Left and Right
 *   keys: they move within this message's photos and stop at its ends, where the button is
 *   `aria-disabled` and keeps the focus (`viewerStep`). Each button and "Close photo" is a 36 px
 *   control with a 44 px hit area, and no two hit areas touch (§6.4).
 * - Back. It asks the back guard to hold Back while it is open. On the seller's page nothing else
 *   does, so Back closes the viewer only. In the chat window the window holds the one entry
 *   (rule 10), `hold` answers null, and Back closes the window with the viewer: a known limit, which
 *   the launcher's kept text and ready photos make cheap. Closing by the button or Escape drops
 *   the entry it holds, and then closes.
 * - When it has closed, `onReturnFocus` puts the focus back (the thumbnail that opened it, else
 *   the nearest one, else the message's text), which the caller knows and this does not.
 *
 * No swipe, zoom or download. The addresses are those of the answer, used as they are, and none is
 * logged or kept.
 */
const STEP =
  'relative size-9 shrink-0 rounded-full after:absolute after:-inset-1 after:content-[""] aria-disabled:opacity-50'

export function PhotoViewer({
  open,
  index,
  photos,
  mine,
  name,
  onIndex,
  onClose,
  onReturnFocus,
}: {
  open: boolean
  // The photo shown, of the message's photos still listed.
  index: number
  photos: readonly MessagePhoto[]
  // Whether the reader sent them, and the writer's name otherwise: the picture's alt.
  mine: boolean
  name: string
  onIndex: (index: number) => void
  onClose: () => void
  onReturnFocus: () => void
}) {
  const hold = useRef<BackHold | null>(null)
  const closeByBack = useEffectEvent(() => onClose())

  // Back is held while it is open; the entry is dropped when it closes, or the page goes away.
  useEffect(() => {
    if (!open) return
    const held = backGuard.hold(() => closeByBack())
    hold.current = held
    return () => {
      hold.current = null
      held?.abandon()
    }
  }, [open])

  const total = photos.length
  // No key: the index only brought back into the photos, which a read may have made fewer.
  const at = viewerStep(index, total, '')
  const photo = photos[at]
  if (photo === undefined) return null
  const previous = viewerStep(at, total, 'ArrowLeft')
  const next = viewerStep(at, total, 'ArrowRight')
  const n = at + 1

  // Escape, the button and a press outside ask to close: the held entry is dropped first, so Back
  // never finds it later; without one (the window holds Back) it closes at once.
  function change(wanted: boolean) {
    if (wanted) return
    const held = hold.current
    if (held === null) onClose()
    else held.release(onClose)
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const to = viewerStep(at, total, event.key)
    if (to !== at) onIndex(to)
  }

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        onKeyDown={onKeyDown}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          onReturnFocus()
        }}
        className={cn(
          'top-0 left-0 flex h-dvh w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-3 rounded-none p-3 ring-0 sm:max-w-none',
          'md:top-1/2 md:left-1/2 md:h-[90dvh] md:w-[min(92vw,56rem)] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-xl md:ring-1'
        )}
      >
        <div className="flex min-h-11 shrink-0 items-center justify-between gap-2">
          <DialogTitle aria-live="polite" aria-atomic="true" className="text-base font-semibold">
            {t('chat.viewer.title', { n, total })}
          </DialogTitle>
          <DialogClose asChild>
            <Button type="button" variant="outline" size="icon-lg" className={STEP}>
              <XIcon aria-hidden="true" />
              <span className="sr-only">{t('chat.viewer.close')}</span>
            </Button>
          </DialogClose>
        </div>
        <FullPicture
          key={photo.id}
          photo={photo}
          alt={
            mine
              ? t('chat.viewer.alt_mine', { n, total })
              : t('chat.viewer.alt_theirs', { n, total, name })
          }
        />
        {total > 1 ? (
          <div className="flex shrink-0 items-center justify-center gap-4">
            <Button
              type="button"
              variant="outline"
              size="icon-lg"
              aria-disabled={previous === at}
              onClick={() => {
                if (previous !== at) onIndex(previous)
              }}
              className={STEP}
            >
              <ChevronLeftIcon aria-hidden="true" />
              <span className="sr-only">{t('chat.viewer.previous')}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="icon-lg"
              aria-disabled={next === at}
              onClick={() => {
                if (next !== at) onIndex(next)
              }}
              className={STEP}
            >
              <ChevronRightIcon aria-hidden="true" />
              <span className="sr-only">{t('chat.viewer.next')}</span>
            </Button>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

/*
 * The picture on its plate. The plate fills the space the panel leaves, whatever the photo, so its
 * box is the same before and after the picture loads. The picture has its own state, and a photo
 * that is stepped to starts again (the caller's `key`).
 */
function FullPicture({ photo, alt }: { photo: MessagePhoto; alt: string }) {
  const [state, setState] = useState<'loading' | 'loaded' | 'failed'>('loading')
  return (
    <div className="bg-surface-media relative min-h-0 flex-1 overflow-hidden rounded-lg">
      {state === 'failed' ? null : (
        <img
          src={photo.full_url}
          width={photo.width}
          height={photo.height}
          alt={alt}
          decoding="async"
          onLoad={() => setState('loaded')}
          onError={() => setState('failed')}
          className="absolute inset-0 size-full object-contain"
        />
      )}
      <p
        role="status"
        className={cn(
          state === 'failed'
            ? 'text-muted-foreground absolute inset-0 flex items-center justify-center p-6 text-center text-sm'
            : 'sr-only'
        )}
      >
        {state === 'failed'
          ? t('chat.viewer.missing')
          : state === 'loading'
            ? t('chat.viewer.loading')
            : null}
      </p>
    </div>
  )
}
