import { useState } from 'react'
import { cn } from '~/lib/utils'

/*
 * The small photo of an order's line, or of its first line in a list (docs/08 §4.3): the one kept
 * with the order. Decoration: the title beside it names the product. A line without a photo, or one
 * whose photo is gone, keeps the plain plate, so rows stay in line. `className` gives the width.
 */
export function LinePhoto({
  photo,
  className,
}: {
  photo: { src: string; srcset: string } | null
  className: string
}) {
  const [failed, setFailed] = useState(false)
  const box = cn('bg-surface-media aspect-4/5 shrink-0 rounded-sm object-cover', className)
  if (photo === null || failed) return <div className={box} />
  return (
    <img
      loading="lazy"
      src={photo.src}
      srcSet={photo.srcset || undefined}
      sizes="48px"
      alt=""
      className={box}
      onError={() => setFailed(true)}
    />
  )
}
