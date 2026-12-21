import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { CHAT_PHOTO_LIMITS } from '#shared/constants/limits'
import { createTranslator, type Catalog } from '#shared/i18n/translator'
import { writerOf, type ChatMessage } from '#shared/ui/chat_thread'
import {
  hasText,
  photoLayout,
  previewOf,
  removedCount,
  thumbnailToFocus,
  viewerStep,
  writerLine,
} from '#shared/ui/thread_photos'

/*
 * T-UI-079 (docs/08 §3.1 "Photos in chat" "In the thread", "Full size", "In the lists", §4.3
 * `MessagePhotos`, `PhotoViewer`, `InboxList`; docs/09 §13.12 rule 11; chat part C5): the photos of
 * the thread with no browser. The layout by count, what the line under the grid counts, the hidden
 * writer line of photos alone, the full view's steps, where the focus goes when it closes, and the
 * line of a list row, each with the words the catalog gives it. The components that draw them, and
 * what their sources must and must not say, are `tests/functional/messaging/chat_photo_thread.spec.ts`;
 * the focus, the sizes and the scroll are browser checks.
 */

const chat = JSON.parse(
  readFileSync(join(process.cwd(), 'resources', 'lang', 'en', 'chat.json'), 'utf8')
) as Catalog
const t = createTranslator({ chat })

const photo = (id: string) => ({
  id,
  width: 1200,
  height: 900,
  thumb_url: `/api/v1/conversations/c/photos/${id}/thumb`,
  full_url: `/api/v1/conversations/c/photos/${id}/full`,
})

// A message of the thread with `sent` photos sent and `left` of them still listed.
function message(body: string | null, sent: number, left = sent): ChatMessage {
  return {
    id: 'm',
    side: 'customer',
    kind: 'message',
    body,
    item: null,
    photo_count: sent,
    photos: Array.from({ length: left }, (_, index) => photo(`p${index}`)),
    created_at: '2026-12-21T04:00:00.000Z',
  }
}

const names = { mine: t('chat.thread.you'), theirs: 'Sita' }

test.group('T-UI-079 the layout of a message’s photos', () => {
  test('T-UI-079 one photo is alone, 2 and 4 sit in 2 columns, 3 and 5 in 3, and none has no layout', ({
    assert,
  }) => {
    assert.deepEqual(
      [1, 2, 3, 4, 5].map(photoLayout),
      ['single', 'grid2', 'grid3', 'grid2', 'grid3'],
      'the layouts for 1 to 5'
    )
    // The room of a message is 5 (`CHAT_PHOTO_LIMITS`); the table above is all of it.
    assert.equal(CHAT_PHOTO_LIMITS.perMessage, 5)
    assert.isNull(photoLayout(0))
    assert.isNull(photoLayout(-1))
    assert.isNull(photoLayout(1.5))
    assert.isNull(photoLayout(Number.NaN))
  })
})

test.group('T-UI-079 the photos that are gone', () => {
  test('T-UI-079 the line under the grid counts photo_count minus photos.length, and there is none when they match', ({
    assert,
  }) => {
    assert.equal(removedCount(message('Hello', 3, 3)), 0)
    assert.equal(removedCount(message('Hello', 3, 2)), 1)
    assert.equal(removedCount(message(null, 5, 1)), 4)
    assert.equal(removedCount(message(null, 2, 0)), 2)
    // An item card, and a message of text alone, hold none.
    assert.equal(removedCount(message('Hello', 0)), 0)
    // More listed than sent cannot happen; it is never a negative count of removed photos.
    assert.equal(removedCount({ photo_count: 1, photos: [photo('a'), photo('b')] }), 0)
  })

  test('T-UI-079 the line is one line in the words for one and for more, and a photo that is gone gets no tile', ({
    assert,
  }) => {
    assert.equal(
      t('chat.thread.photos_removed', { count: removedCount(message(null, 3, 2)) }),
      'A photo was removed.'
    )
    assert.equal(
      t('chat.thread.photos_removed', { count: removedCount(message(null, 5, 2)) }),
      '3 photos were removed.'
    )
    // The tiles, the grid and the viewer count the photos still listed, never the ones sent.
    const gone = message('Look', 4, 2)
    assert.lengthOf(gone.photos, 2)
    assert.equal(photoLayout(gone.photos.length), 'grid2')
    assert.equal(
      t('chat.thread.open_photo', { n: 2, total: gone.photos.length }),
      'Open photo 2 of 2'
    )
    assert.equal(
      t('chat.viewer.title', { n: 1, total: gone.photos.length }),
      'Photo 1 of 2',
      'the viewer’s counter'
    )
    // One left is "alone", whatever was sent: its button is not "1 of 3".
    assert.equal(photoLayout(message('Look', 3, 1).photos.length), 'single')
    assert.equal(t('chat.thread.open_photo_one'), 'Open the photo')
  })
})

