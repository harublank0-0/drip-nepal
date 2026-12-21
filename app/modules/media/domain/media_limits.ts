/*
 * The upload limits of docs/06 §9.2 and ADR-0013 (01 AC-FR-MED-001-1,
 * A-31): an image of at most 10 MB, JPEG, PNG or WebP (PDF only for a KYC
 * document, not built in R1-S), uploaded through a presigned URL valid for
 * 10 minutes. `media_assets_bytes_check` and `media_assets_mime_check` are
 * the database's half.
 */
import type { ChatPhotoSize } from '#modules/media/domain/media_keys'
import { CHAT_PHOTO_LIMITS, MEDIA_UPLOAD_LIMITS } from '#shared/constants/limits'

// Shared with the editor's uploader (shared/constants/limits.ts; R1-S part 2g-ii).
export const MEDIA_MAX_BYTES = MEDIA_UPLOAD_LIMITS.maxBytes

export const UPLOAD_URL_SECONDS = 600

export const IMAGE_MIME_TYPES = MEDIA_UPLOAD_LIMITS.imageTypes
export type ImageMimeType = (typeof IMAGE_MIME_TYPES)[number]

/*
 * What the worker accepts and writes (01 AC-FR-MED-001-2, ADR-0013 decision
 * 3, 03 §7.5): at most 40 megapixels, and at most 12 megapixels for an
 * interlaced image [Assumption, ADR-0013], since decoding one costs more
 * memory; WebP derivatives at these widths [Assumption, 01], never wider
 * than the image, so an image narrower than the smallest width gets one
 * derivative at its own width. Derivatives are immutable (content-addressed
 * keys), so they are cached for a year (ADR-0013 decision 4).
 */
export const MAX_IMAGE_PIXELS = 40_000_000
export const MAX_INTERLACED_PIXELS = 12_000_000
export const DERIVED_WIDTHS = [320, 480, 640, 800, 1024, 1280, 1600] as const
export const DERIVED_CACHE_CONTROL = 'public, max-age=31536000, immutable'

// The widths to write for an image `width` pixels wide (as displayed).
export function derivedWidthsFor(width: number): number[] {
  const widths = DERIVED_WIDTHS.filter((candidate) => candidate <= width)
  return widths.length > 0 ? widths : [width]
}

// The square, in pixels, that each copy of a chat photo fits in [Assumption A-74] (chat part C5).
export const CHAT_PHOTO_SIDES: Record<ChatPhotoSize, number> = {
  thumb: CHAT_PHOTO_LIMITS.thumbSide,
  full: CHAT_PHOTO_LIMITS.longSide,
}

/*
 * The most that `readChatPhoto` reads of one stored copy: 8 MiB, below the 10 MB
 * an upload may be. A copy is a WebP of at most 1,600 × 1,600 pixels at quality
 * 82, and the codec keeps an alpha channel, which WebP stores without loss. The
 * largest copy measured for an upload of at most 10 MB, a picture of noise with
 * four channels, is about 4.4 MB (a three-channel one is about 1.8 MB), so this
 * leaves clear headroom above it. The unit test of T-MED-008 writes that worst
 * case through the codec and keeps it under this, so the limit never cuts a copy
 * that the worker wrote.
 */
export const CHAT_PHOTO_COPY_MAX_BYTES = 8 * 1024 * 1024

/*
 * How long a chat photo that no message holds stays [Assumption A-74]
 * (docs/04a §7.13 "Chat photos"). It can be sent for `UNUSED_PHOTO_HOURS` after
 * its upload began (`delete_after`), and `media.cleanup_abandoned` takes it
 * `CLEANUP_MARGIN_HOURS` after that. The margin is what keeps a send and the
 * clean-up apart: a send decides and commits within seconds, so by the time the
 * clean-up looks at a photo no send can still be taking it.
 */
export const UNUSED_PHOTO_HOURS = 24
export const CLEANUP_MARGIN_HOURS = 1
