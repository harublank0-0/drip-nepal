import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import { CHAT_PHOTO_LAYOUT } from '#shared/constants/limits'

/*
 * What the sources of the photos in the thread, the full view and the lists say (docs/08 §3.1
 * "Photos in chat" "In the thread", "Full size", "In the lists", §4.3 `MessagePhotos`,
 * `PhotoViewer`, `MessageList`, `InboxList`, §6.4, §9.1, §10.4; docs/09 §13.12 rules 9, 10 and
 * 15; chat part C5): the rules are `tests/unit/ui/thread_photos.spec.ts` (T-UI-079) and the
 * Messages pages' own specs read the props and the guest's HTML, so this file reads what no render
 * here can show, as `messages_page.spec.ts` does, with the comments taken out of a source before
 * it is read. What the browser does with them (that nothing moves while a picture loads, the focus
 * after the full view closes, Escape closing the photo and not the window, the 44 px targets, the
 * announcements) is a browser check, in Chromium and WebKit at 320, 390 and 1280 px, and is not
 * claimed here.
 *
 * - T-UI-079: every `<img>` of the thread has its size as attributes, the thumbnail is lazy and the
 *   full view is not, nothing of chat points at a storage address and no address is built, logged
 *   or kept; the viewer is a `dialog` that holds Back through the back guard and gives the focus
 *   back where the rules say; the plural words are the ones of the catalog and `{total}` is
 *   `photos.length`; every place that shows `last_message_preview` also handles the photo count.
 * - T-UI-012: the launcher imports no photo module, the list of `/messages` imports only the pure
 *   list line, and the thread's photo modules are reached from the message list alone.
 * - T-A11Y-001: the controls of the full view are named, 36 px with a 44 px hit area that touches no
 *   other, and the pictures that a button names are `alt=""`. The axe pass itself is the browser's.
 */

const read = (path: string) => readFile(app.makePath(path), 'utf8')

// A source with its comments taken out, so a rule's words in a comment do not count as code.
const code = (source: string) =>
  source.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '')

const source = async (path: string) => code(await read(path))

// The files of `inertia/` under `folder` that end in `.tsx` or `.ts`, as paths from the root.
async function filesIn(folder: string): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(app.makePath(folder), { withFileTypes: true })) {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) found.push(...(await filesIn(path)))
    else if (/\.tsx?$/.test(entry.name)) found.push(path)
  }
  return found.sort()
}

/*
 * The opening tags of `<tag ...>` in a JSX source, each as its text from `<` to the `>` or `/>`
 * that closes it: the quotes of a value and the braces of an expression are skipped, so the `=>`
 * of a handler does not end it.
 */
function openings(text: string, tag: string): string[] {
  const found: string[] = []
  const start = new RegExp(`<${tag}(?=[\\s/>])`, 'g')
  for (let match = start.exec(text); match !== null; match = start.exec(text)) {
    let depth = 0
    let quote: string | null = null
    let end = match.index + tag.length + 1
    for (; end < text.length; end += 1) {
      const char = text[end]
      if (quote !== null) {
        if (char === quote) quote = null
      } else if (char === '"' || char === "'" || char === '`') quote = char
      else if (char === '{') depth += 1
      else if (char === '}') depth -= 1
      else if (char === '>' && depth === 0) break
    }
    found.push(text.slice(match.index, end + 1))
  }
  return found
}

// The value of an attribute of an opening tag as written: `"lazy"`, `{photo.thumb_url}`, or null.
function attribute(opening: string, name: string): string | null {
  const at = new RegExp(`\\s${name}=`).exec(opening)
  if (at === null) return null
  const from = at.index + at[0].length
  const first = opening[from]
  if (first === '"') return opening.slice(from, opening.indexOf('"', from + 1) + 1)
  if (first !== '{') return null
  let depth = 0
  for (let end = from; end < opening.length; end += 1) {
    if (opening[end] === '{') depth += 1
    if (opening[end] === '}') depth -= 1
    if (depth === 0) return opening.slice(from, end + 1)
  }
  return null
}