test.group('T-UI-079 the hidden writer line', () => {
  test('T-UI-079 a message of photos alone says that photos were sent, counted by photo_count, and a text says that it was written', ({
    assert,
  }) => {
    const line = (text: ChatMessage, side: 'customer' | 'shop' = 'customer') => {
      const found = writerLine(text)
      const name = writerOf(side, 'customer', names)
      return found.kind === 'photos'
        ? t('chat.thread.writer_photos', { name, count: found.count })
        : t('chat.thread.writer', { name })
    }
    // The reader's own messages ("You").
    assert.equal(line(message(null, 1)), 'You sent a photo:')
    assert.equal(line(message(null, 3)), 'You sent 3 photos:')
    assert.equal(line(message('Hello', 2)), 'You wrote:')
    assert.equal(line(message('Hello', 0)), 'You wrote:')
    // The other side's.
    assert.equal(line(message(null, 1), 'shop'), 'Sita sent a photo:')
    assert.equal(line(message(null, 4), 'shop'), 'Sita sent 4 photos:')
    assert.equal(line(message('Hello', 1), 'shop'), 'Sita wrote:')
  })

  test('T-UI-079 the count is the photos sent, whatever is left of them', ({ assert }) => {
    assert.deepEqual(writerLine(message(null, 3, 1)), { kind: 'photos', count: 3 })
    assert.deepEqual(writerLine(message(null, 2, 0)), { kind: 'photos', count: 2 })
    // A text with photos is a text: its photos come before its bubble, and its line is "wrote".
    assert.deepEqual(writerLine(message('Hello', 3)), { kind: 'text' })
    // An empty body is no text either, so a bubble is drawn for neither.
    assert.isFalse(hasText({ body: null }))
    assert.isFalse(hasText({ body: '' }))
    assert.isTrue(hasText({ body: 'Hello' }))
    assert.deepEqual(writerLine({ body: '', photo_count: 2 }), { kind: 'photos', count: 2 })
    // Nothing sent and no text is not photos.
    assert.deepEqual(writerLine({ body: null, photo_count: 0 }), { kind: 'text' })
  })
})

test.group('T-UI-079 the full view’s steps', () => {
  test('T-UI-079 Right and Left move one photo within the message and stop at its ends: nothing wraps', ({
    assert,
  }) => {
    assert.equal(viewerStep(0, 3, 'ArrowRight'), 1)
    assert.equal(viewerStep(1, 3, 'ArrowRight'), 2)
    assert.equal(viewerStep(2, 3, 'ArrowRight'), 2, 'no wrap past the last photo')
    assert.equal(viewerStep(2, 3, 'ArrowLeft'), 1)
    assert.equal(viewerStep(1, 3, 'ArrowLeft'), 0)
    assert.equal(viewerStep(0, 3, 'ArrowLeft'), 0, 'no wrap before the first photo')
  })

  test('T-UI-079 one photo has nowhere to go, another key moves nothing, and an index outside the photos is brought back into them', ({
    assert,
  }) => {
    assert.equal(viewerStep(0, 1, 'ArrowLeft'), 0)
    assert.equal(viewerStep(0, 1, 'ArrowRight'), 0)
    for (const key of ['ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter', ' ', 'Tab', '']) {
      assert.equal(viewerStep(1, 3, key), 1, key)
    }
    // A read took photos away while the view was open: the index follows them, and it never goes below 0.
    assert.equal(viewerStep(4, 2, ''), 1)
    assert.equal(viewerStep(4, 2, 'ArrowRight'), 1)
    assert.equal(viewerStep(4, 2, 'ArrowLeft'), 0)
    assert.equal(viewerStep(-3, 2, ''), 0)
    assert.equal(viewerStep(Number.NaN, 2, 'ArrowRight'), 1)
    // Nothing listed: there is no photo to step to.
    assert.equal(viewerStep(0, 0, 'ArrowRight'), 0)
  })

  test('T-UI-079 the step is the same photo as the buttons say: "Previous photo" and "Next photo" are disabled where a key would not move', ({
    assert,
  }) => {
    // The viewer asks `viewerStep` for both keys and disables the button whose answer is where it is.
    const ends = (index: number, total: number) => ({
      previousDisabled: viewerStep(index, total, 'ArrowLeft') === index,
      nextDisabled: viewerStep(index, total, 'ArrowRight') === index,
    })
    assert.deepEqual(ends(0, 3), { previousDisabled: true, nextDisabled: false })
    assert.deepEqual(ends(1, 3), { previousDisabled: false, nextDisabled: false })
    assert.deepEqual(ends(2, 3), { previousDisabled: false, nextDisabled: true })
    assert.equal(t('chat.viewer.previous'), 'Previous photo')
    assert.equal(t('chat.viewer.next'), 'Next photo')
    assert.equal(t('chat.viewer.close'), 'Close photo')
  })

  test('T-UI-079 the counter and the alt say which photo and whose', ({ assert }) => {
    assert.equal(t('chat.viewer.title', { n: 2, total: 3 }), 'Photo 2 of 3')
    assert.equal(t('chat.viewer.alt_mine', { n: 2, total: 3 }), 'Photo 2 of 3 you sent')
    assert.equal(
      t('chat.viewer.alt_theirs', { n: 2, total: 3, name: 'Sita' }),
      'Photo 2 of 3 from Sita'
    )
    assert.equal(t('chat.viewer.loading'), 'Loading photo…')
    assert.equal(t('chat.viewer.missing'), "This photo can't be shown.")
    assert.equal(t('chat.thread.photo_missing'), 'Photo not available')
  })
})

