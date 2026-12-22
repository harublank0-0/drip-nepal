import { CHAT_PHOTO_LIMITS, MEDIA_UPLOAD_LIMITS, PHOTO_SHRINK } from '../constants/limits.js'

/*
 * The photo made smaller in the browser, the part that needs no browser (docs/08 §3.1 "Photos in
 * chat", "Made smaller first"; docs/09 §13.12 rules 11 and 15; chat part C5; T-UI-077): the size a
 * photo is drawn at, what is drawn, and which files are refused before and after. The canvas half,
 * `shrinkPhoto` of `inertia/lib/shrink_photo.ts`, only does what these say; it is a browser check
 * (the orientation, and no EXIF or GPS in the bytes that go up), not this test.
 */

// The two numbers of docs/00 A-76 are `PHOTO_SHRINK` of `shared/constants/limits.ts`, next to A-74's.
export const SHRINK_JPEG_QUALITY = PHOTO_SHRINK.jpegQuality
export const MAX_INPUT_BYTES = PHOTO_SHRINK.maxInputBytes

export type PhotoSize = { width: number; height: number }

/*
 * A photo that `shrinkPhoto` made smaller, as a type: a `Blob` that carries a mark no `File` has.
 * The photo state holds this and `putPhoto` takes this, so what goes to storage is only ever what
 * `shrinkPhoto` returned, on every path, the fallback decode and "Try again" included, and the
 * chosen `File` does not compile as a body (docs/09 §13.12 rule 15; `T-UI-078`). Only `shrinkPhoto`
 * makes one, and a test reads the sources for any other.
 */
export type ShrunkBlob = Blob & { readonly shrunk: true }

/*
 * The size a photo is drawn at: the aspect kept, the long side at most `longSide` and never
 * enlarged, each side a whole number and at least 1 px. The long side is set to `longSide`
 * itself, not worked out, so a rounding error can never leave it a pixel short; the short side is
 * rounded, and an extreme shape such as 4,000 × 1 keeps its 1 px.
 */
export function shrinkSize(
  size: PhotoSize,
  longSide: number = CHAT_PHOTO_LIMITS.longSide
): PhotoSize {
  const width = Math.max(1, Math.round(size.width))
  const height = Math.max(1, Math.round(size.height))
  const longest = Math.max(width, height)
  if (longest <= longSide) return { width, height }
  const scale = longSide / longest
  return {
    width: width === longest ? longSide : Math.max(1, Math.round(width * scale)),
    height: height === longest ? longSide : Math.max(1, Math.round(height * scale)),
  }
}

// What every photo is drawn as: a JPEG of the fixed quality, with transparent parts on white.
export const SHRINK_TYPE = 'image/jpeg'
export const SHRINK_BACKGROUND = '#ffffff'

export type ShrinkPlan = PhotoSize & {
  type: typeof SHRINK_TYPE
  quality: number
  background: string
}

/*
 * What to draw for a decoded photo (`source` is its upright size and, when known, its type). It
 * is the same for all of them: a photo that is small already is drawn again too, so no file leaves
 * the device with its location or the rest of its EXIF, and a PNG becomes a JPEG too (Safari's
 * canvas cannot make a WebP file, and the server makes its own copies). Keeping PNG for PNG would
 * be one branch here.
 */
export function shrinkPlan(source: PhotoSize & { type?: string }): ShrinkPlan {
  return {
    ...shrinkSize(source),
    type: SHRINK_TYPE,
    quality: SHRINK_JPEG_QUALITY,
    background: SHRINK_BACKGROUND,
  }
}

// Why a file is refused before it is made smaller or after: not a photo, or too large.
export type ShrinkRefusal = 'not_photo' | 'too_large'

// A refusal, or the browser could not open the file (`cannot_open`: HEIC in Chrome or Firefox, a damaged file).
export type ShrinkFailure = ShrinkRefusal | 'cannot_open'

/*
 * What is refused before the file is opened. A declared type that is set and is not an image is
 * `not_photo`; an empty type is tried, since some phones and desktops declare none. A file above
 * 50 MB is `too_large`, since opening it can close a phone's tab. A file that is both is not a
 * photo, so that is said first.
 */
export function refusalBefore(file: { type: string; size: number }): ShrinkRefusal | null {
  const type = file.type.trim().toLowerCase()
  if (type !== '' && !type.startsWith('image/')) return 'not_photo'
  if (file.size > MAX_INPUT_BYTES) return 'too_large'
  return null
}

// What is refused after the photo is made smaller: more than the 10 MB of every image upload (practically never).
export function refusalAfter(result: { size: number }): 'too_large' | null {
  return result.size > MEDIA_UPLOAD_LIMITS.maxBytes ? 'too_large' : null
}
