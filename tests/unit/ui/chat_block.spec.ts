import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from '@japa/runner'
import {
  NOT_BLOCKED,
  blockAfter,
  blockNote,
  blockedBy,
  customerMenu,
  menuShows,
  nameBeforeStop,
  readIsOld,
  shopMenu,
  windowBlocks,
  windowNote,
  type BlockEvent,
  type BlockRow,
  type ChatBlocks,
  type MenuShows,
} from '#shared/ui/chat_block'
import type { ChatClosed, GuestStep, Refusal } from '#shared/ui/guest_chat'
import { createTranslator, type Catalog } from '#shared/i18n/translator'

/*
 * T-UI-080 (docs/08 §3.1 "The ⋮ menu, blocks and emails in chat", §4.3 `ChatMenu`; docs/09 §13.12
 * rule 16; chat part C6): which note takes the composer's place, what a refusal and a read say of a
 * block, the items of the two menus, what a refused call of the window's menu shows, and the name
 * before a full stop. The last group reads the sources, without their comments. The open menu, its
 * keys and where the focus goes are a browser's check.
 */
const chat = JSON.parse(
  readFileSync(join(process.cwd(), 'resources', 'lang', 'en', 'chat.json'), 'utf8')
) as Catalog
const t = createTranslator({ chat })

const row = (change: Partial<BlockRow> = {}): BlockRow => ({
  blocked_by_customer: false,
  blocked_by_shop: false,
  emails_stopped: false,
  ...change,
})

const after = (events: BlockEvent[], from: ChatBlocks = NOT_BLOCKED) =>
  events.reduce(blockAfter, from)

// A read that begins now and is answered with this row.
const readNow = (state: ChatBlocks, change: Partial<BlockRow> = {}) =>
  blockAfter(state, { type: 'read', row: row(change), turn: state.turn })

const noteOf = (state: ChatBlocks) => blockNote(windowBlocks(state))

test.group('T-UI-080 the note in the composer’s place', () => {
  test('T-UI-080 of two blocks the reader’s own is shown, then the other side’s', ({ assert }) => {
    assert.isNull(blockNote({ own: false, other: false }))
    assert.equal(blockNote({ own: true, other: false }), 'own')
    assert.equal(blockNote({ own: false, other: true }), 'other')
    assert.equal(blockNote({ own: true, other: true }), 'own')
  })

  test('T-UI-080 in the window chat paused, the shop and a start’s own two come before a block', ({
    assert,
  }) => {
    const both = { own: true, other: true }
    for (const closed of [
      'paused',
      'shop_inactive',
      'not_for_sale',
      'order_lost',
    ] as ChatClosed[]) {
      assert.equal(windowNote(closed, both), closed)
    }
    assert.equal(windowNote(null, both), 'own')
    assert.equal(windowNote(null, { own: false, other: true }), 'other')
    assert.isNull(windowNote(null, { own: false, other: false }))
  })

  test('T-UI-080 the window’s texts are the approved ones', ({ assert }) => {
    const words: Record<string, string> = {
      'chat.block.own_shop': 'You blocked this shop. Neither of you can write here.',
      'chat.block.by_shop': "You can't send messages to this shop.",
      'chat.block.unblock': 'Unblock',
      'chat.block.unblocking': 'Unblocking…',
      'chat.block.unblocked_shop': 'You unblocked this shop.',
      'chat.menu.options': 'Chat options',
      'chat.menu.block_shop': 'Block this shop',
      'chat.menu.unblock_shop': 'Unblock this shop',
      'chat.menu.emails_stopped': 'Emails about this chat are stopped.',
      'chat.menu.emails_started': 'Emails about this chat are on again.',
      'chat.menu.show_address':
        'To turn emails back on, first enter a code we send to that address.',
      'chat.menu.get_code': 'Get a code',
      'chat.emails.stop_customer': 'Stop emails about this chat',
      'chat.emails.start': 'Turn emails back on',
      'chat.code.failed': "That didn't work. Check your connection and try again.",
    }
    for (const [key, text] of Object.entries(words)) {
      assert.equal(chat[key.replace(/^chat\./, '')], text, key)
      assert.equal(t(key as 'chat.block.unblock'), text, key)
    }
  })

  test('T-UI-080 a name loses its full stop where the sentence has its own', ({ assert }) => {
    const sentence = (name: string) =>
      `You blocked ${nameBeforeStop(name)}. Neither of you can write here.`
    assert.equal(sentence('Ram T.'), 'You blocked Ram T. Neither of you can write here.')
    assert.equal(sentence('Ram T. '), 'You blocked Ram T. Neither of you can write here.')
    assert.equal(sentence('राम था.'), 'You blocked राम था. Neither of you can write here.')
    assert.equal(sentence('Cher'), 'You blocked Cher. Neither of you can write here.')
    // One full stop only, and a name of nothing else is left as it is.
    assert.equal(nameBeforeStop('Etc..'), 'Etc.')
    assert.equal(nameBeforeStop('.'), '.')
  })
})

