import { readFile, readdir } from 'node:fs/promises'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import { MEDIA_UPLOAD_LIMITS } from '#shared/constants/limits'

/*
 * The composer's photos as their sources say them (docs/08 §3.1 "Photos in chat", §4.3 `Composer`,
 * `PhotoAttachments`; docs/09 §13.12 rules 9, 13 and 15; chat part C5). What the photos do, state
 * by state and refusal by refusal, is the pure state machine's (`tests/unit/ui/chat_photos.spec.ts`),
 * and what they do in time (one at a time, Remove, the clock, the 429 waits, what stops, the object
 * URLs, the held photos) is the driver's (`tests/unit/ui/photo_driver.spec.ts`), both T-UI-078 and
 * run without a browser; what the browser draws, focuses and announces is the pull request's browser
 * pass. This file reads the sources only for what neither can see:
 *
 * - T-UI-078: the file input takes exactly the three image types, several at once, and never
 *   `capture`; the photo modules write nothing to the browser's storage or the address and log
 *   nothing; the presigned address is read in one place and never reaches the hook, the driver or a
 *   component; the chosen file reaches the shrink only, and the PUT takes the `ShrunkBlob` brand; a
 *   guest's upload and finish go through `guestPress` and the check does not; no photo call goes
 *   through the window's `useApiMutation`; Send's line is tied to it; and "Add photos" shows only
 *   where `canAttach` allows.
 * - T-UI-012: the launcher imports no photo module but types, and no page imports the composer's.
 * - T-UI-075: the window takes back what the launcher held, waits for its first read to know the
 *   chat, and acts on a photo's refusal only for the chat that is still open.
 */

const read = (path: string) => readFile(app.makePath(path), 'utf8')

// The source without its comments, so a rule about code is not tripped by the prose that explains it.
const code = (source: string) =>
  source.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '')

const count = (source: string, pattern: RegExp) => source.match(pattern)?.length ?? 0

const CALLS = 'inertia/lib/chat_photo_calls.ts'
const HOOK = 'inertia/hooks/use_chat_photos.ts'
const DRIVER = 'shared/ui/photo_driver.ts'
const STRIP = 'inertia/components/chat/photo_attachments.tsx'
const SHRINK = 'inertia/lib/shrink_photo.ts'
const COMPOSER = 'inertia/components/chat/composer.tsx'
const WINDOW = 'inertia/components/chat/chat_window.tsx'
const WINDOW_HOOK = 'inertia/hooks/use_chat_conversation.ts'
// The writing half of the window's hook: the start and the send.
const WINDOW_SEND = 'inertia/hooks/use_chat_send.ts'
const SELLER_HOOK = 'inertia/hooks/use_inbox_thread.ts'
const SELLER_THREAD = 'inertia/components/seller/inbox_thread.tsx'
const LAUNCHER = 'inertia/components/chat/chat_launcher.tsx'

// The modules of the composer's photos, which hold what is chosen and what goes up.
const PHOTO_MODULES = [CALLS, HOOK, DRIVER, STRIP, SHRINK]

