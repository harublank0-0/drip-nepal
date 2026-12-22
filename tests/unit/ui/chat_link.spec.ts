import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'
import {
  afterVisit,
  createChatToOpen,
  emailsShows,
  linkShows,
  openShows,
  stopShows,
  tokenOf,
  type LinkState,
  type VisitEnd,
} from '#shared/ui/chat_link'
import { createOpenOnce } from '#shared/ui/chat_reads'
import type { Refusal } from '#shared/ui/guest_chat'
import { EMAIL_GAP_WORDS, LINK_LIFE_WORDS } from '#tests/support/chat_words'

/*
 * T-UI-076 (docs/08 §3.1 "The pages of chat's emails", §4.3 `ChatLauncher`; docs/09 §13.12 rule
 * 14; 02 J-21 step 9, J-22 step 10; chat part C4): the pages that chat's emails link, with no
 * browser. What each refusal of the two presses shows (`openShows`, `stopShows`), the token that a
 * page reads from its own address, what each page shows for its state (`linkShows`,
 * `emailsShows`), and the chat that opens by itself, once and only when it is on the page
 * (`createChatToOpen`, `createOpenOnce`), and how the press's visit to `/messages` ends
 * (`afterVisit`). The press sent again after a 401 or a stale 403 is `guest_chat.spec.ts`'s, and
 * the pages in the server's HTML are in the functional `chat_link.spec.ts` of `messaging`. The
 * second half reads the sources, as T-UI-072 and T-UI-075 do, for what no rule above can show:
 * which words each page uses, that the token and the conversation's ID are never in an address, a
 * storage or a `return_to`, that nothing is pressed before the script has loaded, and that the
 * pages and the list are wired to the rules above. What the browser does with them (the window
 * that opens once, the focus, the announcements, the visit that fails) is a browser check, in
 * Chromium and WebKit at 320, 390 and 1280 px, in both themes, and is not claimed here. Comments
 * are removed before a source is read.
 */

const refusal = (code: string, status?: number): Refusal => ({ code, status })

test.group('T-UI-076 what a refused press on the link shows', () => {
  test('T-UI-076 each refusal of openChatLink has its own words, and a 404 reads the page again', ({
    assert,
  }) => {
    const cases: { answer: 'offline' | Refusal; expected: ReturnType<typeof openShows> }[] = [
      { answer: refusal('RATE_LIMITED', 429), expected: 'wait' },
      { answer: refusal('PROVIDER_UNAVAILABLE', 503), expected: 'paused' },
      { answer: refusal('NOT_FOUND', 404), expected: 'read_again' },
      { answer: 'offline', expected: 'failed' },
      { answer: refusal('INTERNAL', 500), expected: 'failed' },
      { answer: refusal('VALIDATION_FAILED', 422), expected: 'failed' },
      { answer: refusal('SHOP_NOT_ACTIVE', 403), expected: 'failed' },
      // A 401 or a stale 403 that reaches here without the second refusal has no words of its own.
      { answer: refusal('UNAUTHENTICATED', 401), expected: 'failed' },
      { answer: refusal('FORBIDDEN', 403), expected: 'failed' },
    ]
    for (const { answer, expected } of cases) {
      const name = typeof answer === 'string' ? answer : answer.code
      assert.equal(openShows(answer, false), expected, name)
    }
  })

  test('T-UI-076 two refusals of one press, a 401 or a stale 403 each, say that the browser keeps no cookies', ({
    assert,
  }) => {
    // `guestPress` gives the flag only for these two answers (see `guest_chat.spec.ts`), so no other is paired with it.
    for (const answer of [
      refusal('UNAUTHENTICATED', 401),
      refusal('FORBIDDEN', 403),
    ] as Refusal[]) {
      assert.equal(openShows(answer, true), 'cookies', answer.code)
    }
  })

  test('T-UI-076 each refusal of setChatEmails has its own words, and a 404 takes the button away', ({
    assert,
  }) => {
    assert.equal(stopShows(refusal('RATE_LIMITED', 429)), 'wait')
    assert.equal(stopShows(refusal('NOT_FOUND', 404)), 'not_open')
    for (const answer of [
      'offline',
      refusal('INTERNAL', 500),
      refusal('VALIDATION_FAILED', 422),
      refusal('FORBIDDEN', 403),
      // The stop takes no chat switch and no session, so neither of these is its own.
      refusal('PROVIDER_UNAVAILABLE', 503),
      refusal('UNAUTHENTICATED', 401),
    ] as ('offline' | Refusal)[]) {
      assert.equal(stopShows(answer), 'failed', typeof answer === 'string' ? answer : answer.code)
    }
  })
})