test.group('T-UI-080 who has blocked, as the window knows it', () => {
  test('T-UI-080 only a 403 CHAT_BLOCKED names a side', ({ assert }) => {
    assert.equal(blockedBy({ code: 'CHAT_BLOCKED', blocked_by: 'customer' }), 'customer')
    assert.equal(blockedBy({ code: 'CHAT_BLOCKED', blocked_by: 'shop' }), 'shop')
    // A side that cannot be read has nothing to lift, so it is not told as the customer's own.
    assert.equal(blockedBy({ code: 'CHAT_BLOCKED' }), 'shop')
    assert.isNull(blockedBy({ code: 'FORBIDDEN', blocked_by: 'customer' }))
    assert.isNull(blockedBy({ code: 'SHOP_NOT_ACTIVE' }))
  })

  test('T-UI-080 a read of the row sets the blocks and the switch of the emails', ({ assert }) => {
    const read = readNow(NOT_BLOCKED, { blocked_by_shop: true, emails_stopped: true })
    assert.deepEqual(read.row, row({ blocked_by_shop: true, emails_stopped: true }))
    assert.equal(noteOf(read), 'other')
    assert.isNull(noteOf(readNow(read)))
    assert.equal(noteOf(readNow(read, { blocked_by_customer: true, blocked_by_shop: true })), 'own')
    // Only the three members are kept of a row.
    const whole = { ...row(), id: 'c-1', unread: true }
    assert.deepEqual(blockAfter(NOT_BLOCKED, { type: 'read', row: whole, turn: 0 }).row, row())
  })

  test('T-UI-080 a refusal that names the customer holds until the next read of the row', ({
    assert,
  }) => {
    const refused = after([{ type: 'refused', by: 'customer' }])
    assert.equal(noteOf(refused), 'own')
    assert.isNull(noteOf(readNow(refused)))
    assert.equal(noteOf(readNow(refused, { blocked_by_customer: true })), 'own')
  })

  test('T-UI-080 a refusal that names the shop stays beside a read that says "not blocked", and ends once one has said "blocked"', ({
    assert,
  }) => {
    const refused = after([{ type: 'refused', by: 'shop' }])
    assert.equal(noteOf(refused), 'other')
    const notBlocked = readNow(readNow(refused))
    assert.equal(noteOf(notBlocked), 'other')
    // From here on the reads alone decide.
    const blocked = readNow(notBlocked, { blocked_by_shop: true })
    assert.equal(noteOf(blocked), 'other')
    assert.isNull(noteOf(readNow(blocked)))
  })

  test('T-UI-080 a refusal of the shop ends when the chat is dropped or another takes its place', ({
    assert,
  }) => {
    const refused = after([
      { type: 'refused', by: 'shop' },
      { type: 'answered', change: { emails_stopped: true } },
    ])
    const gone = blockAfter(refused, { type: 'gone' })
    assert.isNull(noteOf(gone))
    assert.deepEqual(gone.row, row())
  })

  test('T-UI-080 an own block that is lifted leaves the other side’s', ({ assert }) => {
    const both = readNow(NOT_BLOCKED, { blocked_by_customer: true, blocked_by_shop: true })
    assert.equal(noteOf(both), 'own')
    const lifted = blockAfter(both, { type: 'answered', change: { blocked_by_customer: false } })
    assert.equal(noteOf(lifted), 'other')
    // Nor does it touch what a refusal said of the shop.
    const refused = after([
      { type: 'answered', change: { blocked_by_customer: true } },
      { type: 'refused', by: 'shop' },
      { type: 'answered', change: { blocked_by_customer: false } },
    ])
    assert.equal(noteOf(refused), 'other')
  })

  test('T-UI-080 the answer of a call sets its own member and no other', ({ assert }) => {
    const state = readNow(NOT_BLOCKED, { blocked_by_shop: true })
    const stopped = blockAfter(state, { type: 'answered', change: { emails_stopped: true } })
    assert.deepEqual(stopped.row, row({ blocked_by_shop: true, emails_stopped: true }))
    const blocked = blockAfter(stopped, { type: 'answered', change: { blocked_by_customer: true } })
    assert.deepEqual(
      blocked.row,
      row({ blocked_by_customer: true, blocked_by_shop: true, emails_stopped: true })
    )
  })

  test('T-UI-080 a read that began before {label} changes none of the three')
    .with([
      {
        label: 'a block was answered',
        event: { type: 'answered', change: { blocked_by_customer: true } },
      },
      {
        label: 'an unblock was answered',
        event: { type: 'answered', change: { blocked_by_customer: false } },
      },
      {
        label: 'the emails were stopped',
        event: { type: 'answered', change: { emails_stopped: true } },
      },
      {
        label: 'the emails were started',
        event: { type: 'answered', change: { emails_stopped: false } },
      },
      { label: 'a refusal of the customer’s block', event: { type: 'refused', by: 'customer' } },
      { label: 'a refusal of the shop’s block', event: { type: 'refused', by: 'shop' } },
      { label: 'the chat was dropped', event: { type: 'gone' } },
    ] as { label: string; event: BlockEvent }[])
    .run(({ assert }, { event }) => {
      const before = readNow(NOT_BLOCKED, { blocked_by_customer: true })
      const { turn } = before
      const now = blockAfter(before, event)
      assert.isTrue(readIsOld(now, turn))
      for (const old of [
        row(),
        row({ blocked_by_customer: true, blocked_by_shop: true, emails_stopped: true }),
      ]) {
        assert.deepEqual(blockAfter(now, { type: 'read', row: old, turn }), now)
      }
      // One that begins now counts again.
      assert.isFalse(readIsOld(now, now.turn))
      assert.deepEqual(readNow(now, { emails_stopped: true }).row, row({ emails_stopped: true }))
    })

  test('T-UI-080 reads do not make each other old', ({ assert }) => {
    const { turn } = NOT_BLOCKED
    const first = blockAfter(NOT_BLOCKED, {
      type: 'read',
      row: row({ blocked_by_shop: true }),
      turn,
    })
    assert.isFalse(readIsOld(first, turn))
  })
})

