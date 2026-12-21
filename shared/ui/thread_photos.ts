/*
 * The rules of the photos in the thread, in the full view and in the lists that need no browser
 * (docs/08 §3.1 "Photos in chat" "In the thread", "Full size", "In the lists"; §4.3 `MessagePhotos`,
 * `PhotoViewer`, `InboxList`; docs/09 §13.12 rule 11; chat part C5; T-UI-079). The code that draws
 * them (`inertia/components/chat/message_photos.tsx`, `photo_viewer.tsx`, `message_list.tsx` and
 * the two lists) only does what these say.
 *
 * This file imports nothing: the Messages pages, which draw only `previewOf`, load none of the
 * thread's code with it (docs/09 §13.12 rule 9, T-UI-012).
 *
 * `photo_count` is how many photos a message was sent with and `photos` those still there, so the
 * two differ by the photos removed by hand and those no longer ready (docs/06 §13.8 "In the
 * answers"). What the grid and the full view count is `photos.length`; what is only said in words,
 * the writer line and the line under the grid, is counted from `photo_count`.
 */

// How a message's photos sit: one alone keeps its own shape, 2 and 4 are in 2 columns, 3 and 5 in 3.
export type PhotoLayout = 'single' | 'grid2' | 'grid3'

/*
 * The layout of `count` photos still listed (`photos.length`), or null when there are none to
 * draw. A message holds at most 5 (`CHAT_PHOTO_LIMITS.perMessage`); a larger number gets the
 * 3 columns too, rather than a layout that is not there.
 */
export function photoLayout(count: number): PhotoLayout | null {
  if (!Number.isInteger(count) || count < 1) return null
  if (count === 1) return 'single'
  return count === 2 || count === 4 ? 'grid2' : 'grid3'
}

/*
 * How many of a message's photos are gone from it: `photo_count` minus `photos.length`, never
 * below 0. It counts those removed by hand and those no longer ready, which the answer does not
 * tell apart; it is 0 for a message that has all of them, and for an item card.
 */
export function removedCount(message: { photo_count: number; photos: readonly unknown[] }): number {
  return Math.max(0, message.photo_count - message.photos.length)
}

// Whether a message has a text, and so a bubble: a message of photos alone has a null `body`.
export function hasText(message: { body: string | null }): boolean {
  return message.body !== null && message.body !== ''
}

// What a screen reader hears before a message: that somebody wrote, or that somebody sent photos.
export type WriterLine = { kind: 'text' } | { kind: 'photos'; count: number }

/*
 * The hidden line before a message (WCAG 1.3.1): "{name} wrote:" for a text, and for photos alone
 * "{name} sent a photo:" or "{name} sent {count} photos:", counted by `photo_count`, since the
 * photos that were sent are what the writer did, whatever is left of them.
 */
export function writerLine(message: { body: string | null; photo_count: number }): WriterLine {
  if (!hasText(message) && message.photo_count > 0) {
    return { kind: 'photos', count: message.photo_count }
  }
  return { kind: 'text' }
}

export type StepKey = 'ArrowLeft' | 'ArrowRight'

/*
 * The photo the full view shows after `key`, within the message's photos only: the Left and Right
 * keys move one place and stop at the ends, so nothing wraps. Any other key, or a view with
 * nothing to step to, leaves the index where it is; an index outside the photos is brought back
 * into them first.
 */
export function viewerStep(index: number, total: number, key: string): number {
  if (!Number.isInteger(total) || total < 1) return 0
  const here = Math.min(Math.max(Number.isInteger(index) ? index : 0, 0), total - 1)
  if (key === 'ArrowLeft') return Math.max(here - 1, 0)
  if (key === 'ArrowRight') return Math.min(here + 1, total - 1)
  return here
}

/*
 * Where the focus goes when the full view closes: the thumbnail that opened it, else the nearest
 * one still in the message (`shown[i]` is true while photo `i` is a button; one that did not load
 * is a box and is not), the earlier one when two are as near, else null, which sends the focus to the
 * message's text, or, for photos alone, to its first cell (docs/08 §3.1 "Full size").
 */
export function thumbnailToFocus(opened: number, shown: readonly boolean[]): number | null {
  if (shown.length === 0) return null
  const from = Math.min(Math.max(Number.isInteger(opened) ? opened : 0, 0), shown.length - 1)
  for (let distance = 0; distance < shown.length; distance += 1) {
    if (shown[from - distance]) return from - distance
    if (shown[from + distance]) return from + distance
  }
  return null
}

// What a list row shows for the last message: its first words, the photos alone, or nothing.
export type Preview = { kind: 'text'; text: string } | { kind: 'photos'; count: number } | null

/*
 * The line of a row in the customer's and the shop's lists (docs/08 §3.1 "In the lists"): the first
 * words when the last message has text, whatever it holds besides; "Photo" or "{count} photos" for
 * photos alone, which is a null `last_message_preview` with a `last_message_photo_count` above 0;
 * and nothing otherwise.
 */
export function previewOf(row: {
  last_message_preview: string | null
  last_message_photo_count: number
}): Preview {
  const text = row.last_message_preview
  if (text !== null && text !== '') return { kind: 'text', text }
  if (row.last_message_photo_count > 0) {
    return { kind: 'photos', count: row.last_message_photo_count }
  }
  return null
}
