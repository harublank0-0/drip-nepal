import { readFile, readdir } from 'node:fs/promises'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import { MEDIA_UPLOAD_LIMITS } from '#shared/constants/limits'

/*
 * The composer's photos as their sources say them (docs/08 §3.1 "Photos in chat", §4.3 `Composer`,
 * `PhotoAttachments`; docs/09 §13.12 rules 9, 13 and 15; chat part C5). What the photos do, state
 * by state and refusal by refusal, is the pure state machine's (`tests/unit/ui/chat_photos.spec.ts`,
 * T-UI-078); what the browser draws, focuses and announces is the pull request's browser pass. This
 * file reads the sources for the rest, which no unit test can see:
 *
 * - T-UI-078: the file input takes exactly the three image types, several at once, and never
 *   `capture`; the photo modules write nothing to the browser's storage or the address and log
 *   nothing; every object URL they make is revoked; the presigned address is never kept in state,
 *   announced or drawn; the chosen file reaches `shrinkPhoto` only and the PUT sends the photo made
 *   smaller from the state; a guest's upload and finish go through `guestPress` and the check does
 *   not; no photo call goes through the window's `useApiMutation`; the clock ticks at least every
 *   2 seconds; Send takes the photos' gate and ties its line to it; and "Add photos" shows only
 *   where `canAttach` allows.
 * - T-UI-012: the launcher imports no photo module but types, and no page imports the composer's.
 * - T-UI-075: the window hands the launcher the ready photos with the text, takes back what it
 *   held, clears the photos a send took, and drops a guest's chat on a photo's 401 or 404.
 */

const read = (path: string) => readFile(app.makePath(path), 'utf8')

// The source without its comments, so a rule about code is not tripped by the prose that explains it.
const code = (source: string) =>
  source.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '')

const count = (source: string, pattern: RegExp) => source.match(pattern)?.length ?? 0

const CALLS = 'inertia/lib/chat_photo_calls.ts'
const HOOK = 'inertia/hooks/use_chat_photos.ts'
const STRIP = 'inertia/components/chat/photo_attachments.tsx'
const SHRINK = 'inertia/lib/shrink_photo.ts'
const COMPOSER = 'inertia/components/chat/composer.tsx'
const WINDOW = 'inertia/components/chat/chat_window.tsx'
const WINDOW_HOOK = 'inertia/hooks/use_chat_conversation.ts'
const SELLER_HOOK = 'inertia/hooks/use_inbox_thread.ts'
const SELLER_THREAD = 'inertia/components/seller/inbox_thread.tsx'
const LAUNCHER = 'inertia/components/chat/chat_launcher.tsx'