test.group('T-UI-080 the items of the menus', () => {
  const open = {
    ready: true,
    conversationId: 'c-1',
    step: 'question' as GuestStep,
    paused: false,
    ownBlock: false,
    emailsStopped: false,
  }

  test('T-UI-080 the customer’s two, in the words of the state', ({ assert }) => {
    assert.deepEqual(customerMenu(open), ['stop_emails', 'block'])
    assert.deepEqual(customerMenu({ ...open, emailsStopped: true }), ['start_emails', 'block'])
    assert.deepEqual(customerMenu({ ...open, ownBlock: true }), ['stop_emails', 'unblock'])
    assert.deepEqual(customerMenu({ ...open, ownBlock: true, emailsStopped: true }), [
      'start_emails',
      'unblock',
    ])
  })

  test('T-UI-080 none on a new chat, while the chat loads or asks to sign in, in a guest’s steps, or while chat is paused', ({
    assert,
  }) => {
    assert.deepEqual(customerMenu({ ...open, conversationId: null }), [])
    assert.deepEqual(customerMenu({ ...open, ready: false }), [])
    for (const step of ['details', 'email', 'code'] as GuestStep[]) {
      assert.deepEqual(customerMenu({ ...open, step }), [], step)
    }
    assert.deepEqual(customerMenu({ ...open, paused: true }), [])
  })

  test('T-UI-080 the shop’s two: only its own block turns "Block" into "Unblock", and none while chat is paused', ({
    assert,
  }) => {
    assert.deepEqual(shopMenu({ paused: false, ownBlock: false }), ['mark_unread', 'block'])
    assert.deepEqual(shopMenu({ paused: false, ownBlock: true }), ['mark_unread', 'unblock'])
    assert.deepEqual(shopMenu({ paused: true, ownBlock: true }), [])
  })
})

