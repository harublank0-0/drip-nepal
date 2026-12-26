import { useRef, useState, type KeyboardEvent } from 'react'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'
import { MediaPlate } from '~/components/catalog/media_plate'

/*
 * The product page's images (docs/08 §4.3 `ProductGallery`, §9; R1-S part
 * 3d-ii; redesign stage 1). One large image on the 4:5 `MediaPlate`, shown
 * whole (`contain`), and with more than one a toolbar of thumbnail buttons
 * named by their alt text: a row under the photo, a column beside it from
 * `lg`. Left and Right, Up and Down (Home, End) move between them, Enter,
 * Space or a click shows the image. No swipe is needed and nothing moves by
 * itself (SC 2.5.7). The shown thumbnail is marked by a foreground ring on its
 * edge and focus by an outline 2 px outside it, so a focused shown thumbnail still shows focus
 * (SC 2.4.7). The plate keeps its 4:5 box, so the page does not shift as it
 * loads, and the main photo is the page's one high-priority image. From `lg`,
 * and from `md` on a window at least 50rem tall (one shorter, a phone on its
 * side, could not show the pinned photo and its thumbnails whole), the gallery
 * stays in view beside the long buy column. Without a public
 * image store (the tests, a local server) the plate is empty.
 */
export type GalleryImage = { alt: string; src: string; srcset: string; color: string | null }

// The image sizes of 08 §10.4's table: half the page from `md`, a fixed column from 1344 px.
const MAIN_SIZES = '(min-width: 1344px) 620px, (min-width: 768px) 50vw, 100vw'
const NO_IMAGE = { alt: '', src: '', srcset: '' }

// The first image of a colour, else the first image.
const firstOf = (media: GalleryImage[], color: string | null) =>
  Math.max(color === null ? 0 : media.findIndex((image) => image.color === color), 0)

export function ProductGallery({
  media,
  color = null,
  className,
}: {
  media: GalleryImage[]
  // The chosen colour: the gallery shows its first image when it changes (08 §11.2).
  color?: string | null
  className?: string
}) {
  const [shown, setShown] = useState(() => firstOf(media, color))
  const [focus, setFocus] = useState(() => firstOf(media, color))
  const [colorSeen, setColorSeen] = useState(color)
  if (color !== colorSeen) {
    setColorSeen(color)
    if (color !== null && media.some((image) => image.color === color)) {
      setShown(firstOf(media, color))
      setFocus(firstOf(media, color))
    }
  }
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const current = media[Math.min(shown, media.length - 1)]

  function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
    const last = media.length - 1
    const next =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? Math.min(focus + 1, last)
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? Math.max(focus - 1, 0)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : null
    if (next === null) return
    event.preventDefault()
    setFocus(next)
    buttons.current[next]?.focus()
  }

  return (
    <div
      className={cn(
        'flex min-w-0 flex-col gap-3 md:top-[calc(var(--header-h)+1.5rem)] md:self-start lg:sticky lg:flex-row-reverse lg:items-start [@media(min-width:48rem)_and_(min-height:50rem)]:sticky',
        className
      )}
    >
      <MediaPlate
        image={current ?? NO_IMAGE}
        sizes={MAIN_SIZES}
        fit="contain"
        priority
        emptyLabel={
          current ? (
            <span className="sr-only">{current.alt}</span>
          ) : (
            t('storefront.product.no_image')
          )
        }
        // Edge to edge on a phone (the layout's 16 px gutters), on the page's grid from `md`.
        className="-mx-4 rounded-none md:mx-0 md:rounded-xl lg:flex-1"
      />
      {media.length > 1 ? (
        <div
          role="toolbar"
          aria-label={t('storefront.product.images')}
          className="flex gap-2 overflow-x-auto p-1.5 lg:max-h-svh lg:w-20 lg:shrink-0 lg:flex-col lg:overflow-x-hidden lg:overflow-y-auto"
          onKeyDown={moveFocus}
        >
          {media.map((image, index) => (
            <button
              key={`${image.src}-${index}`}
              ref={(element) => {
                buttons.current[index] = element
              }}
              type="button"
              tabIndex={index === focus ? 0 : -1}
              aria-pressed={index === shown}
              aria-label={image.alt}
              className="bg-surface-media aria-pressed:ring-foreground focus-visible:outline-ring aspect-[4/5] w-14 shrink-0 overflow-hidden rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 aria-pressed:ring-2 lg:w-full"
              onFocus={() => setFocus(index)}
              onClick={() => setShown(index)}
            >
              {image.src ? (
                <img
                  src={image.src}
                  srcSet={image.srcset}
                  sizes="80px"
                  loading="lazy"
                  alt=""
                  className="size-full object-cover"
                />
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
