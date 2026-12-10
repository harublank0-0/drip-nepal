import type { ReactNode } from 'react'
import { cn } from '~/lib/utils'

export type PlateImage = { alt: string; src: string; srcset: string }

/*
 * The plate every product photo sits on (docs/08 §1.1, §5.2, §10.4; the
 * cards use it now, the gallery joins with the product page): a 4:5
 * portrait box on the `--surface-media` colour, in both themes, so photos
 * shot on white, on colour or on the street look like one catalogue and
 * nothing moves while an image loads (CLS, §10.4). Classes only, no inline
 * style (OD-52). `cover` fills the plate (the cards); `contain` shows the
 * whole garment (the gallery). Nothing is drawn over the photo. Without a
 * photo the plate says so in text (`emptyLabel`, a string or, for a photo
 * whose file is not served, a screen-reader-only alt) instead of leaving a gap.
 * `priority` is for the one image of a page that is the LCP element
 * (`fetchpriority="high"`, eager); `loading` is `eager` for the first row.
 */
export function MediaPlate({
  image,
  sizes,
  fit = 'cover',
  loading = 'lazy',
  priority = false,
  emptyLabel,
  className,
  imageClassName,
}: {
  image: PlateImage
  sizes: string
  fit?: 'cover' | 'contain'
  loading?: 'eager' | 'lazy'
  priority?: boolean
  emptyLabel?: ReactNode
  className?: string
  // On the photo only (a sold-out card greys it; the "no image" text keeps its contrast).
  imageClassName?: string
}) {
  return (
    <div
      className={cn('bg-surface-media relative aspect-[4/5] overflow-hidden rounded-sm', className)}
    >
      {image.src ? (
        <img
          src={image.src}
          srcSet={image.srcset}
          sizes={sizes}
          alt={image.alt}
          loading={priority ? 'eager' : loading}
          fetchPriority={priority ? 'high' : undefined}
          decoding="async"
          className={cn(
            'h-full w-full',
            fit === 'cover' ? 'object-cover' : 'object-contain',
            imageClassName
          )}
        />
      ) : emptyLabel ? (
        <div className="text-muted-foreground flex h-full items-center justify-center p-4 text-center text-sm">
          {emptyLabel}
        </div>
      ) : null}
    </div>
  )
}