test.group('T-UI-080 what a refused call of the window’s menu shows', () => {
  const rows: { answer: 'offline' | Refusal; signedIn: MenuShows; guest: MenuShows }[] = [
    { answer: { code: 'UNAUTHENTICATED' }, signedIn: 'signed_out', guest: 'lost' },
    { answer: { code: 'NOT_FOUND' }, signedIn: 'failed', guest: 'lost' },
    { answer: { code: 'PROVIDER_UNAVAILABLE' }, signedIn: 'paused', guest: 'paused' },
    { answer: { code: 'RATE_LIMITED' }, signedIn: 'wait', guest: 'wait' },
    { answer: { code: 'FORBIDDEN' }, signedIn: 'failed', guest: 'failed' },
    { answer: { code: 'EMAIL_NOT_VERIFIED' }, signedIn: 'failed', guest: 'show_address' },
    { answer: { code: 'INTERNAL', status: 500 }, signedIn: 'failed', guest: 'failed' },
    { answer: 'offline', signedIn: 'failed', guest: 'failed' },
  ]

  test('T-UI-080 {label}')
    .with(
      rows.map((item) => ({
        ...item,
        label: `${item.answer === 'offline' ? 'no answer' : item.answer.code}: ${item.signedIn}, for a guest ${item.guest}`,
      }))
    )
    .run(({ assert }, { answer, signedIn, guest }) => {
      assert.equal(menuShows({ answer, guest: false }), signedIn)
      assert.equal(menuShows({ answer, guest: true }), guest)
    })
})

// ---- the sources --------------------------------------------------------------------------------