test.group('T-UI-076 the token of a page is read from its own address', () => {
  const TOKEN =
    '0f1e2d3c-4b5a-4968-8776-655443322110.1790000000.abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOP-_'

  test('T-UI-076 the open page and the stop page each take the token of their own path, with a query or a fragment after it dropped', ({
    assert,
  }) => {
    assert.equal(tokenOf(`/messages/open/${TOKEN}`, 'open'), TOKEN)
    assert.equal(tokenOf(`/messages/open/${TOKEN}?utm=1`, 'open'), TOKEN)
    assert.equal(tokenOf(`/messages/emails/c.${TOKEN}`, 'emails'), `c.${TOKEN}`)
    assert.equal(tokenOf(`/messages/emails/${TOKEN}#top`, 'emails'), TOKEN)
  })

  test('T-UI-076 the router drops one slash at the end of the path, so a page opened with it finds its token too', ({
    assert,
  }) => {
    assert.equal(tokenOf(`/messages/open/${TOKEN}/`, 'open'), TOKEN)
    assert.equal(tokenOf(`/messages/open/${TOKEN}/?utm=1`, 'open'), TOKEN)
    assert.equal(tokenOf(`/messages/emails/c.${TOKEN}/`, 'emails'), `c.${TOKEN}`)
    assert.equal(tokenOf(`/messages/emails/${TOKEN}/#top`, 'emails'), TOKEN)
    // One slash and no more.
    assert.isNull(tokenOf(`/messages/open/${TOKEN}//`, 'open'))
    assert.isNull(tokenOf(`/messages/emails/${TOKEN}//`, 'emails'))
  })

  test('T-UI-076 another address, a path of the other page, an empty segment, a longer path or a longer prefix gives none', ({
    assert,
  }) => {
    assert.isNull(tokenOf('/messages', 'open'))
    assert.isNull(tokenOf('/messages/open/', 'open'))
    assert.isNull(tokenOf('/messages/open', 'open'))
    assert.isNull(tokenOf(`/messages/open/${TOKEN}/more`, 'open'))
    assert.isNull(tokenOf('/messages/open/x/y', 'open'))
    assert.isNull(tokenOf(`/messages/emails/${TOKEN}/more`, 'emails'))
    assert.isNull(tokenOf(`/messages/emails/${TOKEN}`, 'open'))
    assert.isNull(tokenOf(`/messages/open/${TOKEN}`, 'emails'))
    assert.isNull(tokenOf(`/account/messages/open/${TOKEN}`, 'open'))
    assert.isNull(tokenOf('', 'open'))
  })

  test('T-UI-076 a percent-escaped dot is read as the server reads it, and a broken escape gives none', ({
    assert,
  }) => {
    assert.equal(tokenOf('/messages/open/a%2Eb', 'open'), 'a.b')
    assert.isNull(tokenOf('/messages/open/%E0%A4%A', 'open'))
  })
})

test.group('T-UI-076 what the page of the link shows for its state', () => {
  const STATES: LinkState[] = ['ready', 'sign_in', 'other_account', 'paused', 'not_open']

  test('T-UI-076 the server’s state stands for a page that names its shop', ({ assert }) => {
    for (const state of STATES) {
      const shown = linkShows({ state, shopName: 'Sita Fashion', signedIn: false, refused: false })
      assert.equal(shown.state, state)
    }
  })

  test('T-UI-076 "This link opens only this chat." is for a visitor without an account, in `ready` only', ({
    assert,
  }) => {
    for (const state of STATES) {
      for (const signedIn of [false, true]) {
        const shown = linkShows({ state, shopName: 'Sita Fashion', signedIn, refused: false })
        assert.equal(shown.only, state === 'ready' && !signedIn, `${state} ${signedIn}`)
      }
    }
  })

  test('T-UI-076 a press answered 404 turns a page that still says `ready` into `not_open`, and no other state', ({
    assert,
  }) => {
    const refused = (state: LinkState) =>
      linkShows({ state, shopName: 'Sita Fashion', signedIn: false, refused: true })
    assert.deepEqual(refused('ready'), { state: 'not_open', only: false })
    // The page read its state again and it said something else: that is what the reader sees.
    for (const state of ['sign_in', 'other_account', 'paused', 'not_open'] as LinkState[]) {
      assert.equal(refused(state).state, state)
    }
  })

  test('T-UI-076 a state that names a shop but holds no name is `not_open`, so no word of the page is missing its shop', ({
    assert,
  }) => {
    for (const state of ['ready', 'sign_in', 'other_account', 'paused'] as LinkState[]) {
      const shown = linkShows({ state, shopName: null, signedIn: false, refused: false })
      assert.deepEqual(shown, { state: 'not_open', only: false }, state)
    }
    const gone = linkShows({ state: 'not_open', shopName: null, signedIn: false, refused: false })
    assert.equal(gone.state, 'not_open')
  })
})

test.group('T-UI-076 what the page of the stop link shows', () => {
  test('T-UI-076 a known link shows its side and its shop', ({ assert }) => {
    for (const side of ['customer', 'shop'] as const) {
      assert.deepEqual(
        emailsShows({ state: 'known', side, shopName: 'Sita Fashion', refused: false }),
        { state: 'known', side, shopName: 'Sita Fashion' }
      )
    }
  })

  test('T-UI-076 a link that is not known, a press answered 404 and a token that names no side or no shop show that the link does not work any more', ({
    assert,
  }) => {
    const gone = { state: 'not_open' }
    assert.deepEqual(
      emailsShows({ state: 'not_open', side: null, shopName: null, refused: false }),
      gone
    )
    assert.deepEqual(
      emailsShows({ state: 'known', side: 'shop', shopName: 'Sita Fashion', refused: true }),
      gone
    )
    assert.deepEqual(
      emailsShows({ state: 'known', side: null, shopName: 'Sita Fashion', refused: false }),
      gone
    )
    assert.deepEqual(
      emailsShows({ state: 'known', side: 'customer', shopName: null, refused: false }),
      gone
    )
  })
})