test.group('T-UI-078 the composer’s photos, as their sources say them', () => {
  test('T-UI-078 the file input takes exactly the three image types, several at once, and never the camera alone', async ({
    assert,
  }) => {
    const strip = code(await read(STRIP))
    assert.lengthOf(strip.match(/type="file"/g) ?? [], 1)
    const input = strip.slice(strip.indexOf('<input'), strip.indexOf('/>', strip.indexOf('<input')))
    assert.include(input, 'type="file"')
    assert.include(input, `accept="${MEDIA_UPLOAD_LIMITS.imageTypes.join(',')}"`)
    assert.include(input, 'accept="image/jpeg,image/png,image/webp"')
    assert.match(input, /\bmultiple\b/)
    for (const path of PHOTO_MODULES) {
      assert.notMatch(code(await read(path)), /\bcapture\b/, path)
    }
  })

  test('T-UI-078 the photo modules write nothing to the browser’s storage or the address, and log nothing', async ({
    assert,
  }) => {
    for (const path of PHOTO_MODULES) {
      const source = code(await read(path))
      for (const word of [
        'localStorage',
        'sessionStorage',
        'indexedDB',
        'document.cookie',
        'caches.',
        'history.',
        'location.',
        'console.',
      ]) {
        assert.notInclude(source, word, `${path}: ${word}`)
      }
    }
  })

  test('T-UI-078 the presigned address is read in one place and reaches no hook, driver or component', async ({
    assert,
  }) => {
    for (const path of [
      HOOK,
      DRIVER,
      STRIP,
      COMPOSER,
      WINDOW,
      WINDOW_HOOK,
      WINDOW_SEND,
      SELLER_HOOK,
    ]) {
      assert.notInclude(code(await read(path)), 'upload_url', path)
    }
    const calls = code(await read(CALLS))
    // Read from the answer once, and handed back to the driver for its PUT only.
    assert.equal(count(calls, /upload_url/g), 2)
    assert.notMatch(calls, /useState|useRef|announce/)
  })

  test('T-UI-078 the chosen file goes to the shrink only, and the PUT takes the photo made smaller', async ({
    assert,
  }) => {
    const driver = code(await read(DRIVER))
    // The file is taken from where `choose` keeps it once, for its shrink, and for nothing else.
    assert.equal(count(driver, /files\.get\(/g), 1)
    assert.equal(count(driver, /io\.shrink\(/g), 1)
    assert.include(driver, 'result = await io.shrink(file)')
    // The PUT's body is typed with the brand that only `shrinkPhoto` makes.
    assert.match(driver, /export type PutPhoto = \([\s\S]*?blob: ShrunkBlob,/)
    assert.include(driver, 'return { mime: SHRINK_TYPE, bytes: blob.size }')
    const hook = code(await read(HOOK))
    assert.include(hook, 'shrink: shrinkPhoto,')
    assert.include(hook, 'put: putPhoto,')
    const calls = code(await read(CALLS))
    assert.include(calls, 'export const putPhoto: PutPhoto')
    assert.include(calls, 'request.send(blob)')
  })

  test('T-UI-078 a guest’s upload and finish go through guestPress as a send, and the check does not', async ({
    assert,
  }) => {
    const calls = code(await read(CALLS))
    assert.include(calls, "guestPress({ call: 'send', send, io })")
    const customer = calls.slice(
      calls.indexOf('export function customerPhotoCalls'),
      calls.indexOf('export function shopPhotoCalls')
    )
    assert.match(customer, /pressed\(\s*\(\)\s*=>\s*client\.request\('createChatPhoto'/)
    assert.match(customer, /pressed\(\s*\(\)\s*=>\s*client\.request\('completeChatPhoto'/)
    assert.notMatch(customer, /pressed\(\s*\(\)\s*=>\s*client\.request\('getChatPhoto'/)
    const shop = calls.slice(
      calls.indexOf('export function shopPhotoCalls'),
      calls.indexOf('export const putPhoto')
    )
    assert.notMatch(shop, /pressed\(|guestPress/)
    // The window gives a guest's calls the window's own press tools.
    const windowHook = code(await read(WINDOW_HOOK))
    assert.match(windowHook, /customerPhotoCalls\(\s*id,\s*signedIn \? null : pressIo\(/)
  })

  test('T-UI-078 no photo call goes through the window’s useApiMutation', async ({ assert }) => {
    for (const path of [CALLS, HOOK, DRIVER]) {
      const source = code(await read(path))
      assert.notMatch(source, /useApiMutation|mutation\.run/, path)
    }
    const calls = code(await read(CALLS))
    // Each of the six goes through `apiCall` with its own `AbortSignal`.
    assert.equal(count(calls, /apiCall\(/g), 6)
    assert.equal(count(calls, /client\.request\('\w*ChatPhoto',\s*\{[^}]*\}[^}]*signal,/g), 6)
    for (const path of [WINDOW_HOOK, WINDOW_SEND, SELLER_HOOK]) {
      assert.notMatch(code(await read(path)), /client\.request\('\w*ChatPhoto'/, path)
    }
  })

  test('T-UI-078 the line that says why Send waits for the photos is tied to Send', async ({
    assert,
  }) => {
    const composer = code(await read(COMPOSER))
    assert.include(composer, "fix_failed: 'chat.photos.fix_failed'")
    assert.include(composer, "wait_limit: 'chat.photos.wait_limit'")
    assert.include(composer, "wait_upload: 'chat.photos.wait_upload'")
    assert.include(composer, 'aria-describedby={gateLine === undefined ? undefined : gateId}')
    assert.include(composer, '<p id={gateId}')
    const chat = JSON.parse(await read('resources/lang/en/chat.json')) as Record<string, string>
    assert.equal(
      chat['photos.fix_failed'],
      "Remove the photos that weren't added, or try them again."
    )
    assert.equal(
      chat['photos.wait_limit'],
      'Some photos are still waiting. Remove them to send the others.'
    )
    assert.equal(chat['photos.wait_upload'], 'Wait for the photos to finish uploading.')
    // Both sides send the photos in the strip's order; a start that reuses the chat carries them too.
    for (const path of [WINDOW_SEND, SELLER_HOOK]) {
      assert.match(code(await read(path)), /sendBody\([^)]*photoIds\)/, path)
    }
    assert.match(code(await read(WINDOW_SEND)), /startBody\([^)]*prepared\.photoIds\s*\)/)
  })

  test('T-UI-078 "Add photos" and the strip are there only where canAttach allows', async ({
    assert,
  }) => {
    const chatWindow = code(await read(WINDOW))
    assert.match(
      chatWindow,
      /canAttach\(\{\s*conversationId: chat\.conversationId,\s*step: guest\.step,\s*note: note !== null,/
    )
    const seller = code(await read(SELLER_THREAD))
    assert.match(
      seller,
      /canAttach\(\{ conversationId: conversation\.id, note: chat\.note !== null \}\)/
    )
    for (const source of [chatWindow, seller]) {
      assert.match(source, /\{\.\.\.composerPhotos\(\{\s*attachable,/)
    }
    const strip = code(await read(STRIP))
    assert.include(strip, 'photos: attachable ? photoSlot(slot) : null')
  })
})

test.group('T-UI-012 the photo modules load with the window and the seller’s page only', () => {
  test('T-UI-012 the launcher imports no photo module but types, and no page imports the composer’s photos', async ({
    assert,
  }) => {
    const photoModule =
      /chat_photos|photo_shrink|shrink_photo|chat_photo_calls|use_chat_photos|photo_driver|photo_attachments|message_photos|photo_viewer|thread_photos/
    const launcher = code(await read(LAUNCHER))
    // Every import statement, one line or several: whether it takes types only, and from where.
    const imports = [...launcher.matchAll(/^import\s+(type\s+)?[^;]*?\bfrom\s+'([^']+)'/gm)]
    assert.isAtLeast(imports.length, 5)
    for (const [, typeOnly, from] of imports) {
      if (typeOnly === undefined) assert.notMatch(from, photoModule, from)
    }
    // The window brings them: its composer's strip and the hook that holds the photos.
    assert.include(code(await read(WINDOW)), "from '~/components/chat/photo_attachments'")
    assert.include(code(await read(WINDOW_HOOK)), "from '~/hooks/use_chat_photos'")
    const pages = await readdir(app.makePath('inertia/pages'), { recursive: true })
    for (const page of pages.filter((name) => name.endsWith('.tsx'))) {
      const source = code(await read(`inertia/pages/${page}`))
      assert.notMatch(
        source,
        /photo_attachments|use_chat_photos|photo_driver|chat_photo_calls|shrink_photo/,
        page
      )
    }
  })
})

test.group('T-UI-075 the window and the photos the launcher held', () => {
  test('T-UI-075 the window takes back what the launcher held, once its first read knows the chat, and acts on a photo’s refusal only for the chat still open', async ({
    assert,
  }) => {
    const windowHook = code(await read(WINDOW_HOOK))
    assert.include(windowHook, 'held: held?.photos')
    assert.include(
      windowHook,
      "conversationId: phase === 'ready' || phase === 'signed_out' ? conversationId : undefined"
    )
    // A late 401, 404 or 403 of a photo's call says nothing about another chat (rule 14).
    assert.match(
      windowHook,
      /onSignedOut: \(id\) => \{\s*if \(stillOpen\(openId\.current, id\)\) setPhase\('signed_out'\)/
    )
    assert.match(
      windowHook,
      /onShopInactive: \(id\) => \{\s*if \(stillOpen\(openId\.current, id\)\) setClosed\('shop_inactive'\)/
    )
    // A block asks the same of itself (`refusedByBlock`; T-UI-080).
    assert.include(windowHook, 'onBlocked: (id, by) => void refusedByBlock(by, id)')
    assert.match(
      windowHook,
      /onLost: \(id\) => \{\s*if \(stillOpen\(openId\.current, id\)\) dropChat\(lostNotice\)/
    )
    // A start's 422 marks photos only of the chat that was open when it went.
    const windowSend = code(await read(WINDOW_SEND))
    assert.match(
      windowSend,
      /const asked = openId\.current[\s\S]*?if \(stillOpen\(openId\.current, asked\) && photos\.refusedBy\(prepared\.photoIds, outcome\)\)/
    )
    // The ready photos go to the launcher with the text.
    assert.match(windowSend, /heldOf\([\s\S]*?photos\.toHold\s*\)/)
  })
})