test.group('T-UI-079 where the focus goes when the full view closes', () => {
  test('T-UI-079 the thumbnail that opened it, when it is still a button', ({ assert }) => {
    assert.equal(thumbnailToFocus(0, [true, true, true]), 0)
    assert.equal(thumbnailToFocus(2, [true, true, true]), 2)
  })

  test('T-UI-079 else the nearest one left, the earlier of two that are as near, else none', ({
    assert,
  }) => {
    // The photo that opened it did not load: the one beside it takes the focus.
    assert.equal(thumbnailToFocus(1, [true, false, true]), 0, 'a tie goes to the earlier')
    assert.equal(thumbnailToFocus(1, [false, false, true]), 2)
    assert.equal(thumbnailToFocus(3, [true, false, false, false, true]), 4, 'nearer wins')
    assert.equal(thumbnailToFocus(0, [false, false, true]), 2)
    assert.equal(thumbnailToFocus(2, [true, false, false]), 0)
    // None is left: the message's text, or for photos alone its first cell, takes it (the caller).
    assert.isNull(thumbnailToFocus(1, [false, false, false]))
    assert.isNull(thumbnailToFocus(0, []))
  })

  test('T-UI-079 an opener that is no longer among the photos is placed inside them first', ({
    assert,
  }) => {
    assert.equal(thumbnailToFocus(7, [true, false, true]), 2)
    assert.equal(thumbnailToFocus(-2, [false, true]), 1)
    assert.equal(thumbnailToFocus(Number.NaN, [true, true]), 0)
  })
})

test.group('T-UI-079 the line of a list row', () => {
  const row = (preview: string | null, photos: number) => ({
    last_message_preview: preview,
    last_message_photo_count: photos,
  })
  // What a row shows, as a person reads it.
  const shown = (value: ReturnType<typeof row>) => {
    const found = previewOf(value)
    if (found === null) return null
    return found.kind === 'photos' ? t('chat.list.photos', { count: found.count }) : found.text
  }

  test('T-UI-079 a null preview with photos shows "Photo" or "{count} photos", and the text alone shows the text as before', ({
    assert,
  }) => {
    assert.equal(shown(row(null, 1)), 'Photo')
    assert.equal(shown(row(null, 2)), '2 photos')
    assert.equal(shown(row(null, 5)), '5 photos')
    assert.equal(shown(row('Is M true to size?', 0)), 'Is M true to size?')
    assert.deepEqual(previewOf(row(null, 2)), { kind: 'photos', count: 2 })
    assert.deepEqual(previewOf(row('Is M true to size?', 0)), {
      kind: 'text',
      text: 'Is M true to size?',
    })
  })

  test('T-UI-079 a preview with text shows the text alone, whatever else the message holds, and no preview and no photos shows nothing', ({
    assert,
  }) => {
    assert.deepEqual(previewOf(row('Look at these', 3)), { kind: 'text', text: 'Look at these' })
    assert.equal(shown(row('Look at these', 3)), 'Look at these')
    assert.isNull(previewOf(row(null, 0)))
    assert.isNull(previewOf(row('', 0)))
    // An empty preview is no text: the photos, if there are any, are what the row says.
    assert.deepEqual(previewOf(row('', 2)), { kind: 'photos', count: 2 })
  })
})
