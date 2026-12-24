import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import { CHAT_PHOTO_LAYOUT } from '#shared/constants/limits'

/*
 * What the sources of the photos in the thread, the full view and the lists say (docs/08 §3.1
 * "Photos in chat" "In the thread", "Full size", "In the lists", §4.3 `MessagePhotos`,
 * `PhotoViewer`, `MessageList`, `InboxList`; docs/09 §13.12 rules 9, 10 and 15; chat part C5): the
 * rules are `tests/unit/ui/thread_photos.spec.ts` (T-UI-079) and the Messages pages' own specs read
 * the props and the guest's HTML, so this file reads only what no render here can show, with the
 * comments taken out of a source before it is read. A source read proves that a word, an attribute
 * or an import is there, not how it behaves.
 *
 * - T-UI-079: every picture of chat takes only `thumb_url`, `full_url` or a `blob:` preview, and
 *   no address is built, logged or kept; the single picture carries its size as attributes within
 *   the thread's caps; the plural words and `{total}` (`photos.length`); the viewer is a `dialog`
 *   that holds Back through the back guard; every place that shows `last_message_preview` also
 *   handles the photo count, and the list of `/messages` imports no photo component.
 * - T-UI-012: the launcher imports no photo module, and the thread's photo components are reached
 *   from the message list alone.
 *
 * Escape closing the photo and not the window, the focus after it closes, the sizes of the targets,
 * the contrast of the controls and that nothing moves while a picture loads are the browser pass's
 * (docs/10 note 210), not claimed here.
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
const PLACE = 'inertia/hooks/use_reading_place.ts'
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
  test('T-UI-079 the thumbnail is the small copy with the photo’s own size as attributes, within the thread’s caps, lazy and with an empty alt, and a failed one is the words and not a button', async ({
    assert,
  }) => {
    const photos = await source(PHOTOS)
    const images = openings(photos, 'img')
    assert.lengthOf(images, 1, 'one <img>, drawn for the single photo and for every grid cell')
    const [thumb] = images
    assert.equal(attribute(thumb, 'src'), '{photo.thumb_url}')
    // The single photo's box: the browser reads its shape from these, and the caps are the 15rem by 20rem of 08 §3.1.
    assert.equal(attribute(thumb, 'width'), '{photo.width}')
    assert.equal(attribute(thumb, 'height'), '{photo.height}')
    const classes = attribute(thumb, 'className') ?? ''
    assert.include(classes, `max-w-[${CHAT_PHOTO_LAYOUT.threadMaxWidthRem}rem]`)
    assert.include(classes, `max-h-[${CHAT_PHOTO_LAYOUT.threadMaxHeightRem}rem]`)
    assert.equal(attribute(thumb, 'loading'), '"lazy"')
    assert.equal(attribute(thumb, 'decoding'), '"async"')
    assert.equal(attribute(thumb, 'alt'), '""')
    // The button around it has the name; a picture that fails is replaced by the words.
    assert.isNotNull(attribute(thumb, 'onError'))
    assert.include(photos, "t('chat.thread.photo_missing')")
    const buttons = openings(photos, 'button')
    assert.lengthOf(buttons, 1)
    assert.match(attribute(buttons[0], 'aria-label') ?? '', /chat\.thread\.open_photo/)
  })

  test('T-UI-079 the full view’s picture is the large copy with its size as attributes and a say-who alt', async ({
    assert,
  }) => {
    const viewer = await source(VIEWER)
    const images = openings(viewer, 'img')
    assert.lengthOf(images, 1)
    const [full] = images
    assert.equal(attribute(full, 'src'), '{photo.full_url}')
    assert.equal(attribute(full, 'width'), '{photo.width}')
    assert.equal(attribute(full, 'height'), '{photo.height}')
    assert.notEqual(attribute(full, 'alt'), '""')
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
    // Take the one `src` of each component away and no address member is left in it.
    const photos = await source(PHOTOS)
    const viewer = await source(VIEWER)
    const thumbs = photos.replace('src={photo.thumb_url}', '')
    const fulls = viewer.replace('src={photo.full_url}', '')
    assert.notMatch(thumbs, /thumb_url|full_url/)
    assert.notMatch(fulls, /thumb_url|full_url/)
    // Nothing in the lists reads them either.
    for (const path of [LIST, CUSTOMER_LIST, SHOP_LIST]) {
      assert.notMatch(await source(path), /thumb_url|full_url/, path)
    }
  })

  test('T-UI-079 the photos come before the time of a message, and a message of photos alone says that photos were sent, counted by what was sent', async ({
    assert,
  }) => {
    const list = await source(LIST)
    const photos = list.indexOf('<MessagePhotos')
    assert.isAbove(photos, -1)
    assert.isAbove(list.indexOf('<time dateTime={message.created_at}>'), photos)
    assert.match(list, /t\('chat\.thread\.writer_photos', \{[^}]*count: line\.count/)
    assert.include(list, "t('chat.thread.writer'")
    // The scroll to the bottom still reads the height after this commit, as before.
    assert.include(list, 'const { region, onScroll } = useReadingPlace({')
    const place = await source(PLACE)
    assert.include(place, 'useLayoutEffect(')
    assert.include(place, 'node.scrollHeight')
  })
})

test.group('T-UI-079 the words of the thread and `{total}`', () => {
  test('T-UI-079 the plural words are the catalog’s, with their count, and `{total}` is photos.length, never photo_count', async ({
    assert,
  }) => {
    const words = await catalog()
    const photos = await source(PHOTOS)
    assert.include(photos, "t('chat.thread.open_photo', {")
    assert.include(photos, "t('chat.thread.open_photo_one')")
    assert.match(photos, /t\('chat\.thread\.photos_removed', \{ count: \w+ \}\)/)
    assert.match(photos, /total\s*=\s*photos\.length/)
    assert.match(photos, /removedCount\(\{ photo_count: photoCount, photos \}\)/)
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

  test('T-UI-079 the full view says every word through the catalog, with `{total}` from photos.length, and every one is in it', async ({
    assert,
  }) => {
    const words = await catalog()
    const viewer = await source(VIEWER)
    assert.match(viewer, /total\s*=\s*photos\.length/)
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
  test('T-UI-079 it is a dialog of the shadcn dialog, named by its counter, and not a sheet or a hand-made overlay', async ({
    assert,
  }) => {
    const viewer = await source(VIEWER)
    assert.match(viewer, /from '~\/components\/ui\/dialog'/)
    assert.include(viewer, '<DialogContent')
    assert.include(viewer, '<DialogTitle')
    assert.notMatch(viewer, /\bSheet|AlertDialog|createPortal|role="dialog"|aria-modal/)
    // Its buttons are 44 px, the number of 08 §3.1 "Full size"; each is named by a hidden word.
    const buttons = openings(viewer, 'Button')
    assert.lengthOf(buttons, 3, '"Close photo", "Previous photo" and "Next photo"')
    const size = `size-${CHAT_PHOTO_LAYOUT.viewerStepTargetPx / 4}`
    assert.include(viewer, `'${size} `, 'the shared class of the three buttons')
    assert.lengthOf(viewer.match(/className=\{STEP\}/g) ?? [], 3)
    for (const key of ['close', 'previous', 'next']) {
      assert.include(viewer, `{t('chat.viewer.${key}')}`, key)
    }
  })

  test('T-UI-079 it holds Back through the back guard when it opens, and gives the entry back when it closes or goes', async ({
    assert,
  }) => {
    const viewer = await source(VIEWER)
    assert.match(viewer, /import \{ backGuard \} from '~\/lib\/back_guard'/)
    assert.match(viewer, /backGuard\.hold\(/)
    // Closing by the button or Escape drops the entry first, and the page going away drops it too.
    assert.match(viewer, /\.release\(/)
    assert.match(viewer, /\.abandon\(\)/)
    // It touches neither the history nor the router itself: the guard is the only door to them.
    assert.notMatch(viewer, /history\.|popstate|router\./)
  })

  test('T-UI-079 the arrows and the buttons step through viewerStep, and the ends are aria-disabled and never disabled, so they keep the focus', async ({
    assert,
  }) => {
    const viewer = await source(VIEWER)
    assert.match(viewer, /viewerStep\([^)]*'ArrowLeft'\)/)
    assert.match(viewer, /viewerStep\([^)]*'ArrowRight'\)/)
    assert.match(viewer, /viewerStep\([^)]*event\.key\)/)
    assert.match(viewer, /aria-disabled=\{/)
    assert.notMatch(viewer, /\sdisabled=/)
  })

  test('T-UI-079 the pictures that a button names have an empty alt, the icons are hidden from a screen reader, and the thumbnail’s one click is its button’s', async ({
    assert,
  }) => {
    const viewer = await source(VIEWER)
    const photos = await source(PHOTOS)
    assert.equal(attribute(openings(photos, 'img')[0], 'alt'), '""')
    for (const icon of ['XIcon', 'ChevronLeftIcon', 'ChevronRightIcon']) {
      assert.include(viewer, `<${icon} aria-hidden="true" />`, icon)
    }
    assert.lengthOf(photos.match(/onClick=/g) ?? [], 1)
    assert.include(openings(photos, 'button')[0], 'onClick=')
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
    // The two types and the pure rule, and no component of the browser: a component reads the row through previewOf.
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

  test('T-UI-079 both lists draw the row through previewOf, with the photo words of the catalog after an icon hidden from a screen reader', async ({
    assert,
  }) => {
    for (const path of [CUSTOMER_LIST, SHOP_LIST]) {
      const list = await source(path)
      assert.include(list, "import { previewOf } from '@shared/ui/thread_photos'", path)
      assert.match(list, /previewOf\((conversation|row)\)/, path)
      assert.notMatch(list, /\.last_message_preview/, path)
      assert.match(list, /<ImageIcon aria-hidden="true"/, path)
      assert.match(list, /t\('chat\.list\.photos', \{ count: preview\.count \}\)/, path)
    }
  })

  test('T-UI-079 the pure list line is a file of no imports, so the Messages pages carry nothing else of the thread with it', async ({
    assert,
  }) => {
    const rules = await source(RULES)
    assert.notMatch(rules, /^\s*import\b/m)
    assert.notMatch(rules, /\bfrom\s+['"]/)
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
      'inertia/hooks/use_guest_messages.ts',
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
    assert.includeMembers(await importers('message_list'), [
      'inertia/components/chat/chat_window.tsx',
      'inertia/components/seller/inbox_thread.tsx',
    ])
  })
})
