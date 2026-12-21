import {
  refusalAfter,
  refusalBefore,
  shrinkPlan,
  type ShrinkFailure,
  type ShrunkBlob,
} from '@shared/ui/photo_shrink'

/*
 * `shrinkPhoto` (docs/08 §3.1 "Photos in chat", "Made smaller first"; docs/09 §13.12 rule 15; chat
 * part C5): a chosen file drawn again on a canvas, as a JPEG of at most 1,600 px on its long side,
 * on white. Every photo goes through it, a small one too, so no file leaves the device with its
 * location or the rest of its EXIF, and an original is never uploaded instead of it. What is drawn
 * and what is refused is `shared/ui/photo_shrink.ts` (T-UI-077); this file is the canvas half, a
 * browser check. It uses the page's canvas only, no Web Worker and no `OffscreenCanvas`, and no
 * image library. Browser globals are touched only inside its functions (docs/09 §13.1).
 */
export type ShrunkPhoto = { ok: true; blob: ShrunkBlob; width: number; height: number }

export type ShrinkResult = ShrunkPhoto | { ok: false; reason: ShrinkFailure }

// A photo that is open, at its upright size, and how to let go of it.
type Decoded = { source: CanvasImageSource; width: number; height: number; release: () => void }

/*
 * The browser turns the photo upright as it opens it (`from-image` is Chrome 112, Firefox 111 and
 * Safari 16, where docs/09 §13.12 rule 15 has its source). No JavaScript reads the EXIF. Null when
 * it cannot (an engine without it, HEIC, a damaged file, no memory).
 */
async function openAsBitmap(file: Blob): Promise<Decoded | null> {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      release: () => bitmap.close(),
    }
  } catch {
    return null
  }
}

// The way back for an engine whose `createImageBitmap` throws: an `<img>`, which is upright as it decodes.
async function openAsImage(file: Blob): Promise<Decoded | null> {
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      // The address goes as soon as the photo is drawn.
      release: () => URL.revokeObjectURL(url),
    }
  } catch {
    URL.revokeObjectURL(url)
    return null
  }
}

function encode(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality))
}

export async function shrinkPhoto(file: File): Promise<ShrinkResult> {
  const refused = refusalBefore({ type: file.type, size: file.size })
  if (refused !== null) return { ok: false, reason: refused }
  const decoded = (await openAsBitmap(file)) ?? (await openAsImage(file))
  if (decoded === null) return { ok: false, reason: 'cannot_open' }
  const canvas = document.createElement('canvas')
  try {
    const plan = shrinkPlan({ width: decoded.width, height: decoded.height, type: file.type })
    canvas.width = plan.width
    canvas.height = plan.height
    const context = canvas.getContext('2d')
    if (context === null) return { ok: false, reason: 'cannot_open' }
    context.fillStyle = plan.background
    context.fillRect(0, 0, plan.width, plan.height)
    context.imageSmoothingQuality = 'high'
    context.drawImage(decoded.source, 0, 0, plan.width, plan.height)
    const blob = await encode(canvas, plan.type, plan.quality)
    if (blob === null) return { ok: false, reason: 'cannot_open' }
    const tooLarge = refusalAfter({ size: blob.size })
    if (tooLarge !== null) return { ok: false, reason: tooLarge }
    // The one place that makes a `ShrunkBlob`: the photo drawn again here, never the chosen file.
    return { ok: true, blob: blob as ShrunkBlob, width: plan.width, height: plan.height }
  } catch {
    // Drawing can run out of memory on a small phone.
    return { ok: false, reason: 'cannot_open' }
  } finally {
    decoded.release()
    // A canvas of zero size lets its memory go at once, which matters for the next photo.
    canvas.width = 0
    canvas.height = 0
  }
}