test.group('T-UI-076 the chat that opens by itself', () => {
  test('T-UI-076 the chat to open is none until a press sets it, and is forgotten by the list', ({
    assert,
  }) => {
    const store = createChatToOpen()
    assert.isNull(store.chatToOpen())
    store.openNext('chat-1')
    assert.equal(store.chatToOpen(), 'chat-1')
    store.forgetChatToOpen()
    assert.isNull(store.chatToOpen())
    // A second forget, as an effect that runs twice makes, changes nothing.
    store.forgetChatToOpen()
    assert.isNull(store.chatToOpen())
  })

  test('T-UI-076 a list that is told is told once for each change, and not after it has unsubscribed', ({
    assert,
  }) => {
    const store = createChatToOpen()
    let told = 0
    const stop = store.subscribe(() => {
      told += 1
    })
    store.openNext('chat-1')
    store.openNext('chat-1')
    assert.equal(told, 1, 'the same chat set again is no change')
    store.forgetChatToOpen()
    store.forgetChatToOpen()
    assert.equal(told, 2)
    stop()
    store.openNext('chat-2')
    assert.equal(told, 2)
  })

  test('T-UI-076 two stores share nothing, so no page leaves a chat for another one', ({
    assert,
  }) => {
    const first = createChatToOpen()
    const second = createChatToOpen()
    first.openNext('chat-1')
    assert.isNull(second.chatToOpen())
  })

  test('T-UI-076 a launcher acts on `openOnMount` the first time it is true, and never again', ({
    assert,
  }) => {
    const never = createOpenOnce()
    assert.isFalse(never(false))
    assert.isFalse(never(false))

    const once = createOpenOnce()
    assert.isFalse(once(false), 'not while it is false')
    assert.isTrue(once(true), 'the first time it is true')
    // The window has closed, or the launcher renders again: the prop is still true, and nothing opens.
    assert.isFalse(once(true))
    assert.isFalse(once(false))
    assert.isFalse(once(true), 'not when it turns true again')
    // Each launcher has its own: a row that comes back is a new one.
    assert.isTrue(createOpenOnce()(true))
  })

  test('T-UI-076 the chat opens once: the list that draws it opens it, and no list drawn later does, whatever happens to its rows', ({
    assert,
  }) => {
    const memory = createChatToOpen()
    // What `ConversationList` does with it: a draw reads it (the snapshot) and gives `openOnMount` to the
    // row of that chat; the launchers act in this commit's effects; then the list forgets it.
    const draw = (rows: string[], launchers: Map<string, (openOnMount: boolean) => boolean>) => {
      const toOpen = memory.chatToOpen()
      const opened: string[] = []
      for (const id of rows) {
        if (!launchers.has(id)) launchers.set(id, createOpenOnce())
        if (launchers.get(id)!(id === toOpen)) opened.push(id)
      }
      // The effect of the list, after the launchers'.
      if (toOpen !== null) memory.forgetChatToOpen()
      return opened
    }
    const rows = ['chat-2', 'chat-1', 'chat-3']
    memory.openNext('chat-1')

    // The page that the press visited: its list opens that chat, and no other.
    const launchers = new Map<string, (openOnMount: boolean) => boolean>()
    assert.deepEqual(draw(rows, launchers), ['chat-1'])
    assert.isNull(memory.chatToOpen())
    // The same list drawn again (a read, a close, the tab shown again): nothing.
    assert.deepEqual(draw(rows, launchers), [])
    assert.deepEqual(draw([...rows], launchers), [])
    // A row that comes back, as a new launcher, and a list that is drawn from nothing: nothing.
    assert.deepEqual(draw(['chat-1'], new Map()), [])
    assert.deepEqual(draw(rows, new Map()), [])
    // A chat that is not on the page matches no row, opens nothing, and is forgotten all the same.
    memory.openNext('chat-9')
    assert.deepEqual(draw(rows, new Map()), [])
    assert.isNull(memory.chatToOpen())
    assert.deepEqual(draw(['chat-9'], new Map()), [])
  })
})