// The modules of the composer's photos, which hold what is chosen and what goes up.
const PHOTO_MODULES = [CALLS, HOOK, STRIP, SHRINK]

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

  test('T-UI-078 every object URL that a photo module makes is revoked', async ({ assert }) => {
    let made = 0
    for (const path of PHOTO_MODULES) {
      const source = code(await read(path))
      const created = count(source, /URL\.createObjectURL\(/g)
      made += created
      if (created > 0) {
        assert.isAtLeast(count(source, /URL\.revokeObjectURL\(/g), created, path)
      }
    }
    // The tiles' previews and the fallback decode make theirs.
    assert.isAtLeast(made, 2)
    // The hook revokes a preview when its photo leaves and all of them when it unmounts.
    const hook = code(await read(HOOK))
    assert.isAtLeast(count(hook, /URL\.revokeObjectURL\(/g), 2)
  })

  test('T-UI-078 the presigned address serves its one PUT and is never kept, announced or drawn', async ({
    assert,
  }) => {
    for (const path of [HOOK, STRIP, COMPOSER, WINDOW_HOOK, SELLER_HOOK]) {
      assert.notInclude(code(await read(path)), 'upload_url', path)
    }
    const calls = code(await read(CALLS))
    // Read from the answer once, and handed back to the caller of `create` only.
    assert.equal(count(calls, /upload_url/g), 2)
    assert.notMatch(calls, /useState|useRef|announce/)
    const hook = code(await read(HOOK))
    // Taken from the answer and given to `putPhoto`, and to nothing else.
    assert.equal(count(hook, /\bputUrl\b/g), 2)
    assert.match(hook, /putPhoto\(\s*putUrl,\s*headers,\s*blob,/)
    assert.notMatch(hook, /announce\([^)]*(putUrl|headers)/)
  })

  test('T-UI-078 the chosen file goes to shrinkPhoto only, and the PUT sends the photo made smaller from the state', async ({
    assert,
  }) => {
    const hook = code(await read(HOOK))
    assert.equal(count(hook, /shrinkPhoto\(/g), 1)
    assert.include(hook, 'shrinkPhoto(file)')
    // The file is taken from where `choose` keeps it once, for its shrink.
    assert.equal(count(hook, /files\.current\.get\(/g), 1)
    assert.equal(count(hook, /putPhoto\(/g), 1)
    assert.include(hook, 'const blob = photo.blob')
    const calls = code(await read(CALLS))
    assert.match(calls, /export function putPhoto\([\s\S]*?blob: ShrunkBlob,/)
    assert.include(calls, 'request.send(blob)')
    // The upload's body is the photo made smaller: a JPEG of its own size.
    assert.include(calls, 'return { mime: SHRINK_TYPE, bytes: blob.size }')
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
      calls.indexOf('export function putPhoto')
    )
    assert.notMatch(shop, /pressed\(|guestPress/)
    // The window gives a guest's calls the window's own press tools.
    const windowHook = code(await read(WINDOW_HOOK))
    assert.match(windowHook, /customerPhotoCalls\(\s*id,\s*signedIn \? null : pressIo\(/)
  })

  test('T-UI-078 no photo call goes through the window’s useApiMutation', async ({ assert }) => {
    for (const path of [CALLS, HOOK]) {
      const source = code(await read(path))
      assert.notMatch(source, /useApiMutation|mutation\.run/, path)
    }
    const calls = code(await read(CALLS))
    // Each of the six goes through `apiCall` with its own `AbortSignal`.
    assert.equal(count(calls, /apiCall\(/g), 6)
    assert.equal(count(calls, /client\.request\('\w*ChatPhoto',\s*\{[^}]*\}[^}]*signal,/g), 6)
    for (const path of [WINDOW_HOOK, SELLER_HOOK]) {
      assert.notMatch(code(await read(path)), /client\.request\('\w*ChatPhoto'/, path)
    }
  })

  test('T-UI-078 the clock ticks at least every 2 seconds while a photo is on its way or held', async ({
    assert,
  }) => {
    const hook = code(await read(HOOK))
    assert.include(hook, 'const TICK_MS = Math.min(1000, POLL_EVERY_MS)')
    assert.match(
      hook,
      /window\.setInterval\(\(\) => \{\s*apply\(\{ type: 'poll_tick', now: Date\.now\(\) \}\)/
    )
    assert.match(hook, /\}, TICK_MS\)/)
  })

  test('T-UI-078 Send takes the photos’ gate, and the line that says why is tied to it', async ({
    assert,
  }) => {
    const composer = code(await read(COMPOSER))
    assert.include(composer, "fix_failed: 'chat.photos.fix_failed'")
    assert.include(composer, "wait_limit: 'chat.photos.wait_limit'")
    assert.include(composer, "wait_upload: 'chat.photos.wait_upload'")
    assert.include(composer, "gate === undefined ? !draft.empty : gate === 'ok'")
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
    // Both sides send through the gate, with the photos in the strip's order.
    for (const path of [WINDOW_HOOK, SELLER_HOOK]) {
      const source = code(await read(path))
      assert.include(source, "photos.gate(draft, mutation.pending) !== 'ok'", path)
      assert.match(source, /sendBody\([^)]*photoIds\)/, path)
    }
    // A start that reuses the chat carries the photos too.
    assert.match(code(await read(WINDOW_HOOK)), /startBody\([^)]*prepared\.photoIds\s*\)/)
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
      assert.match(source, /photos=\{\s*attachable\s*\?\s*photoSlot\(/)
    }
    const strip = code(await read(STRIP))
    // Remove and "Add photos" wait while a send runs, so what goes is what shows.
    assert.equal(count(strip, /aria-disabled=\{sending \|\| undefined\}/g), 2)
  })
})

test.group('T-UI-012 the photo modules load with the window and the seller’s page only', () => {
  test('T-UI-012 the launcher imports no photo module but types, and no page imports the composer’s photos', async ({
    assert,
  }) => {
    const photoModule =
      /chat_photos|photo_shrink|shrink_photo|chat_photo_calls|use_chat_photos|photo_attachments|message_photos|photo_viewer|thread_photos/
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
        /photo_attachments|use_chat_photos|chat_photo_calls|shrink_photo/,
        page
      )
    }
  })
})

test.group('T-UI-075 what the launcher keeps of the photos', () => {
  test('T-UI-075 the window hands the launcher the ready photos, takes back what it held, and drops a guest’s chat on a photo’s 401 or 404', async ({
    assert,
  }) => {
    const windowHook = code(await read(WINDOW_HOOK))
    assert.include(windowHook, 'held: held?.photos')
    assert.equal(count(windowHook, /heldOf\([\s\S]*?photos\.toHold\s*\)/g), 2)
    // A start and a send that worked clear the photos they took from the strip.
    assert.equal(count(windowHook, /photos\.sent\(prepared\.photoIds\)/g), 2)
    assert.include(windowHook, 'onLost: () => dropChat(lostNotice)')
    // The first read settles the chat before held photos come back or go.
    assert.include(
      windowHook,
      "conversationId: phase === 'ready' || phase === 'signed_out' ? conversationId : undefined"
    )
    const hook = code(await read(HOOK))
    assert.include(hook, 'const held = before.known ? [] : heldAtOpen')
    assert.include(hook, 'box.known ? readyForHold(box.photos) : heldAtOpen')
  })
})