const catalog = async () =>
  JSON.parse(await read('resources/lang/en/chat.json')) as Record<string, string>

const PHOTOS = 'inertia/components/chat/message_photos.tsx'
const VIEWER = 'inertia/components/chat/photo_viewer.tsx'
const LIST = 'inertia/components/chat/message_list.tsx'
const CUSTOMER_LIST = 'inertia/components/chat/conversation_list.tsx'
const SHOP_LIST = 'inertia/components/seller/inbox_list.tsx'
const RULES = 'shared/ui/thread_photos.ts'

// What the photo modules must never do with the addresses of the answer, or with anything else of a person's.
const NEVER_LOGGED = /\bconsole\b|\blogger\b|reportError|sendBeacon|\bfetch\(|XMLHttpRequest/
const NEVER_KEPT =
  /localStorage|sessionStorage|indexedDB|document\.cookie|cookieStore|useRemember|history\.(pushState|replaceState)|location\.(href|hash|assign|replace)|window\.name/
const NEVER_STORAGE_ADDRESS =
  /upload_url|original_key|presigned|amazonaws|seaweed|s3\.|X-Amz|https?:\/\//i

test.group('T-UI-079 the pictures of the thread', () => {
  test('T-UI-079 each thumbnail is the small copy with the photo’s own size as attributes, lazy and decoded off the main thread, with an empty alt, since its button has the name', async ({
    assert,
  }) => {
    const photos = await source(PHOTOS)
    const images = openings(photos, 'img')
    assert.lengthOf(images, 1, 'one <img>, drawn for the single photo and for every grid cell')
    const [thumb] = images
    assert.equal(attribute(thumb, 'src'), '{photo.thumb_url}')
    // The box before the picture loads: the browser reads its shape from these (docs/08 §10.4).
    assert.equal(attribute(thumb, 'width'), '{photo.width}')
    assert.equal(attribute(thumb, 'height'), '{photo.height}')
    assert.equal(attribute(thumb, 'loading'), '"lazy"')
    assert.equal(attribute(thumb, 'decoding'), '"async"')
    assert.equal(attribute(thumb, 'alt'), '""')
    assert.equal(attribute(thumb, 'onError'), '{() => giveUp(photo)}')
    // The button around it names it (WCAG 4.1.2); the picture adds no second name.
    const button = openings(photos, 'button')
    assert.lengthOf(button, 1)
    assert.match(attribute(button[0], 'aria-label') ?? '', /^\{[\s\S]*chat\.thread\.open_photo/)
  })

  test('T-UI-079 the full view’s picture is the large copy with its size as attributes and a say-who alt, and is not lazy', async ({
    assert,
  }) => {
    const viewer = await source(VIEWER)
    const images = openings(viewer, 'img')
    assert.lengthOf(images, 1)
    const [full] = images
    assert.equal(attribute(full, 'src'), '{photo.full_url}')
    assert.equal(attribute(full, 'width'), '{photo.width}')
    assert.equal(attribute(full, 'height'), '{photo.height}')
    // It is shown the moment the dialog opens: a lazy picture would wait for nothing.
    assert.isNull(attribute(full, 'loading'))
    assert.equal(attribute(full, 'decoding'), '"async"')
    assert.equal(attribute(full, 'alt'), '{alt}')
    assert.match(viewer, /className="absolute inset-0 size-full object-contain"/)
    // The alt is "Photo {n} of {total} you sent" or "… from {name}".
    assert.include(viewer, "t('chat.viewer.alt_mine', { n, total })")
    assert.include(viewer, "t('chat.viewer.alt_theirs', { n, total, name })")
  })

  test('T-UI-079 no <img> of chat takes anything but thumb_url, full_url or a blob: preview, and none takes a literal address', async ({
    assert,
  }) => {
    const files = [
      ...(await filesIn('inertia/components/chat')),
      SHOP_LIST,
      'inertia/components/seller/inbox_thread.tsx',
      'inertia/pages/account/messages.tsx',
      'inertia/pages/storefront/messages.tsx',
      'inertia/pages/seller/messages.tsx',
    ]
    let seen = 0
    for (const path of files) {
      for (const image of openings(await source(path), 'img')) {
        seen += 1
        const src = attribute(image, 'src') ?? ''
        assert.match(
          src,
          /^\{[\w.]*?(thumb_url|full_url|preview\w*|blobUrl)\}$/i,
          `${path}: ${src}`
        )
        assert.notMatch(src, NEVER_STORAGE_ADDRESS, path)
      }
    }
    // The thumbnail and the full view are two of them; the composer's previews (blob:) may add more.
    assert.isAtLeast(seen, 2)
  })

  test('T-UI-079 an address of the answer is only ever a picture’s src: never built, logged, sent, kept or shown as text', async ({
    assert,
  }) => {
    for (const path of [PHOTOS, VIEWER, RULES]) {
      const text = await source(path)
      assert.notMatch(text, NEVER_LOGGED, path)
      assert.notMatch(text, NEVER_KEPT, path)
      assert.notMatch(text, NEVER_STORAGE_ADDRESS, path)
      assert.notMatch(text, /\/api\/v1|style=/, `${path}: no address is built, no inline style`)
    }
    // Each use of an address in the two components is the `src` of their one picture.
    const uses = async (path: string, member: string) => {
      const text = await source(path)
      return (text.match(new RegExp(`\\b${member}\\b`, 'g')) ?? []).length
    }
    assert.equal(await uses(PHOTOS, 'thumb_url'), 1)
    assert.equal(await uses(PHOTOS, 'full_url'), 0)
    assert.equal(await uses(VIEWER, 'full_url'), 1)
    assert.equal(await uses(VIEWER, 'thumb_url'), 0)
    // Nothing in the list or the pages of the thread reads them either.
    for (const path of [LIST, CUSTOMER_LIST, SHOP_LIST]) {
      assert.notMatch(await source(path), /thumb_url|full_url/, path)
    }
  })

  test('T-UI-079 a picture that does not load becomes a box with the words and no button, and is never asked for again', async ({
    assert,
  }) => {
    const photos = await source(PHOTOS)
    assert.include(photos, 'if (broken.has(photo.id)) {')
    assert.include(photos, "{t('chat.thread.photo_missing')}")
    // The state is the photo's ID, so a list read again does not bring the picture back.
    assert.include(photos, 'new Set(held).add(photo.id)')
    // No retry: no timer, no new `src`, no reload of the picture.
    assert.notMatch(photos, /setTimeout|setInterval|\.src\s*=|retry|reload/i)
    // The box is no button: the branch returns before the button is made.
    const box = photos.slice(
      photos.indexOf('if (broken.has'),
      photos.indexOf('return (\n      <button')
    )
    assert.notMatch(box, /<button|onClick/)
  })

  test('T-UI-079 the layout is fixed by CSS: one photo at most 15rem by 20rem, cells square in 2 or 3 columns at most 15rem wide, on the media plate', async ({
    assert,
  }) => {
    const photos = await source(PHOTOS)
    const wide = `${CHAT_PHOTO_LAYOUT.threadMaxWidthRem}rem`
    const high = `${CHAT_PHOTO_LAYOUT.threadMaxHeightRem}rem`
    assert.equal(wide, '15rem')
    assert.equal(high, '20rem')
    // The one photo: its width and height attributes give the box (`h-auto` takes the height from them), and the caps crop.
    const [thumb] = openings(photos, 'img')
    const classes = attribute(thumb, 'className') ?? ''
    assert.include(classes, `max-h-[${high}]`)
    assert.include(classes, `max-w-[${wide}]`)
    assert.include(classes, 'h-auto')
    assert.include(classes, 'object-cover')
    assert.notMatch(classes, /\bw-auto\b|\bw-full\b/, 'the width attribute stays the width')
    // The grid: 2 columns for `grid2`, 3 for `grid3`, square cells, at most 15rem.
    assert.match(photos, /grid2: 'grid-cols-2'/)
    assert.match(photos, /grid3: 'grid-cols-3'/)
    assert.include(photos, `grid w-[${wide}] max-w-full gap-1`)
    assert.include(photos, 'aspect-square')
    assert.include(photos, 'bg-surface-media')
    assert.include(photos, 'const layout = photoLayout(photos.length)')
  })

  test('T-UI-079 the photos come before the text bubble, a message of photos alone has no bubble, and the hidden writer line follows the photos', async ({
    assert,
  }) => {
    const list = await source(LIST)
    const photos = list.indexOf('<MessagePhotos')
    const bubble = list.indexOf('{text ? (')
    const time = list.indexOf('<time dateTime={message.created_at}>')
    assert.isAbove(photos, -1)
    assert.isAbove(bubble, photos, 'the bubble is after the photos')
    assert.isAbove(time, bubble, 'the time is under both')
    assert.include(list, 'const text = hasText(message)')
    assert.include(list, 'alone={!text}')
    assert.include(list, 'photoCount={message.photo_count}')
    assert.include(list, 'photos={message.photos}')
    // The reader's side and the writer's name come from `names`, which both pages already give.
    assert.include(list, 'const writer = writerOf(message.side, viewer, names)')
    assert.include(list, 'const line = writerLine(message)')
    assert.include(list, "t('chat.thread.writer_photos', { name: writer, count: line.count })")
    assert.include(list, "t('chat.thread.writer', { name: writer })")
    // The scroll to the bottom reads the height after this commit, as before.
    assert.include(list, 'useLayoutEffect(')
    assert.include(list, 'node.scrollHeight')
    // The existing "Sent as a guest" and "Seen" stay beside the time.
    assert.include(list, "t('chat.thread.as_guest')")
    assert.include(list, "t('chat.thread.seen')")
  })
})

test.group('T-UI-079 the words of the thread and `{total}`', () => {
  test('T-UI-079 the plural words are the catalog’s, with their count, and `{total}` is photos.length, never photo_count', async ({
    assert,
  }) => {
    const words = await catalog()
    const photos = await source(PHOTOS)
    assert.include(photos, 'const total = photos.length')
    assert.include(photos, "t('chat.thread.open_photo', { n: index + 1, total })")
    assert.include(photos, "t('chat.thread.open_photo_one')")
    assert.include(photos, "t('chat.thread.photos_removed', { count: removed })")
    assert.include(photos, 'const removed = removedCount({ photo_count: photoCount, photos })')
    // The count of photos that were sent is not what a button says is "of".
    assert.notMatch(
      photos,
      /total:\s*photoCount|total=\{photoCount|t\('chat\.thread\.[a-z_]+'[^)]*photoCount/
    )
    // The words are there, in the forms for one and for more.
    assert.include(words['thread.photos_removed'], '{count, plural, one {A photo was removed.}')
    assert.include(words['thread.photos_removed'], 'other {# photos were removed.}')
    assert.include(words['thread.writer_photos'], '{count, plural, one {a photo} other {# photos}}')
    assert.equal(words['thread.open_photo'], 'Open photo {n} of {total}')
    assert.equal(words['thread.open_photo_one'], 'Open the photo')
    assert.equal(words['thread.photo_missing'], 'Photo not available')
    assert.equal(words['list.photos'], '{count, plural, one {Photo} other {# photos}}')
  })

  test('T-UI-079 the full view says every word through the catalog, and every one is in it', async ({
    assert,
  }) => {
    const words = await catalog()
    const viewer = await source(VIEWER)
    assert.include(viewer, 'const total = photos.length')
    assert.include(viewer, "t('chat.viewer.title', { n, total })")
    for (const key of [
      'title',
      'alt_mine',
      'alt_theirs',
      'previous',
      'next',
      'close',
      'loading',
      'missing',
    ]) {
      assert.include(viewer, `'chat.viewer.${key}'`, key)
      assert.isString(words[`viewer.${key}`], key)
    }
    assert.equal(words['viewer.title'], 'Photo {n} of {total}')
    assert.equal(words['viewer.alt_mine'], 'Photo {n} of {total} you sent')
    assert.equal(words['viewer.alt_theirs'], 'Photo {n} of {total} from {name}')
  })
})

test.group('T-UI-079 the full view', () => {
  test('T-UI-079 it is a modal dialog of the shadcn dialog, with a visible counter for its name, no description, and its own close button', async ({
    assert,
  }) => {
    const viewer = await source(VIEWER)
    assert.include(
      viewer,
      "import { Dialog, DialogClose, DialogContent, DialogTitle } from '~/components/ui/dialog'"
    )
    // One layer of the same stack as the chat window's sheet, so Escape reaches the top one only.
    assert.notMatch(viewer, /\bSheet|AlertDialog|createPortal|role="dialog"|aria-modal/)
    assert.include(viewer, '<Dialog open={open} onOpenChange={change}>')
    assert.include(viewer, 'showCloseButton={false}')
    assert.include(viewer, 'aria-describedby={undefined}')
    assert.match(viewer, /<DialogTitle[^>]*>\s*\{t\('chat\.viewer\.title', \{ n, total \}\)\}/)
    assert.include(viewer, '<DialogClose asChild>')
    assert.include(viewer, "{t('chat.viewer.close')}")
    // Full screen below `md`, a centred panel from `md`.
    assert.include(viewer, 'h-dvh w-screen')
    assert.match(viewer, /md:top-1\/2 md:left-1\/2 md:h-\[90dvh\]/)
    assert.match(viewer, /md:-translate-x-1\/2 md:-translate-y-1\/2/)
  })

  test('T-UI-079 Escape is the dialog’s own, so it closes the photo and not the window, and nothing here listens for a key on the page', async ({
    assert,
  }) => {
    for (const path of [VIEWER, PHOTOS, LIST]) {
      const text = await source(path)
      assert.notMatch(text, /addEventListener|onKeyDownCapture|stopPropagation/, path)
    }
    // The viewer handles the two arrows on its own content, never Escape, and only without a modifier.
    const viewer = await source(VIEWER)
    assert.notMatch(viewer, /Escape/)
    assert.include(viewer, 'onKeyDown={onKeyDown}')
    assert.include(
      viewer,
      'if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return'
    )
    assert.include(viewer, "if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return")
    assert.include(viewer, 'const to = viewerStep(at, total, event.key)')
    // The window's Escape stays the guest steps' only: the viewer adds no route to it.
    const chatWindow = await source('inertia/components/chat/chat_window.tsx')
    assert.include(chatWindow, 'onEscapeKeyDown={(event) => {')
    assert.include(chatWindow, 'escapeRef.current?.()')
  })

  test('T-UI-079 it holds Back through the back guard, drops its entry when it closes, and does nothing of its own when the guard answers null', async ({
    assert,
  }) => {
    const viewer = await source(VIEWER)
    assert.include(viewer, "import { backGuard } from '~/lib/back_guard'")
    assert.include(viewer, 'const held = backGuard.hold(() => closeByBack())')
    assert.include(viewer, 'held?.abandon()')
    assert.include(viewer, 'if (held === null) onClose()')
    assert.include(viewer, 'else held.release(onClose)')
    assert.include(viewer, 'if (!open) return')
    // The hold is asked for when it opens, in an effect keyed on that, and never in a render.
    assert.match(
      viewer,
      /useEffect\(\(\) => \{\s*if \(!open\) return\s*const held = backGuard\.hold/
    )
    // The guard itself is as it was: the viewer is a second holder that finds the window's hold taken.
    const guard = await source('shared/ui/back_guard.ts')
    assert.include(guard, "if (state.kind !== 'idle') return null")
    assert.notMatch(viewer, /history\.|popstate|router\./)
  })

  test('T-UI-079 the focus goes back to the thumbnail that opened it, else the nearest one, else the message’s text or, for photos alone, its first cell', async ({
    assert,
  }) => {
    const viewer = await source(VIEWER)
    assert.match(
      viewer,
      /onCloseAutoFocus=\{\(event\) => \{\s*event\.preventDefault\(\)\s*onReturnFocus\(\)\s*\}\}/
    )
    const photos = await source(PHOTOS)
    assert.include(photos, 'onReturnFocus={returnFocus}')
    assert.include(photos, 'opener.current = index')
    assert.include(photos, 'photos.map((photo) => buttons.current.has(photo.id))')
    assert.include(photos, 'thumbnailToFocus(')
    assert.include(
      photos,
      'const target = thumb ?? (alone ? first : focusText()) ?? first ?? removedLine.current'
    )
    assert.include(photos, 'target?.focus()')
    // A thumbnail that did not load has left the map: its button is gone, so it is not a target.
    assert.include(photos, 'if (node === null) buttons.current.delete(photo.id)')
    // Each fallback can take the focus without being a stop of the Tab key.
    assert.lengthOf(photos.match(/tabIndex=\{-1\}/g) ?? [], 2, 'a cell and the line under the grid')
    const list = await source(LIST)
    assert.include(list, 'tabIndex={-1}')
    assert.include(list, 'focusText={() => texts.current.get(message.id) ?? null}')
    // They show a ring when the focus lands on them, as a control does (SC 2.4.7).
    assert.include(photos, "const RING = 'focus-visible:outline-ring focus-visible:outline-2")
  })

  test('T-UI-079 it steps within the message with both buttons and both keys through viewerStep, and the ends are aria-disabled, never disabled', async ({
    assert,
  }) => {
    const viewer = await source(VIEWER)
    assert.include(viewer, "const previous = viewerStep(at, total, 'ArrowLeft')")
    assert.include(viewer, "const next = viewerStep(at, total, 'ArrowRight')")
    assert.include(viewer, 'aria-disabled={previous === at}')
    assert.include(viewer, 'aria-disabled={next === at}')
    assert.notMatch(viewer, /\sdisabled=/)
    // The two buttons show for two photos or more, and a press at an end does nothing.
    assert.include(viewer, '{total > 1 ? (')
    assert.include(viewer, 'if (previous !== at) onIndex(previous)')
    assert.include(viewer, 'if (next !== at) onIndex(next)')
    // A photo that is stepped to starts its own load state again.
    assert.include(viewer, '<FullPicture\n          key={photo.id}')
  })

  test('T-UI-079 the plate is the space the panel leaves, so nothing moves while the picture loads, and a failed one says so in plain words', async ({
    assert,
  }) => {
    const viewer = await source(VIEWER)
    assert.include(viewer, 'bg-surface-media relative min-h-0 flex-1 overflow-hidden')
    assert.include(viewer, "onLoad={() => setState('loaded')}")
    assert.include(viewer, "onError={() => setState('failed')}")
    assert.include(viewer, "t('chat.viewer.missing')")
    assert.include(viewer, "t('chat.viewer.loading')")
    // The line is a status, so a screen reader hears "Loading photo…" and then the failure.
    assert.include(viewer, '<p\n        role="status"')
    assert.notMatch(viewer, /setTimeout|setInterval|retry|reload/i)
  })
})

test.group('T-UI-079 every place that shows a row’s preview also handles its photo count', () => {
  test('T-UI-079 a file that names last_message_preview either gives its type, with the count, or draws it through previewOf', async ({
    assert,
  }) => {
    const files = [...(await filesIn('inertia')), ...(await filesIn('shared'))]
    const naming: string[] = []
    for (const path of files) {
      const text = await source(path)
      if (!text.includes('last_message_preview')) continue
      naming.push(path)
      assert.isTrue(
        text.includes('last_message_photo_count') || text.includes('previewOf('),
        `${path} names the preview and not the photo count`
      )
    }
    // The two types and the two lists, and nothing else of the browser's.
    assert.includeMembers(naming, [
      'shared/ui/chat_thread.ts',
      'shared/ui/inbox.ts',
      'shared/ui/thread_photos.ts',
    ])
    assert.deepEqual(
      naming.filter((path) => path.startsWith('inertia/')),
      [],
      'a component reads the row through previewOf, not the member'
    )
  })

  test('T-UI-079 both lists draw the row through previewOf, with an icon hidden from a screen reader, in the preview’s place and style', async ({
    assert,
  }) => {
    for (const path of [CUSTOMER_LIST, SHOP_LIST]) {
      const list = await source(path)
      assert.include(list, "import { previewOf } from '@shared/ui/thread_photos'", path)
      assert.match(list, /const preview = previewOf\((conversation|row)\)/, path)
      assert.notMatch(list, /\.last_message_preview/, path)
      assert.include(list, "preview.kind === 'photos'", path)
      assert.match(list, /<ImageIcon aria-hidden="true" className="[^"]*"/, path)
      assert.include(list, "{t('chat.list.photos', { count: preview.count })}", path)
      // The text is drawn as before, in the same span: bold while unread, clamped to two lines.
      assert.include(list, 'preview.text', path)
      assert.match(list, /line-clamp-2 block/, path)
      assert.match(
        list,
        /unread \? 'text-foreground font-semibold' : 'text-muted-foreground'/,
        path
      )
      // The row's name is its content: the icon is decoration and adds no label (the list's own section and
      // filters, outside the row, have theirs).
      const row = list.slice(
        list.indexOf('function Row('),
        list.search(/\n(const PILL|export function)/)
      )
      assert.isAbove(row.length, 0, path)
      assert.notMatch(row, /aria-label|\blabel=/, path)
    }
  })

  test('T-UI-079 the pure list line is a file of no imports, so the Messages pages carry nothing else of the thread with it', async ({
    assert,
  }) => {
    const rules = await source(RULES)
    assert.notMatch(rules, /^\s*import\b/m)
    assert.notMatch(rules, /\bfrom\s+['"]/)
    for (const name of [
      'photoLayout',
      'removedCount',
      'writerLine',
      'viewerStep',
      'previewOf',
      'thumbnailToFocus',
      'hasText',
    ]) {
      assert.include(rules, `export function ${name}(`, name)
    }
  })
})

test.group('T-UI-012 where the photo modules load', () => {
  const PHOTO_MODULES =
    /thread_photos|message_photos|photo_viewer|photo_attachments|use_chat_photos|chat_photo_calls|shrink_photo|chat_photos|photo_shrink/

  test('T-UI-012 the launcher imports no photo module, and the list of /messages imports no photo component, only the pure list line', async ({
    assert,
  }) => {
    // A type is erased by the build: the launcher may name `Held`, and so the photos it keeps, but import no code.
    const launcherSource = await source('inertia/components/chat/chat_launcher.tsx')
    const launcher = launcherSource.replaceAll(/^import type[\s\S]*?from\s+'[^']+'/gm, '')
    assert.notMatch(launcher, PHOTO_MODULES)
    const list = await source(CUSTOMER_LIST)
    const imports = list.match(/^import[\s\S]*?from\s+'[^']+'/gm) ?? []
    const photoImports = imports.filter((line) => PHOTO_MODULES.test(line))
    assert.lengthOf(photoImports, 1)
    assert.include(photoImports[0], "{ previewOf } from '@shared/ui/thread_photos'")
    assert.notMatch(list, /message_list|\/ui\/dialog|\/ui\/sheet/)
    for (const path of [
      'inertia/pages/account/messages.tsx',
      'inertia/pages/storefront/messages.tsx',
    ]) {
      const page = await source(path)
      assert.notMatch(page, PHOTO_MODULES, path)
      assert.notMatch(page, /message_list|chat_window/, path)
    }
  })

  test('T-UI-012 the thread’s photo components are reached from the message list alone: the window and the seller’s page have them, nothing else does', async ({
    assert,
  }) => {
    const importers = async (module: string) => {
      const found: string[] = []
      for (const path of await filesIn('inertia')) {
        const text = await source(path)
        if (text.includes(`'~/components/chat/${module}'`)) found.push(path)
      }
      return found
    }
    assert.deepEqual(await importers('photo_viewer'), [PHOTOS])
    assert.deepEqual(await importers('message_photos'), [LIST])
    // The list is the window's and the seller's thread's, both inside the chunk or the page that has it.
    assert.includeMembers(await importers('message_list'), [
      'inertia/components/chat/chat_window.tsx',
      'inertia/components/seller/inbox_thread.tsx',
    ])
  })
})

test.group('T-A11Y-001 the controls of the full view', () => {
  test('T-A11Y-001 each control has a name in words, an icon hidden from a screen reader, and a 44 px hit area around 36 px that touches no other', async ({
    assert,
  }) => {
    const viewer = await source(VIEWER)
    const button = await read('inertia/components/ui/button.tsx')
    // `icon-lg` is the 36 px of the tile's own number, and `after:-inset-1` adds 4 px on each side.
    assert.include(button, "'icon-lg': 'size-9'")
    assert.equal(9 * 4, CHAT_PHOTO_LAYOUT.removeVisiblePx)
    assert.include(viewer, 'after:-inset-1')
    assert.equal(CHAT_PHOTO_LAYOUT.removeVisiblePx + 2 * 4, CHAT_PHOTO_LAYOUT.viewerStepTargetPx)
    assert.equal(CHAT_PHOTO_LAYOUT.viewerStepTargetPx, 44)
    // Three controls, all of that size: "Close photo", "Previous photo" and "Next photo".
    assert.lengthOf(viewer.match(/className=\{STEP\}/g) ?? [], 3)
    assert.lengthOf(viewer.match(/size="icon-lg"/g) ?? [], 3)
    assert.include(viewer, 'relative size-9 shrink-0 rounded-full after:absolute after:-inset-1')
    // Their gaps keep the hit areas apart: 16 px between the two, more than the 8 px the areas reach into it.
    const gap = Number(/justify-center gap-(\d+)/.exec(viewer)?.[1]) * 4
    assert.isAbove(gap, 2 * 4, 'the gap between "Previous photo" and "Next photo", in px')
    for (const icon of ['XIcon', 'ChevronLeftIcon', 'ChevronRightIcon']) {
      assert.include(viewer, `<${icon} aria-hidden="true" />`, icon)
    }
    for (const key of ['close', 'previous', 'next']) {
      assert.include(viewer, `<span className="sr-only">{t('chat.viewer.${key}')}</span>`, key)
    }
  })

  test('T-A11Y-001 the counter is the dialog’s name and is read out when a step changes it, the picture has its own alt, and the thumbnails’ pictures have none', async ({
    assert,
  }) => {
    const viewer = await source(VIEWER)
    assert.match(viewer, /<DialogTitle aria-live="polite" aria-atomic="true"/)
    const photos = await source(PHOTOS)
    assert.equal(attribute(openings(photos, 'img')[0], 'alt'), '""')
    assert.notEqual(attribute(openings(viewer, 'img')[0], 'alt'), '""')
    // A target is a button: the one click that opens the full view is the button's own.
    assert.lengthOf(photos.match(/onClick=/g) ?? [], 1)
    assert.include(openings(photos, 'button')[0], 'onClick={() => open(index)}')
  })
})