test.group('T-UI-076 how the press’s visit to `/messages` ends', () => {
  const ran = { cancelled: false, interrupted: false }

  // The memory with the router's one-shot, as the page passes them in.
  function world() {
    const memory = createChatToOpen()
    memory.openNext('chat-1')
    const waiting: (() => void)[] = []
    const input = (end: VisitEnd, path: string) => ({
      end,
      path,
      forgetChatToOpen: memory.forgetChatToOpen,
      afterNextVisit: (forget: () => void) => {
        waiting.push(forget)
      },
    })
    // The next visit starts: what was left to do on it is done once.
    const nextVisitStarts = () => waiting.splice(0).forEach((forget) => forget())
    return { memory, input, waiting, nextVisitStarts }
  }

  test('T-UI-076 a visit that came to the list leaves the chat for the list, and forgets it when the next visit starts, if the list never took it', ({
    assert,
  }) => {
    const { memory, input, waiting, nextVisitStarts } = world()
    assert.equal(afterVisit(input(ran, '/messages')), 'listed')
    // Not forgotten yet: the list may not have been drawn, and it takes the chat when it is.
    assert.equal(memory.chatToOpen(), 'chat-1')
    assert.lengthOf(waiting, 1)
    // A list with no chats drew nothing to open: the next visit puts an end to it.
    nextVisitStarts()
    assert.isNull(memory.chatToOpen())
    assert.lengthOf(waiting, 0)
  })

  test('T-UI-076 a visit that the reader cut short with another says nothing and forgets the chat at once', ({
    assert,
  }) => {
    for (const end of [
      { cancelled: true, interrupted: false },
      { cancelled: false, interrupted: true },
      { cancelled: true, interrupted: true },
    ]) {
      const { memory, input, waiting } = world()
      // Even when the address is already the list's.
      for (const path of ['/messages/open/token', '/messages', '/account']) {
        memory.openNext('chat-1')
        assert.equal(afterVisit(input(end, path)), 'left', `${JSON.stringify(end)} ${path}`)
        assert.isNull(memory.chatToOpen(), `${JSON.stringify(end)} ${path}`)
      }
      assert.lengthOf(waiting, 0)
    }
  })

  test('T-UI-076 a visit that left the reader on the link’s page forgets the chat and says that it failed, so the press can be made again', ({
    assert,
  }) => {
    for (const path of ['/messages/open/0f1e2d3c', '/messages/open/x?y=1', '/']) {
      const { memory, input, waiting } = world()
      assert.equal(afterVisit(input(ran, path)), 'failed', path)
      assert.isNull(memory.chatToOpen(), path)
      assert.lengthOf(waiting, 0, path)
    }
  })

  test('T-UI-076 a chat that was forgotten is not opened by a list drawn after the visit that failed', ({
    assert,
  }) => {
    const { memory, input } = world()
    afterVisit(input(ran, '/messages/open/token'))
    // The reader finds the list by the menu: nothing is there to open.
    assert.isNull(memory.chatToOpen())
  })
})

// ---- the sources --------------------------------------------------------------------------------

const root = fileURLToPath(new URL('../../../inertia/', import.meta.url))
const shared = fileURLToPath(new URL('../../../shared/', import.meta.url))
const lang = fileURLToPath(new URL('../../../resources/lang/en/', import.meta.url))