const source = (path: string) =>
  readFileSync(join(process.cwd(), path), 'utf8')
    .replaceAll(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replaceAll(/(?<=^|[\s{(])\/\*[\s\S]*?\*\//gm, '')
    .replaceAll(/^\s*\/\/.*$/gm, '')

const MENU_HOOK = 'inertia/hooks/use_chat_menu.ts'
const READS = 'inertia/hooks/use_chat_conversation.ts'
const SENDS = 'inertia/hooks/use_chat_send.ts'
const WINDOW = 'inertia/components/chat/chat_window.tsx'

test.group('T-UI-080 the sources of the window’s menu', () => {
  test('T-UI-080 nothing is marked read while a guest’s steps hide the messages, and the mark goes once the chat is back', ({
    assert,
  }) => {
    const reads = source(READS)
    const from = reads.indexOf("if (step !== 'question') return")
    const mark = reads.indexOf('messageToMark(')
    assert.isAbove(from, -1)
    assert.isAbove(mark, from)
    // The effect runs again with the step, so the mark that was owed is sent then.
    assert.match(reads.slice(mark), /^[\s\S]*?\}, \[\s*conversationId,\s*phase,\s*step,/)
  })

  test('T-UI-080 the menu’s calls have one mutation of their own, and a guest’s are the press `menu`', ({
    assert,
  }) => {
    const hook = source(MENU_HOOK)
    assert.lengthOf(hook.match(/useApiMutation\(/g) ?? [], 1)
    assert.include(hook, 'useApiMutation({ signInOnUnauthenticated: false })')
    assert.match(hook, /const pressed = signedIn\s*\? null\s*: guestPress\(\{ call: 'menu'/)
    for (const operation of ['setConversationEmails', 'blockConversation', 'unblockConversation']) {
      assert.lengthOf(hook.match(new RegExp(`'${operation}'`, 'g')) ?? [], 1, operation)
    }
    // The send's file knows none of them.
    assert.notMatch(source(SENDS), /blockConversation|setConversationEmails|useChatMenu/)
  })

  test('T-UI-080 an answer for a chat that is gone changes nothing, and the menu never sets what the reads hold', ({
    assert,
  }) => {
    const hook = source(MENU_HOOK)
    assert.match(
      hook,
      /if \(outcome === null \|\| asked\.signal\.aborted \|\| !stillOpen\(openId\.current, id\)\) return\s*if \(outcome\.ok\) \{\s*answered\(change\)/
    )
    assert.notMatch(
      hook,
      /\b(openId|session|seenRows|marked|caughtUp|reading|heldIds|latestBlocks)\.current\s*=(?!=)/
    )
  })

  test('T-UI-080 the signal `blocked` reads the row and not the messages, and a list without the open chat the messages', ({
    assert,
  }) => {
    const hook = source(READS)
    assert.match(
      hook,
      /else if \(signal\.type === 'read' \|\| signal\.type === 'blocked'\) \{\s*void refreshListing\(\)\s*\}/
    )
    assert.match(hook, /if \(row\) \{[\s\S]{0,600}\} else \{\s*void refreshNewest\(\)\s*\}/)
  })

  test('T-UI-080 each read of the row notes its turn as it begins, and one that is old is made once more', ({
    assert,
  }) => {
    const hook = source(READS)
    assert.lengthOf(
      hook.match(
        /const \{ turn \} = latestBlocks\.current\s*const (outcome|listed) = await listConversations\(/g
      ) ?? [],
      2
    )
    assert.lengthOf(hook.match(/learnBlocks\(\{ type: 'read', row, turn \}\)/g) ?? [], 2)
    assert.include(hook, 'if (readIsOld(latestBlocks.current, turn)) mine.listingAgain = true')
  })

  test('T-UI-080 a refused start, send and upload each ask `refusedByBlock`, which leaves another chat alone', ({
    assert,
  }) => {
    const hook = source(READS)
    assert.match(
      hook,
      /if \(!stillOpen\(openId\.current, asked\)\) return false\s*learnBlocks\(\{ type: 'refused', by \}\)\s*void refreshListing\(\)/
    )
    // With no chat open the shop's chats are read as at the opening.
    assert.match(
      hook,
      /setOpening\(true\)\s*const result = await load\(signal\)\s*setOpening\(false\)/
    )
    assert.include(hook, 'onBlocked: (id, by) => void refusedByBlock(by, id)')
    const sends = source(SENDS)
    assert.include(sends, 'await blockRefused(outcome, asked)')
    assert.include(sends, 'await blockRefused(outcome, id)')
    assert.include(
      sends,
      'if (by !== null && !(await refusedByBlock(by, asked))) setSendFailed(true)'
    )
  })

  test('T-UI-080 a right code lets go of the chat that is open, and opens it again when the list holds it', ({
    assert,
  }) => {
    const hook = source(READS)
    assert.match(
      hook,
      /const before = openId\.current\s*const signal = freshSession\(\)[\s\S]{0,120}openBeforeCode\.current = before\s*if \(before !== null\) letGo\(\)\s*codeVerified\.current = true/
    )
    assert.include(hook, 'knownId: openBeforeCode.current ?? knownId')
  })

  test('T-UI-080 the menu names no operation, and the launcher loads nothing of it', ({
    assert,
  }) => {
    for (const path of [
      'inertia/components/chat/chat_menu.tsx',
      'inertia/components/chat/block_note.tsx',
      WINDOW,
    ]) {
      assert.notMatch(source(path), /client\.request|useApiMutation|~\/client/, path)
    }
    assert.notMatch(
      source('inertia/components/chat/chat_launcher.tsx'),
      /chat_menu|block_note|chat_block|use_chat_menu/
    )
  })

  test('T-UI-080 the menu, "Unblock" and "Get a code" take their words from the catalog, and wait together', ({
    assert,
  }) => {
    const chatWindow = source(WINDOW)
    for (const key of [
      'chat.block.own_shop',
      'chat.block.by_shop',
      'chat.menu.block_shop',
      'chat.menu.unblock_shop',
      'chat.emails.stop_customer',
      'chat.emails.start',
      'chat.menu.show_address',
      'chat.menu.get_code',
      'chat.code.failed',
    ]) {
      assert.include(chatWindow, `'${key}'`)
    }
    assert.lengthOf(chatWindow.match(/disabled=\{menu\.waits\}/g) ?? [], 2)
    assert.include(chatWindow, '<RateLimitNotice seconds={menu.retryIn} />')
    assert.match(chatWindow, /menu\.clearNotice\(\)\s*guest\.continueChat\(\)/)
  })
})