const withoutComments = (source: string) =>
  source
    .replaceAll(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replaceAll(/(?<=^|[\s{(])\/\*[\s\S]*?\*\//gm, '')
    .replaceAll(/^\s*\/\/.*$/gm, '')

const read = (path: string) => withoutComments(readFileSync(root + path, 'utf8'))
const readShared = (path: string) => withoutComments(readFileSync(shared + path, 'utf8'))
const chatCatalog = () =>
  JSON.parse(readFileSync(`${lang}chat.json`, 'utf8')) as Record<string, string>

const LINK = 'pages/storefront/chat_link.tsx'
const EMAILS = 'pages/storefront/chat_emails.tsx'
// Where an ID or a token could reach the browser's storage, a log or the history.
const LEAKS =
  /localStorage|sessionStorage|indexedDB|document\.cookie|window\.name|useRemember|\bconsole\.|\blogger\b|setItem\(|history\.(pushState|replaceState)|cookieStore/
// Where one could be written to the address: the launcher reads `location.search` for its `return_to`, which is why no window opens on the link page.
const ADDRESS_WRITES = /location\.(href|hash|assign|replace)\b|location\s*=|window\.history/

function sourceFiles(dir: string, files: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) sourceFiles(path, files)
    else if (/\.tsx?$/.test(entry.name)) files.push(path)
  }
  return files
}

test.group('T-UI-076 the words of the two pages and of the steps', () => {
  test('T-UI-076 the words of both pages are the approved ones', ({ assert }) => {
    const chat = chatCatalog()
    const words: Record<string, string> = {
      'link.title': 'Open your chat',
      'link.heading': 'Your chat with {shop}',
      'link.ready': '{shop} answered you. Open the chat to read it on this device.',
      'link.only': 'This link opens only this chat.',
      'link.open': 'Open the chat',
      'link.opening': 'Opening…',
      'link.sign_in_body': 'This chat is in an account now. Sign in to read it.',
      'link.other_account':
        "This chat isn't in the account you're signed in to. Sign out, then open the link in the email again.",
      'link.not_open_heading': "This link doesn't open a chat any more",
      'link.not_open': `It may be more than ${LINK_LIFE_WORDS} old. Your chats are under Messages: sign in, or continue with a code sent to your email.`,
      'link.messages': 'Go to Messages',
      'emails.title': 'Chat emails',
      'emails.heading_customer': 'Emails about your chat with {shop}',
      'emails.heading_shop': 'Chat emails for {shop}',
      'emails.on_customer': "We email you when {shop} answers and you haven't read it.",
      'emails.on_shop': `We email the owner and the shop's contact address when messages stay unread, at most ${EMAIL_GAP_WORDS}.`,
      'emails.off_customer':
        'Emails about this chat are stopped. The shop can still answer you in the chat.',
      'emails.off_shop':
        "Chat emails are stopped for the owner and the shop's contact address. New messages still show in your seller area.",
      'emails.stop_customer': 'Stop emails about this chat',
      'emails.stop_shop': 'Stop chat emails',
      'emails.start': 'Turn emails back on',
      'emails.saving': 'Saving…',
      'emails.keep': 'Keep the email that brought you here if you may want to turn them back on.',
      'emails.not_open': "This link doesn't work any more.",
      // The words of the steps and of the close that chat part C4 changed.
      'guest.email_help':
        "We'll email you here if the shop answers while you're away. The shop sees your name, never your email.",
      'code.help': 'Use the newest code if you asked more than once.',
      'code.incorrect': "That code didn't work. Use the newest code, or ask for another one.",
      'code.sent_again':
        "If you've chatted with us using this email, we've sent a new code. Use the newest code.",
      'close.body':
        "This browser won't open them again without a code or a link from one of our emails; nothing is deleted.",
    }
    for (const [key, text] of Object.entries(words)) assert.equal(chat[key], text, key)
  })

  test('T-UI-076 the paused, cookie and failure notices of the link page are the words that exist already', ({
    assert,
  }) => {
    const page = read(LINK)
    for (const key of ['chat.composer.paused', 'chat.guest.cookies', 'chat.code.failed']) {
      assert.include(page, `t('${key}')`, key)
    }
    const chat = chatCatalog()
    assert.equal(chat['composer.paused'], 'Chat is paused. Try again later.')
    assert.equal(chat['code.failed'], "That didn't work. Check your connection and try again.")
  })

  test('T-UI-076 the pages say nothing about any chat’s text, an order or a customer', ({
    assert,
  }) => {
    for (const path of [LINK, EMAILS]) {
      assert.notMatch(
        read(path),
        /\b(preview|last_message|order_number|guest_email|customer_name)\b/,
        path
      )
    }
  })
})

test.group('T-UI-076 the page of the link', () => {
  test('T-UI-076 it presses through `guestPress` with the cookie rule, in a mutation that never visits the sign-in page, and sends the token it read from its own address', ({
    assert,
  }) => {
    const page = read(LINK)
    assert.include(page, "const token = tokenOf(url, 'open')")
    assert.match(page, /guestPress\(\{\s*call: 'open_link',/)
    assert.include(page, "client.request('openChatLink', { body: { token }")
    assert.include(page, 'io: pressIo(undefined, () => !mounted.current)')
    assert.include(page, 'useApiMutation({ signInOnUnauthenticated: false })')
    assert.include(page, 'mutation.run(pressed.run)')
    // What the refusal shows is decided by the rule, with the press's own cookie flag.
    assert.match(
      page,
      /openShows\(\s*'offline' in outcome \? 'offline' : outcome\.problem,\s*pressed\.trail\.cookies\s*\)/
    )
  })

  test('T-UI-076 the token is used in three places only: read, checked, and sent in the body', ({
    assert,
  }) => {
    for (const [path, form] of [
      [LINK, 'body: { token }'],
      [EMAILS, 'body: { token, stopped: wanted }'],
    ] as const) {
      const source = read(path)
      assert.lengthOf(source.match(/\btoken\b/g) ?? [], 3, path)
      assert.include(source, 'token === null', path)
      assert.include(source, form, path)
    }
  })

  test('T-UI-076 the page is wired as the rules say: the 200 keeps the ID in memory and visits `/messages` with `replace`, and the end of the visit is `afterVisit`', ({
    assert,
  }) => {
    const page = read(LINK)
    assert.lengthOf(page.match(/\bconversation_id\b/g) ?? [], 1)
    assert.include(page, 'openNext(outcome.data.data.conversation_id)')
    assert.match(page, /router\.visit\('\/messages', \{\s*replace: true,/)
    // The memory is set before the visit, so that the list the visit renders finds it.
    assert.isBelow(page.indexOf('openNext('), page.indexOf("router.visit('/messages'"))
    // The one visit and the one read this page makes: nothing else is sent to an address.
    assert.lengthOf(page.match(/router\.visit\(/g) ?? [], 1)
    assert.lengthOf(page.match(/router\.reload\(/g) ?? [], 1)
    assert.notMatch(page, /router\.(replace|push|get|post|put|patch|delete)\(/)
    // What the visit's end does is the rule's; the router's one-shot on the next visit is passed in.
    assert.match(
      page,
      /afterVisit\(\{\s*end: visit,\s*path: window\.location\.pathname,\s*forgetChatToOpen,\s*afterNextVisit: \(forget\) => \{\s*const off = router\.on\('start', \(\) => \{\s*off\(\)\s*forget\(\)\s*\}\)\s*\},\s*\}\)/
    )
    assert.include(page, "if (came === 'failed') setNotice('failed')")
    // An error page and no answer are dropped by the visit and by the read, as the list's reads do,
    // so neither takes the page's place.
    assert.lengthOf(page.match(/onHttpException: \(\) => false/g) ?? [], 2)
    assert.lengthOf(page.match(/onNetworkError: \(\) => false/g) ?? [], 2)
  })

  test('T-UI-076 neither the ID nor the token is written to the address, the storage or a `return_to`, and the only `return_to` is the Messages page', ({
    assert,
  }) => {
    // The files that the token passes through are read too: the press, its I/O and its mutation.
    for (const path of [
      LINK,
      EMAILS,
      'lib/chat_to_open.ts',
      'lib/guest_press.ts',
      'lib/api.ts',
      'hooks/use_api_mutation.ts',
      'components/chat/conversation_list.tsx',
      'components/chat/chat_launcher.tsx',
    ]) {
      assert.notMatch(read(path), LEAKS, path)
    }
    for (const path of [
      LINK,
      EMAILS,
      'lib/chat_to_open.ts',
      'lib/guest_press.ts',
      'lib/api.ts',
      'hooks/use_api_mutation.ts',
      'components/chat/conversation_list.tsx',
    ]) {
      assert.notMatch(read(path), ADDRESS_WRITES, path)
    }
    // The one exception: the mutation writes the page's own address into a `return_to` for a 401 and
    // for a missing enrolment. Both pages switch the 401 off (`signInOnUnauthenticated: false`), and
    // neither operation can answer the enrolment (only the admin middleware does).
    const mutation = read('hooks/use_api_mutation.ts')
    assert.lengthOf(mutation.match(/return_to/g) ?? [], 2)
    assert.include(
      mutation,
      'if (signInOnUnauthenticated) router.visit(`/login?return_to=${here}`)'
    )
    assert.include(mutation, 'router.visit(`/mfa?return_to=${here}`)')
    for (const path of [LINK, EMAILS]) {
      assert.include(read(path), 'useApiMutation({ signInOnUnauthenticated: false })', path)
    }
    assert.notMatch(readShared('ui/chat_link.ts'), LEAKS)
    // The pathname is read, never written; no address is built from the token or the ID.
    const page = read(LINK)
    assert.lengthOf(page.match(/window\.location\./g) ?? [], 1)
    assert.include(page, 'path: window.location.pathname,')
    assert.lengthOf(page.match(/return_to/g) ?? [], 1)
    assert.include(page, "`/login?return_to=${encodeURIComponent('/messages')}`")
    assert.notMatch(page, /href=\{[^}]*\b(token|url)\b/)
    assert.notMatch(page, /\$\{[^}]*\b(token|conversation_id)\b[^}]*\}/)
    assert.notMatch(read(EMAILS), /return_to|router\.(visit|reload|push|get)/)
  })

  test('T-UI-076 every button of the two pages is 44 px high and the width of the screen on a phone', ({
    assert,
  }) => {
    // The button that presses, the link made a button to sign in, and the one to Messages.
    for (const [path, buttons] of [
      [LINK, 3],
      [EMAILS, 1],
    ] as const) {
      const source = read(path)
      assert.lengthOf(source.match(/<Button\b/g) ?? [], buttons, path)
      assert.lengthOf(source.match(/\$\{TOUCH_BUTTON\} w-full sm:w-auto/g) ?? [], buttons, path)
    }
    assert.include(read('lib/forms.ts'), "export const TOUCH_BUTTON = 'h-11 px-6 text-base'")
  })

  test('T-UI-076 the chat window never opens on this page', ({ assert }) => {
    const page = read(LINK)
    assert.notMatch(page, /chat_launcher|ChatLauncher|chat_window|ChatWindow|openOnMount/)
  })

  test('T-UI-076 it is a page of its own: one `h1`, no index, no referrer, and the words of 08 §3.1', ({
    assert,
  }) => {
    const page = read(LINK)
    assert.lengthOf(page.match(/<h1\b/g) ?? [], 1)
    assert.match(page, /<h1\s+ref=\{heading\}\s+tabIndex=\{-1\}/)
    assert.include(page, '<PageSeo canonical={seo.canonical} noindex />')
    assert.include(page, '<meta name="referrer" content="no-referrer" />')
    assert.include(page, "<Head title={t('chat.link.title')}>")
    for (const key of [
      'chat.link.heading',
      'chat.link.ready',
      'chat.link.only',
      'chat.link.open',
      'chat.link.opening',
      'chat.link.sign_in_body',
      'chat.link.other_account',
      'chat.link.not_open_heading',
      'chat.link.not_open',
      'chat.link.messages',
    ]) {
      assert.include(page, `t('${key}'`, key)
    }
  })

  test('T-UI-076 the button waits for the script, keeps the focus while it works and has one press at a time', ({
    assert,
  }) => {
    const page = read(LINK)
    // The text is in the server's HTML; the button is dimmed and does nothing until the page has hydrated.
    assert.include(page, "import { useHydrated } from '~/hooks/use_hydrated'")
    assert.include(page, 'aria-disabled={!hydrated || working || waiting || undefined}')
    assert.notMatch(page, /(?<![-\w])disabled=/)
    assert.match(page, /if \(!hydrated \|\| busy\.current \|\| mutation\.retryIn > 0\) return/)
    assert.match(page, /busy\.current = true\s*setWorking\(true\)\s*setNotice\(null\)/)
    // An address with no token that the page can read is a press that failed, never one that did nothing.
    assert.match(
      page,
      /if \(token === null\) \{\s*busy\.current = false\s*setWorking\(false\)\s*setNotice\('failed'\)\s*return\s*\}/
    )
    // The pressed button is the first place a reader looks again: nothing moves the focus to it or away from it.
    assert.lengthOf(page.match(/\.focus\(\)/g) ?? [], 1)
    assert.include(page, 'heading.current?.focus()')
    // One button of the page, `type="button"`, 44 px (`TOUCH_BUTTON`), the width of the screen on a phone.
    assert.include(page, 'className={`${TOUCH_BUTTON} w-full sm:w-auto ${PENDING_BUTTON}`}')
    assert.match(page, /<Button\s+type="button"/)
  })

  test('T-UI-076 a notice above the button is a role="alert", the wait is the button’s own, and a change of state moves the focus to the heading and is announced once', ({
    assert,
  }) => {
    const page = read(LINK)
    assert.include(page, 'import { FailureAlert } from')
    assert.include(page, '<FailureAlert message={NOTICE_TEXT[notice]()} />')
    assert.include(page, '<RateLimitNotice id={WAIT_ID} seconds={mutation.retryIn} />')
    // A notice is cleared as a press starts, so the same one twice in a row is read out twice.
    assert.match(page, /setWorking\(true\)\s*setNotice\(null\)/)
    // The state that changed under the reader: the heading takes the focus, and its words are announced.
    assert.match(
      page,
      /if \(lastShown\.current === shown\.state\) return\s*lastShown\.current = shown\.state\s*heading\.current\?\.focus\(\)\s*announce\(bodyOf\(shown\.state, shop\)\)/
    )
    assert.lengthOf(page.match(/\bannounce\(/g) ?? [], 1)
  })

  test('T-UI-076 a 404 reads the page’s own state once, and a state that still says `ready` shows the words of `not_open`', ({
    assert,
  }) => {
    const page = read(LINK)
    assert.match(page, /if \(shows === 'read_again'\) \{\s*readAgain\(\)\s*return\s*\}/)
    // The read the reader's own visit cut short has said nothing about the link, so it refuses nothing.
    assert.match(
      page,
      /router\.reload\(\{\s*onHttpException: \(\) => false,\s*onNetworkError: \(\) => false,\s*onFinish: \(visit\) => \{\s*if \(!mounted\.current\) return\s*if \(!visit\.cancelled && !visit\.interrupted\) setRefused\(true\)/
    )
    assert.include(page, 'linkShows({ state, shopName, signedIn: user !== null, refused })')
    // The sign-in button never carries the link, and "Go to Messages" is the plain list.
    assert.include(page, '<Link href="/messages">{t(\'chat.link.messages\')}</Link>')
  })
})

test.group('T-UI-076 the page of the stop link', () => {
  test('T-UI-076 it presses `setChatEmails` for the opposite of what is on, fixed before the press, in a mutation that never visits the sign-in page', ({
    assert,
  }) => {
    const page = read(EMAILS)
    assert.include(page, "const token = tokenOf(url, 'emails')")
    // What is asked is fixed once, so that the press sent again after a stale page asks the same.
    assert.match(
      page,
      /const wanted = !stopped\s*const pressed = guestPress\(\{\s*call: 'send',\s*send: \(\) =>\s*client\.request\('setChatEmails', \{\s*body: \{ token, stopped: wanted \},/
    )
    assert.include(page, 'useApiMutation({ signInOnUnauthenticated: false })')
    assert.include(page, 'mutation.run(pressed.run)')
    assert.include(page, 'stopShows(')
    // An address with no token that the page can read is a press that failed, never one that did nothing.
    assert.match(page, /if \(token === null\) \{\s*setFailed\(true\)\s*return\s*\}/)
    assert.match(
      page,
      /if \(shown\.state !== 'known' \|\| !hydrated \|\| mutation\.retryIn > 0\) return/
    )
    // The repeat is `guestPress`'s one, after the 403 of a stale page, and only that: the call is
    // `send`, which no 401 and no cookie step belongs to, and the page never asks for cookies.
    assert.include(page, 'io: pressIo(undefined, () => !mounted.current)')
    assert.notMatch(page, /open_link|trail\.cookies|chat\.guest\.cookies|chat_calls/)
  })

  test('T-UI-076 the sentence follows the answer and is announced once, the focus stays on the button, and the history keeps what the answer said', ({
    assert,
  }) => {
    const page = read(EMAILS)
    assert.match(
      page,
      /const next = outcome\.data\.data\.stopped\s*setStopped\(next\)\s*router\.replaceProp\('stopped', next\)\s*announce\(sentenceOf\(shown\.side, next, shown\.shopName\)\)/
    )
    // The one button is one element, so it is not replaced by the answer and keeps the focus;
    // the only focus the page moves is the heading's, when the button has gone (a 404).
    assert.lengthOf(page.match(/<Button\b/g) ?? [], 1)
    assert.lengthOf(page.match(/\.focus\(\)/g) ?? [], 1)
    assert.match(page, /heading\.current\?\.focus\(\)\s*announce\(t\('chat\.emails\.not_open'\)\)/)
    assert.lengthOf(page.match(/\bannounce\(/g) ?? [], 2)
  })

  test('T-UI-076 it is a page of its own: one `h1`, no index, no referrer, the button waits for the script, and the words of 08 §3.1', ({
    assert,
  }) => {
    const page = read(EMAILS)
    assert.lengthOf(page.match(/<h1\b/g) ?? [], 1)
    assert.include(page, '<PageSeo canonical={seo.canonical} noindex />')
    assert.include(page, '<meta name="referrer" content="no-referrer" />')
    assert.include(page, "<Head title={t('chat.emails.title')}>")
    assert.include(page, 'aria-disabled={!hydrated || mutation.pending || waiting || undefined}')
    assert.notMatch(page, /(?<![-\w])disabled=/)
    for (const key of [
      'chat.emails.heading_customer',
      'chat.emails.heading_shop',
      'chat.emails.on_customer',
      'chat.emails.on_shop',
      'chat.emails.off_customer',
      'chat.emails.off_shop',
      'chat.emails.stop_customer',
      'chat.emails.stop_shop',
      'chat.emails.start',
      'chat.emails.saving',
      'chat.emails.keep',
      'chat.emails.not_open',
    ]) {
      assert.include(page, `t('${key}'`, key)
    }
  })
})

test.group(
  'T-UI-076 the list and the launcher are wired to the rules of the chat that opens by itself',
  () => {
    test('T-UI-076 the list reads the chat to open with the server snapshot empty, forgets it in an effect, and gives `openOnMount` to the row of that chat', ({
      assert,
    }) => {
      const list = read('components/chat/conversation_list.tsx')
      // No memory is read while the server renders or while the page hydrates: both get no ID.
      assert.include(list, 'useSyncExternalStore(subscribeToChatToOpen, chatToOpen, () => null)')
      assert.match(
        list,
        /useEffect\(\(\) => \{\s*if \(toOpen !== null\) forgetChatToOpen\(\)\s*\}, \[toOpen\]\)/
      )
      assert.include(list, 'openOnMount={conversation.id === toOpen}')
      // The list never sets state from an effect or reads the page's own address.
      assert.notMatch(list, /\bwindow\b|\bdocument\b|useState/)
    })

    test('T-UI-076 the launcher asks `createOpenOnce` each time `openOnMount` is read, and opens as a press would', ({
      assert,
    }) => {
      const launcher = read('components/chat/chat_launcher.tsx')
      assert.include(launcher, 'openOnMount = false,')
      // It comes from the file of the reads, which the launcher imports already: nothing of the
      // two pages' rules (`chat_link.ts`) goes into the bundle of every shop page.
      assert.include(
        launcher,
        "import { createChatReads, createOpenOnce } from '@shared/ui/chat_reads'"
      )
      assert.notMatch(launcher, /@shared\/ui\/chat_link/)
      assert.match(
        launcher,
        /const openOnce = useRef\(createOpenOnce\(\)\)\s*const openByItself = useEffectEvent\(\(\) => open\(\)\)\s*useEffect\(\(\) => \{\s*if \(openOnce\.current\(openOnMount\)\) openByItself\(\)\s*\}, \[openOnMount\]\)/
      )
      // The press's own `open`, so Back, the busy state and the focus on close are the press's.
      assert.match(launcher, /function open\(\) \{\s*if \(loading \|\| isOpen\) return/)
    })

    test('T-UI-076 the memory is a module of its own, which only the link page sets and only the list reads', ({
      assert,
    }) => {
      const users = sourceFiles(root)
        .filter((path) =>
          /from '~\/lib\/chat_to_open'/.test(withoutComments(readFileSync(path, 'utf8')))
        )
        .map((path) => path.slice(root.length))
        .sort()
      assert.deepEqual(users, [
        'components/chat/conversation_list.tsx',
        'pages/storefront/chat_link.tsx',
      ])
      assert.include(read('pages/storefront/chat_link.tsx'), 'openNext(')
      assert.notMatch(read('components/chat/conversation_list.tsx'), /openNext/)
      // Both Messages pages, the account's and the guest's, draw their rows with that one list, and
      // neither reads the memory or hands a row `openOnMount` itself.
      for (const path of ['pages/account/messages.tsx', 'pages/storefront/messages.tsx']) {
        const page = read(path)
        assert.include(page, '<ConversationList', path)
        assert.notMatch(page, /openOnMount|chatToOpen|openNext/, path)
      }
      assert.notMatch(read('hooks/use_guest_messages.ts'), /openOnMount|chatToOpen|openNext/)
      // A value in memory and nothing else.
      assert.notMatch(read('lib/chat_to_open.ts'), LEAKS)
    })

    test('T-UI-076 the rules are pure: no React, no page and no request in `chat_link.ts`', ({
      assert,
    }) => {
      const source = readShared('ui/chat_link.ts')
      const imports = [...source.matchAll(/\bfrom '([^']+)'/g)].map((match) => match[1])
      assert.deepEqual(imports, ['./guest_chat.js'])
      assert.notMatch(source, /\bwindow\b|\bdocument\b|\bfetch\(|setTimeout|Date\.now|crypto\./)
    })
  }
)
