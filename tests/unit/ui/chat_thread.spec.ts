import { test } from '@japa/runner'
import {
  CATCH_UP_EVERY_MS,
  EMPTY_THREAD,
  MESSAGE_MAX,
  askingAbout,
  attemptFor,
  chatFailure,
  clockTime,
  dayGroups,
  dayKey,
  dateText,
  describeDay,
  draftAfterSend,
  draftState,
  entryKey,
  internalLink,
  laterTime,
  linkSegments,
  mergeMessages,
  messageLength,
  messageToMark,
  noteTakesFocus,
  plainClick,
  readsByTimer,
  samePhotoIds,
  seenUnder,
  sendBody,
  sendsOnEnter,
  startBody,
  withChatMoved,
  withNewest,
  withOlder,
  withSent,
  writerOf,
  type ChatEntry,
  type ChatMessage,
  type MessagePhoto,
  type Thread,
} from '#shared/ui/chat_thread'

/*
 * T-UI-071 (docs/08 §4.3 `MessageList`, `Composer`, `ItemCard`, `ChatWindow`, §9.2; docs/09
 * §13.12 rule 11; chat part C2): the chat thread's rules, with no browser. The four the test
 * registry names are the Kathmandu day lines (`dayGroups`), "Seen" (`seenUnder`), which words
 * are links (`internalLink`) and the Enter key (`sendsOnEnter`). The rest are the rules the
 * window's code draws from: how reads that arrive in any order make one list, the length of a
 * text as the server counts it, the `client_message_id` of a retry, what a refused call means,
 * and which message a read mark names. The window itself (focus, Back, the live channel) is
 * checked in a browser.
 */

const ORIGIN = 'https://dripnepal.test'

const msg = (
  id: string,
  side: ChatMessage['side'],
  at: string,
  extra: Partial<ChatMessage> = {}
): ChatMessage => ({
  id,
  side,
  kind: 'message',
  body: id,
  item: null,
  photo_count: 0,
  photos: [],
  created_at: at,
  ...extra,
})

// A photo as the API gives it (chat part C5): its size as displayed and the reader's own two addresses.
const photo = (id: string): MessagePhoto => ({
  id,
  width: 1200,
  height: 900,
  thumb_url: `/api/v1/conversations/c-1/photos/${id}/thumb`,
  full_url: `/api/v1/conversations/c-1/photos/${id}/full`,
})

// A minute of Kathmandu morning on 16 Dec 2026 (05:00 UTC is 10:45 there).
const at = (minute: number) => `2026-12-16T05:${String(minute).padStart(2, '0')}:00.000Z`

const ids = (messages: readonly { id: string }[]) => messages.map((message) => message.id)

test.group('T-UI-071 day lines', () => {
  test('T-UI-071 a day starts at 18:15 UTC, Kathmandu midnight, not at 00:00 UTC', ({ assert }) => {
    const groups = dayGroups([
      { created_at: '2026-12-15T10:00:00.000Z' },
      { created_at: '2026-12-15T18:14:59.999Z' },
      { created_at: '2026-12-15T18:15:00.000Z' },
      { created_at: '2026-12-16T00:00:00.000Z' },
    ])
    assert.deepEqual(groups, [
      { day: '2026-12-15', indexes: [0, 1] },
      { day: '2026-12-16', indexes: [2, 3] },
    ])
  })

  test('T-UI-071 two times on different UTC days but one Kathmandu day are one group', ({
    assert,
  }) => {
    const groups = dayGroups([
      { created_at: '2026-12-15T23:00:00.000Z' },
      { created_at: '2026-12-16T01:00:00.000Z' },
    ])
    assert.deepEqual(groups, [{ day: '2026-12-16', indexes: [0, 1] }])
  })

  test('T-UI-071 no messages make no groups, and each group keeps its indexes in order', ({
    assert,
  }) => {
    assert.deepEqual(dayGroups([]), [])
    const groups = dayGroups([
      { created_at: '2026-12-14T05:00:00.000Z' },
      { created_at: '2026-12-15T05:00:00.000Z' },
      { created_at: '2026-12-15T06:00:00.000Z' },
      { created_at: '2026-12-16T05:00:00.000Z' },
    ])
    assert.deepEqual(
      groups.map((group) => group.indexes),
      [[0], [1, 2], [3]]
    )
  })

  test('T-UI-071 dayKey is the Kathmandu date', ({ assert }) => {
    assert.equal(dayKey('2026-12-15T18:14:59.000Z'), '2026-12-15')
    assert.equal(dayKey('2026-12-15T18:15:00.000Z'), '2026-12-16')
  })

  test('T-UI-071 a day is Today, Yesterday, or its date', ({ assert }) => {
    assert.deepEqual(describeDay('2026-12-16', '2026-12-16'), { kind: 'today' })
    assert.deepEqual(describeDay('2026-12-15', '2026-12-16'), { kind: 'yesterday' })
    assert.deepEqual(describeDay('2026-12-14', '2026-12-16'), { kind: 'date', text: '14 Dec 2026' })
    // Across a month, a year and a leap day.
    assert.deepEqual(describeDay('2026-02-28', '2026-03-01'), { kind: 'yesterday' })
    assert.deepEqual(describeDay('2028-02-29', '2028-03-01'), { kind: 'yesterday' })
    assert.deepEqual(describeDay('2025-12-31', '2026-01-01'), { kind: 'yesterday' })
    assert.deepEqual(describeDay('2025-12-30', '2026-01-01'), { kind: 'date', text: '30 Dec 2025' })
  })

  test('T-UI-071 a date is the day as "16 Dec 2026", the same whenever it is asked, and the older days of describeDay say it', ({
    assert,
  }) => {
    assert.equal(dateText('2026-12-16'), '16 Dec 2026')
    assert.equal(dateText('2026-01-05'), '5 Jan 2026')
    assert.equal(dateText('2025-09-30'), '30 Sep 2025')
    // `describeDay` says an older day with it, so a server render's row and a browser's say the same.
    assert.deepEqual(describeDay('2026-12-14', '2026-12-16'), {
      kind: 'date',
      text: dateText('2026-12-14'),
    })
  })

  test('T-UI-071 a message time is Kathmandu time, 12-hour', ({ assert }) => {
    assert.equal(clockTime('2026-12-16T05:00:00.000Z'), '10:45 am')
    assert.equal(clockTime('2026-12-15T18:15:00.000Z'), '12:00 am')
    assert.equal(clockTime('2026-12-16T06:15:00.000Z'), '12:00 pm')
    assert.equal(clockTime('2026-12-16T18:14:00.000Z'), '11:59 pm')
  })
})

test.group('T-UI-071 "Seen"', () => {
  const thread = [msg('a', 'customer', at(0)), msg('b', 'shop', at(1)), msg('c', 'customer', at(2))]

  test('T-UI-071 it sits under the customer last message once the shop has read it', ({
    assert,
  }) => {
    assert.equal(seenUnder(thread, 'customer', at(2)), 2, 'read up to exactly that message')
    assert.equal(seenUnder(thread, 'customer', at(30)), 2, 'read later')
  })

  test('T-UI-071 it shows nowhere before the shop has read the last message', ({ assert }) => {
    assert.isNull(seenUnder(thread, 'customer', null), 'never read')
    // The first customer message is read, the last is not: not under the first either.
    assert.isNull(seenUnder(thread, 'customer', '2026-12-16T05:01:59.999Z'))
    assert.isNull(seenUnder(thread, 'customer', at(0)))
  })

  test('T-UI-071 it is compared as the answers give the times, to the millisecond', ({
    assert,
  }) => {
    assert.isNull(seenUnder(thread, 'customer', '2026-12-16T05:01:59.999Z'))
    assert.equal(seenUnder(thread, 'customer', '2026-12-16T05:02:00.000Z'), 2)
  })

  test('T-UI-071 an item card is not a message, and a shop message after it changes nothing', ({
    assert,
  }) => {
    const withCard = [
      ...thread,
      msg('d', 'shop', at(3)),
      msg('e', 'customer', at(4), { kind: 'item', body: null }),
    ]
    assert.equal(seenUnder(withCard, 'customer', at(4)), 2)
  })

  test('T-UI-071 the shop sees it under the shop last message, and none for a side without one', ({
    assert,
  }) => {
    assert.equal(seenUnder(thread, 'shop', at(1)), 1)
    assert.isNull(seenUnder(thread, 'shop', at(0)))
    assert.isNull(seenUnder([msg('a', 'customer', at(0))], 'shop', at(9)))
    assert.isNull(seenUnder([], 'customer', at(9)))
  })

  test('T-UI-071 a read time that is not a time shows nothing', ({ assert }) => {
    assert.isNull(seenUnder(thread, 'customer', 'soon'))
  })

  test('T-UI-071 a later read time wins', ({ assert }) => {
    assert.equal(laterTime(at(1), at(5)), at(5))
    assert.equal(laterTime(at(5), at(1)), at(5))
    assert.equal(laterTime(null, at(1)), at(1))
    assert.equal(laterTime(at(1), null), at(1))
    assert.isNull(laterTime(null, null))
  })
})

test.group('T-UI-071 links in a message', () => {
  test('T-UI-071 {text} is a link, as a path on the app')
    .with([
      { text: '/products/ab12cd34', expected: '/products/ab12cd34' },
      { text: `${ORIGIN}/products/ab12cd34`, expected: '/products/ab12cd34' },
      {
        text: `${ORIGIN}/account/orders/DN-1?tab=a#top`,
        expected: '/account/orders/DN-1?tab=a#top',
      },
      { text: 'HTTPS://DripNepal.test/men', expected: '/men' },
      { text: `  ${ORIGIN}/cart  `, expected: '/cart' },
    ])
    .run(({ assert }, { text, expected }) => {
      assert.equal(internalLink(text, ORIGIN), expected)
    })

  test('T-UI-071 {text} stays text')
    .with([
      { text: 'https://evil.example/x' },
      { text: 'javascript:alert(1)' },
      { text: '//evil.example' },
      { text: '/\\evil.example' },
      { text: '\\\\evil.example' },
      { text: 'http://dripnepal.test/x' },
      { text: 'https://dripnepal.test:8443/x' },
      { text: 'https://dripnepal.test.evil.example/x' },
      { text: 'https://dripnepal.test@evil.example/x' },
      // Our own origin, whose path alone (`//evil.example/login`) names another site as an `href`.
      { text: `${ORIGIN}//evil.example/login` },
      { text: `${ORIGIN}/.//evil.example/login` },
      { text: `${ORIGIN}/x/..//evil.example/login` },
      { text: '/.//evil.example/login' },
      { text: '/x/..//evil.example/login' },
      { text: 'data:text/html,hello' },
      { text: 'products/ab12cd34' },
      { text: '/products/ab12cd34 and more' },
      { text: '' },
    ])
    .run(({ assert }, { text }) => {
      assert.isNull(internalLink(text, ORIGIN))
    })

  test('T-UI-071 an origin that is not one makes no link', ({ assert }) => {
    assert.isNull(internalLink('/products/ab12cd34', ''))
    assert.isNull(internalLink('/products/ab12cd34', 'not a url'))
  })

  test('T-UI-071 a message becomes plain runs and links, with every character kept', ({
    assert,
  }) => {
    const body = 'see /products/ab12cd34. Thanks'
    assert.deepEqual(linkSegments(body, ORIGIN), [
      { text: 'see ', href: null },
      { text: '/products/ab12cd34', href: '/products/ab12cd34' },
      { text: '. Thanks', href: null },
    ])
    assert.deepEqual(linkSegments(`(${ORIGIN}/products/x)`, ORIGIN), [
      { text: '(', href: null },
      { text: `${ORIGIN}/products/x`, href: '/products/x' },
      { text: ')', href: null },
    ])
    // Line breaks stay in the text between the words.
    const lines = linkSegments('first\n/orders/1\nlast', ORIGIN)
    assert.deepEqual(lines, [
      { text: 'first\n', href: null },
      { text: '/orders/1', href: '/orders/1' },
      { text: '\nlast', href: null },
    ])
    assert.equal(lines.map((line) => line.text).join(''), 'first\n/orders/1\nlast')
  })

  test('T-UI-071 a message with only other sites in it is one plain run', ({ assert }) => {
    const body = 'go to https://evil.example/x or //evil.example or javascript:alert(1)'
    assert.deepEqual(linkSegments(body, ORIGIN), [{ text: body, href: null }])
    assert.deepEqual(linkSegments('', ORIGIN), [])
  })

  test('T-UI-071 only a plain click is followed in place', ({ assert }) => {
    const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }
    assert.isTrue(plainClick(click))
    assert.isFalse(plainClick({ ...click, button: 1 }))
    assert.isFalse(plainClick({ ...click, metaKey: true }))
    assert.isFalse(plainClick({ ...click, ctrlKey: true }))
    assert.isFalse(plainClick({ ...click, shiftKey: true }))
    assert.isFalse(plainClick({ ...click, altKey: true }))
  })
})

test.group('T-UI-071 the Enter key', () => {
  test('T-UI-071 {label}')
    .with([
      { label: 'a fine pointer: Enter sends', pointerFine: true, shiftKey: false, expected: true },
      {
        label: 'a fine pointer: Shift+Enter makes a new line',
        pointerFine: true,
        shiftKey: true,
        expected: false,
      },
      {
        label: 'a coarse pointer: Enter makes a new line',
        pointerFine: false,
        shiftKey: false,
        expected: false,
      },
      {
        label: 'a coarse pointer: Shift+Enter makes a new line',
        pointerFine: false,
        shiftKey: true,
        expected: false,
      },
    ])
    .run(({ assert }, { pointerFine, shiftKey, expected }) => {
      assert.equal(sendsOnEnter({ pointerFine, shiftKey }), expected)
    })

  test('T-UI-071 Enter never sends while an input method is composing', ({ assert }) => {
    assert.isFalse(sendsOnEnter({ pointerFine: true, shiftKey: false, composing: true }))
    assert.isTrue(sendsOnEnter({ pointerFine: true, shiftKey: false, composing: false }))
  })

  test('T-UI-071 Enter never sends on key code 229, which Safari gives the Enter that commits a word', ({
    assert,
  }) => {
    // `isComposing` is already false there, so the key code is what says an input method has it.
    assert.isFalse(
      sendsOnEnter({ pointerFine: true, shiftKey: false, composing: false, keyCode: 229 })
    )
    assert.isFalse(sendsOnEnter({ pointerFine: true, shiftKey: false, keyCode: 229 }))
    assert.isFalse(
      sendsOnEnter({ pointerFine: true, shiftKey: false, composing: true, keyCode: 13 })
    )
    // The Enter of a plain key press, and a caller that gives no key code.
    assert.isTrue(
      sendsOnEnter({ pointerFine: true, shiftKey: false, composing: false, keyCode: 13 })
    )
    assert.isTrue(sendsOnEnter({ pointerFine: true, shiftKey: false }))
  })
})

test.group('T-UI-071 the length of a message', () => {
  test('T-UI-071 it is counted in code points of the trimmed NFC text', ({ assert }) => {
    assert.equal(messageLength('a'), 1)
    assert.equal(messageLength('  a  '), 1)
    assert.equal(messageLength('   '), 0)
    // One emoji is one character, though two UTF-16 units.
    assert.equal(messageLength('\u{1F600}'), 1)
    assert.equal(messageLength('\u{1F600}'.repeat(2000)), 2000)
    // U+0958 normalises to two code points (docs/06 §13.8 "Text").
    assert.equal(messageLength('\u0958'), 2)
  })

  test('T-UI-071 the maximum is 2,000 and the counter shows in the last 200', ({ assert }) => {
    assert.equal(MESSAGE_MAX, 2000)
    assert.deepEqual(draftState('a'.repeat(1799)), {
      length: 1799,
      empty: false,
      over: 0,
      counter: false,
    })
    assert.isTrue(draftState('a'.repeat(1800)).counter)
    assert.equal(draftState('a'.repeat(2000)).over, 0)
    assert.equal(draftState('a'.repeat(2001)).over, 1)
    assert.equal(draftState('a'.repeat(2050)).over, 50)
    assert.isTrue(draftState(' \n ').empty)
  })
})

test.group('T-UI-071 a send and its retries', () => {
  test('T-UI-071 a retry of the same text keeps its client_message_id', ({ assert }) => {
    let drawn = 0
    const draw = () => {
      drawn += 1
      return `id-${drawn}`
    }
    const first = attemptFor(null, 'Is M true to size?', draw)
    assert.equal(first.id, 'id-1')
    const retry = attemptFor(first, 'Is M true to size?', draw)
    assert.equal(retry.id, 'id-1')
    // Spaces around the text are trimmed by the server, so it is still the same message.
    assert.equal(attemptFor(first, '  Is M true to size?  ', draw).id, 'id-1')
    assert.equal(drawn, 1, 'no new ID was drawn')
  })

  test('T-UI-071 another text is another message, with a new ID', ({ assert }) => {
    let drawn = 0
    const draw = () => {
      drawn += 1
      return `id-${drawn}`
    }
    const first = attemptFor(null, 'Is M true to size?', draw)
    const edited = attemptFor(first, 'Is L true to size?', draw)
    assert.equal(edited.id, 'id-2')
    assert.notEqual(edited.id, first.id)
  })

  test('T-UI-071 a retry with the same photos keeps its client_message_id, and other photos make another message', ({
    assert,
  }) => {
    let drawn = 0
    const draw = () => {
      drawn += 1
      return `id-${drawn}`
    }
    const first = attemptFor(null, 'Is M true to size?', draw, ['p1', 'p2'])
    assert.equal(first.id, 'id-1')
    assert.deepEqual(first.photoIds, ['p1', 'p2'])
    // The same text and the same photos: the same message, also with the spaces around the text.
    assert.equal(attemptFor(first, '  Is M true to size?  ', draw, ['p1', 'p2']).id, 'id-1')
    // The server answers a known ID with its first message before it looks at any photo, so a
    // message with other photos needs another ID (docs/06 §13.8 "With a retry").
    assert.equal(attemptFor(first, 'Is M true to size?', draw, ['p1']).id, 'id-2')
    assert.equal(attemptFor(first, 'Is M true to size?', draw, ['p1', 'p2', 'p3']).id, 'id-3')
    assert.equal(attemptFor(first, 'Is M true to size?', draw, ['p1', 'p9']).id, 'id-4')
    assert.equal(attemptFor(first, 'Is M true to size?', draw).id, 'id-5')
    assert.equal(drawn, 5)
  })

  test('T-UI-071 the same two photos in another order are another message', ({ assert }) => {
    let drawn = 0
    const draw = () => {
      drawn += 1
      return `id-${drawn}`
    }
    const first = attemptFor(null, 'Hi', draw, ['p1', 'p2'])
    const swapped = attemptFor(first, 'Hi', draw, ['p2', 'p1'])
    assert.equal(swapped.id, 'id-2')
    assert.deepEqual(swapped.photoIds, ['p2', 'p1'])
    // Photos alone are a message too: no text, and the IDs say which one.
    const alone = attemptFor(null, '', draw, ['p1'])
    assert.equal(attemptFor(alone, '   ', draw, ['p1']).id, alone.id)
    assert.notEqual(attemptFor(alone, '', draw, ['p2']).id, alone.id)
    assert.isTrue(samePhotoIds(['p1', 'p2'], ['p1', 'p2']))
    assert.isFalse(samePhotoIds(['p1', 'p2'], ['p2', 'p1']))
    assert.isFalse(samePhotoIds(['p1'], []))
    assert.isTrue(samePhotoIds([], []))
  })

  test('T-UI-071 the attempt keeps its own copy of the photo IDs', ({ assert }) => {
    const strip = ['p1', 'p2']
    const attempt = attemptFor(null, 'Hi', () => 'id-1', strip)
    strip.push('p3')
    assert.deepEqual(attempt.photoIds, ['p1', 'p2'])
  })
})

test.group('T-UI-071 what is typed while a send is in flight', () => {
  test('T-UI-071 a field that still holds exactly what was sent is emptied', ({ assert }) => {
    assert.equal(draftAfterSend('Is M true to size?', 'Is M true to size?'), '')
    assert.equal(draftAfterSend('  Is M true to size?  ', '  Is M true to size?  '), '')
  })

  test('T-UI-071 text typed after the sent text becomes the new draft', ({ assert }) => {
    assert.equal(draftAfterSend('Is M true to size? And L?', 'Is M true to size?'), 'And L?')
    // The gap between the two is not part of the next message.
    assert.equal(draftAfterSend('Is M true to size?\nAnd L?', 'Is M true to size?'), 'And L?')
    assert.equal(draftAfterSend('hi next', 'hi '), 'next')
    // Only spaces typed after it: an empty draft, as if nothing had been typed.
    assert.equal(draftAfterSend('Is M true to size?  ', 'Is M true to size?'), '')
  })

  test('T-UI-071 a sent text that was edited meanwhile leaves the field as it is', ({ assert }) => {
    // A word changed, the end cut, or everything cleared: nothing typed is deleted.
    assert.equal(draftAfterSend('Is L true to size?', 'Is M true to size?'), 'Is L true to size?')
    assert.equal(draftAfterSend('Is M true', 'Is M true to size?'), 'Is M true')
    assert.equal(draftAfterSend('', 'Is M true to size?'), '')
    assert.equal(
      draftAfterSend('Hello. Is M true to size?', 'Is M true to size?'),
      'Hello. Is M true to size?'
    )
  })
})

test.group('T-UI-071 who wrote a message, in words', () => {
  const names = { mine: 'You', theirs: 'Drip' }

  test('T-UI-071 the reader own messages are theirs to call "You", the other side the other name', ({
    assert,
  }) => {
    assert.equal(writerOf('customer', 'customer', names), 'You')
    assert.equal(writerOf('shop', 'customer', names), 'Drip')
  })

  test('T-UI-071 on the seller page it is the other way round', ({ assert }) => {
    const seller = { mine: 'You', theirs: 'Ram T.' }
    assert.equal(writerOf('shop', 'shop', seller), 'You')
    assert.equal(writerOf('customer', 'shop', seller), 'Ram T.')
  })
})

test.group('T-UI-071 a note in place of the composer', () => {
  test('T-UI-071 it takes the focus only when it replaced a field and the focus was lost', ({
    assert,
  }) => {
    assert.isTrue(noteTakesFocus({ replacedField: true, focusLost: true }))
    // Shown from the first render: the page keeps its focus.
    assert.isFalse(noteTakesFocus({ replacedField: false, focusLost: true }))
    // The focus is on something else the person chose.
    assert.isFalse(noteTakesFocus({ replacedField: true, focusLost: false }))
    assert.isFalse(noteTakesFocus({ replacedField: false, focusLost: false }))
  })
})

test.group('T-UI-071 what a refused call means', () => {
  const rows: {
    call: Parameters<typeof chatFailure>[1]
    code: string
    expected: ReturnType<typeof chatFailure>
  }[] = [
    { call: 'send', code: 'UNAUTHENTICATED', expected: 'signed_out' },
    { call: 'read', code: 'UNAUTHENTICATED', expected: 'signed_out' },
    { call: 'send', code: 'PROVIDER_UNAVAILABLE', expected: 'paused' },
    { call: 'mark', code: 'PROVIDER_UNAVAILABLE', expected: 'paused' },
    { call: 'send', code: 'SHOP_NOT_ACTIVE', expected: 'shop_inactive' },
    { call: 'start', code: 'NOT_FOUND', expected: 'shop_inactive' },
    { call: 'send', code: 'NOT_FOUND', expected: 'retry' },
    { call: 'read', code: 'NOT_FOUND', expected: 'retry' },
    { call: 'send', code: 'VALIDATION_FAILED', expected: 'retry' },
    { call: 'start', code: 'INTERNAL', expected: 'retry' },
    // A side has blocked the chat (chat part C6): a note of its own, not a repeat.
    { call: 'start', code: 'CHAT_BLOCKED', expected: 'blocked' },
    { call: 'send', code: 'CHAT_BLOCKED', expected: 'blocked' },
  ]

  test('T-UI-071 a {call} answered {code} means {expected}')
    .with(rows)
    .run(({ assert }, { call, code, expected }) => {
      assert.equal(chatFailure({ code }, call), expected)
    })
})

test.group('T-UI-071 reads that arrive in any order make one list', () => {
  const a = msg('a', 'customer', at(1))
  const b = msg('b', 'shop', at(2))
  const c = msg('c', 'customer', at(3))
  const d = msg('d', 'shop', at(4))
  const e = msg('e', 'customer', at(5))
  const page = (messages: ChatMessage[], next: string | null = null) => ({ messages, next })
  const held = (messages: ChatMessage[], older: string | null | undefined): Thread => ({
    messages,
    older,
  })

  test('T-UI-071 a message is kept once, the newer copy of it wins, oldest first', ({ assert }) => {
    const newer = { ...b, body: 'b, read again' }
    const merged = mergeMessages([c, b, a], [newer, d])
    assert.deepEqual(ids(merged), ['a', 'b', 'c', 'd'])
    assert.equal(merged[1].body, 'b, read again')
  })

  test('T-UI-071 a card sorts before the message it came with in the same millisecond', ({
    assert,
  }) => {
    const card = msg('zzz', 'customer', at(1), { kind: 'item', body: null })
    const text = msg('aaa', 'customer', at(1))
    assert.deepEqual(ids(mergeMessages([text], [card])), ['zzz', 'aaa'])
    assert.deepEqual(ids(mergeMessages([card], [text])), ['zzz', 'aaa'])
  })

  test('T-UI-071 a message with photos merges and sorts as any other, and a newer copy of it wins with its photos', ({
    assert,
  }) => {
    // A message of photos alone has no text; one that lost a photo since keeps `photo_count`.
    const photos = msg('p', 'customer', at(2), {
      body: null,
      photo_count: 2,
      photos: [photo('x1'), photo('x2')],
    })
    const removed = { ...photos, photos: [photo('x1')] }
    assert.deepEqual(ids(mergeMessages([c, photos], [a])), ['a', 'p', 'c'])
    const merged = mergeMessages([photos], [removed])
    assert.equal(merged.length, 1)
    assert.deepEqual(
      merged[0].photos.map((item) => item.id),
      ['x1']
    )
    assert.equal(merged[0].photo_count, 2)
    // An item card has no photos, and sorts before the message that came with it.
    const card = msg('zzz', 'customer', at(2), { kind: 'item', body: null })
    assert.deepEqual(ids(mergeMessages([photos], [card])), ['zzz', 'p'])
    assert.deepEqual(card.photos, [])
    assert.equal(card.photo_count, 0)
    // A message just sent, with photos, stays in the list through an older read.
    const sent = withSent(held([a, b], null), photos)
    // `b` and `p` share a millisecond, so the ID breaks the tie.
    assert.deepEqual(ids(withNewest(sent, page([a, b])).messages), ['a', 'b', 'p'])
  })

  test('T-UI-071 the first read gives the list and its cursor', ({ assert }) => {
    const next = withNewest(EMPTY_THREAD, page([c, d], 'older-1'))
    assert.deepEqual(ids(next.messages), ['c', 'd'])
    assert.equal(next.older, 'older-1')
  })

  test('T-UI-071 reading the newest page again keeps the older pages already loaded', ({
    assert,
  }) => {
    const before = held([a, b, c, d], 'older-0')
    const next = withNewest(before, page([c, d, e], 'older-from-the-newest-page'))
    assert.deepEqual(ids(next.messages), ['a', 'b', 'c', 'd', 'e'])
    assert.equal(next.older, 'older-0', 'the cursor stays the older pages own')
  })

  test('T-UI-071 an older answer never replaces a newer one, in either order', ({ assert }) => {
    const newerAnswer = page([c, d, e], 'x')
    const olderAnswer = page([b, c, d], 'y')
    const base = held([a, b, c], 'older-0')
    const inOrder = withNewest(withNewest(base, olderAnswer), newerAnswer)
    const late = withNewest(withNewest(base, newerAnswer), olderAnswer)
    assert.deepEqual(ids(inOrder.messages), ['a', 'b', 'c', 'd', 'e'])
    assert.deepEqual(
      ids(late.messages),
      ['a', 'b', 'c', 'd', 'e'],
      'e survives the late old answer'
    )
    assert.equal(inOrder.older, 'older-0')
    assert.equal(late.older, 'older-0')
  })

  test('T-UI-071 a message just sent survives a read that began before it was written', ({
    assert,
  }) => {
    const sent = msg('sent', 'customer', at(9))
    const next = withNewest(withSent(held([a, b], null), sent), page([a, b], null))
    assert.deepEqual(ids(next.messages), ['a', 'b', 'sent'])
    // And when the stale page has older messages of its own.
    const stale = withNewest(withSent(held([b], 'older-0'), sent), page([a, b], 'older-1'))
    assert.deepEqual(ids(stale.messages), ['a', 'b', 'sent'])
  })

  test('T-UI-071 a page that holds the start says nothing is older', ({ assert }) => {
    const next = withNewest(held([b, c], 'older-0'), page([a, b, c], null))
    assert.isNull(next.older)
    assert.deepEqual(ids(next.messages), ['a', 'b', 'c'])
  })

  test('T-UI-071 a cursor not yet known is taken from the page; a known one is kept', ({
    assert,
  }) => {
    const started = withSent(EMPTY_THREAD, a)
    assert.isUndefined(started.older)
    assert.equal(withNewest(started, page([a], 'older-1')).older, 'older-1')
    assert.equal(withNewest(held([a], 'older-0'), page([a], 'older-1')).older, 'older-0')
  })

  test('T-UI-071 a page past a long gap replaces the list, so none are missing from the middle', ({
    assert,
  }) => {
    const before = held([a, b], 'older-0')
    const next = withNewest(before, page([d, e], 'older-3'))
    assert.deepEqual(ids(next.messages), ['d', 'e'])
    assert.equal(next.older, 'older-3')
    // A page of only older messages is not past a gap: it joins.
    const joins = withNewest(held([d, e], 'older-3'), page([a, b], 'older-4'))
    assert.deepEqual(ids(joins.messages), ['a', 'b', 'd', 'e'])
  })

  test('T-UI-071 an older page joins while its cursor is still the next one, else it is dropped', ({
    assert,
  }) => {
    const before = held([c, d], 'older-1')
    const next = withOlder(before, 'older-1', page([a, b], 'older-2'))
    assert.deepEqual(ids(next.messages), ['a', 'b', 'c', 'd'])
    assert.equal(next.older, 'older-2')
    // The same page asked for twice, or after the list was replaced: the second answer is old.
    assert.strictEqual(withOlder(next, 'older-1', page([a, b], 'older-2')), next)
    assert.lengthOf(withOlder(held([e], 'other'), 'older-1', page([a], null)).messages, 1)
  })

  test('T-UI-071 sending adds the message and leaves the cursor alone', ({ assert }) => {
    const next = withSent(held([a], 'older-0'), b)
    assert.deepEqual(ids(next.messages), ['a', 'b'])
    assert.equal(next.older, 'older-0')
  })
})

test.group(
  'T-UI-071 a guest’s chat that moves into an account while the seller has it open',
  () => {
    // The seller holds 40 customer and shop messages of a guest's chat, none marked: `is_guest` says it for all.
    const heldRows = Array.from({ length: 40 }, (_, index) =>
      msg(`m${String(index).padStart(2, '0')}`, index % 5 === 4 ? 'shop' : 'customer', at(index), {
        written_as_guest: false,
      })
    )
    const guestChat: Thread = { messages: heldRows, older: 'older-than-the-newest-page' }
    // After the sign-in the newest 30 come again, marked by the server, and the account writes a new one.
    const incoming = [
      ...heldRows.slice(10).map((row) => ({
        ...row,
        written_as_guest: row.side === 'customer',
      })),
    ]
    const accounts = msg('account', 'customer', at(41), { written_as_guest: false })
    const page = { messages: [...incoming, accounts], next: 'older-than-the-newest-page' }

    test('T-UI-071 every customer message held, also past the newest page, is marked once the chat has an account, the shop’s and the account’s own new ones are not', ({
      assert,
    }) => {
      const moved = withChatMoved(guestChat, { wasGuest: true, isGuest: false })
      const next = withNewest(moved, page)
      const byId = new Map(next.messages.map((row) => [row.id, row]))
      assert.lengthOf(next.messages, 41)
      // The ten held beyond the page: the customer's marked, the shop's not.
      for (const row of heldRows.slice(0, 10)) {
        assert.equal(byId.get(row.id)?.written_as_guest, row.side === 'customer', row.id)
      }
      // The page's own rows are as the server marked them, and the account's new message is not one.
      for (const row of incoming) {
        assert.equal(byId.get(row.id)?.written_as_guest, row.side === 'customer', row.id)
      }
      assert.isFalse(byId.get('account')?.written_as_guest)
      // The cursor of the older pages is the thread's own.
      assert.equal(next.older, 'older-than-the-newest-page')
    })

    test('T-UI-071 without the move the held ones stay as they were: a chat that is still a guest’s says it for all', ({
      assert,
    }) => {
      assert.strictEqual(withChatMoved(guestChat, { wasGuest: true, isGuest: true }), guestChat)
      // An account's chat, which was never a guest's, is left alone too.
      assert.strictEqual(withChatMoved(guestChat, { wasGuest: false, isGuest: false }), guestChat)
      const withoutMove = withNewest(guestChat, page)
      const oldest = withoutMove.messages.find((row) => row.id === 'm00')
      assert.isFalse(oldest?.written_as_guest)
    })

    test('T-UI-071 an older page read before the move that arrives after it is marked too, and one of a chat that did not move is not', ({
      assert,
    }) => {
      const late = {
        messages: [
          msg('old-1', 'customer', '2026-12-15T05:00:00.000Z', { written_as_guest: false }),
          msg('old-2', 'shop', '2026-12-15T05:01:00.000Z', { written_as_guest: false }),
        ],
        next: null,
      }
      const used = 'older-than-the-newest-page'
      const marksOf = (thread: Thread) =>
        thread.messages
          .filter((row) => row.id.startsWith('old-'))
          .map((row) => [row.id, row.written_as_guest])
      const moved = withNewest(withChatMoved(guestChat, { wasGuest: true, isGuest: false }), page)
      assert.deepEqual(marksOf(withOlder(moved, used, late)), [
        ['old-1', true],
        ['old-2', false],
      ])
      assert.deepEqual(marksOf(withOlder(guestChat, used, late)), [
        ['old-1', false],
        ['old-2', false],
      ])
    })

    test('T-UI-071 the move marks a held row once and leaves an empty thread and its cursor as they are', ({
      assert,
    }) => {
      const marked = withChatMoved(guestChat, { wasGuest: true, isGuest: false })
      assert.deepEqual(
        marked.messages.map((row) => [row.id, row.written_as_guest]),
        heldRows.map((row) => [row.id, row.side === 'customer'])
      )
      assert.deepEqual(
        withChatMoved(marked, { wasGuest: true, isGuest: false }).messages,
        marked.messages
      )
      const empty = withChatMoved(EMPTY_THREAD, { wasGuest: true, isGuest: false })
      assert.deepEqual(empty, EMPTY_THREAD)
    })
  }
)

test.group('T-UI-071 which message a read mark names', () => {
  const customer = msg('mine', 'customer', at(1))
  const shop = msg('theirs', 'shop', at(2))

  test('T-UI-071 the shop newest message, in a visible tab, once', ({ assert }) => {
    assert.equal(messageToMark([customer, shop], null, true), 'theirs')
    // Marked already: the same message is never asked for again, so a refused mark cannot loop.
    assert.isNull(messageToMark([customer, shop], 'theirs', true))
  })

  test('T-UI-071 a newer shop message is marked after an earlier one was', ({ assert }) => {
    const newer = msg('theirs-2', 'shop', at(3))
    assert.equal(messageToMark([customer, shop, newer], 'theirs', true), 'theirs-2')
  })

  test('T-UI-071 nothing is marked in a hidden tab, for the own newest message, or for none', ({
    assert,
  }) => {
    assert.isNull(messageToMark([customer, shop], null, false))
    assert.isNull(messageToMark([shop, customer], null, true))
    assert.isNull(messageToMark([], null, true))
  })

  test('T-UI-071 on the seller page the customer newest message is the one marked, once', ({
    assert,
  }) => {
    assert.equal(messageToMark([shop, customer], null, true, 'customer'), 'mine')
    // Marked already: never asked for again, so a refused mark cannot loop.
    assert.isNull(messageToMark([shop, customer], 'mine', true, 'customer'))
    // A newer customer message is marked after an earlier one was.
    const newer = msg('mine-2', 'customer', at(3))
    assert.equal(messageToMark([shop, customer, newer], 'mine', true, 'customer'), 'mine-2')
  })

  test('T-UI-071 on the seller page nothing is marked in a hidden tab, for the shop own newest message, or for none', ({
    assert,
  }) => {
    assert.isNull(messageToMark([shop, customer], null, false, 'customer'))
    // The shop's own message was marked by the send itself.
    assert.isNull(messageToMark([customer, shop], null, true, 'customer'))
    assert.isNull(messageToMark([], null, true, 'customer'))
  })

  test('T-UI-071 the mark that opening an unread chat owes on the seller page names the newest row of either side, a card too', ({
    assert,
  }) => {
    const card = msg('card', 'customer', at(3), { kind: 'item', body: null })
    assert.equal(messageToMark([customer, shop], null, true, 'either'), 'theirs')
    assert.equal(messageToMark([shop, customer], null, true, 'either'), 'mine')
    assert.equal(messageToMark([customer, shop, card], null, true, 'either'), 'card')
    // Once, in a visible tab, and nothing for a chat with no row.
    assert.isNull(messageToMark([customer, shop], 'theirs', true, 'either'))
    assert.isNull(messageToMark([customer, shop], null, false, 'either'))
    assert.isNull(messageToMark([], null, true, 'either'))
  })
})

test.group('T-UI-071 what the window is asking about', () => {
  const product: Extract<ChatEntry, { entryPoint: 'product' }> = {
    entryPoint: 'product',
    shopSlug: 'drip',
    shopName: 'Drip',
    productPublicId: 'ab12cd34',
    productTitle: 'Washed Hoodie',
    photo: { src: '/hoodie.jpg', alt: 'A grey hoodie' },
  }
  const order: ChatEntry = {
    entryPoint: 'order',
    shopSlug: 'drip',
    shopName: 'Drip',
    shopOrderNumber: 'DN-1234567-1',
  }
  const cart: ChatEntry = { entryPoint: 'cart', shopSlug: 'drip', shopName: 'Drip' }
  const checkout: ChatEntry = { entryPoint: 'checkout', shopSlug: 'drip', shopName: 'Drip' }
  const conversation: ChatEntry = { conversationId: 'c-1', shopSlug: 'drip', shopName: 'Drip' }

  const card = (item: ChatMessage['item']) =>
    msg('card', 'customer', at(1), { kind: 'item', body: null, item })

  test('T-UI-071 a product or an order is shown before its first message, the cart and checkout have none', ({
    assert,
  }) => {
    assert.deepEqual(askingAbout(product, [], false), {
      type: 'product',
      title: 'Washed Hoodie',
      image: { src: '/hoodie.jpg', alt: 'A grey hoodie' },
    })
    assert.deepEqual(askingAbout(order, [], false), {
      type: 'order',
      shop_order_number: 'DN-1234567-1',
    })
    assert.isNull(askingAbout(cart, [], false))
    assert.isNull(askingAbout(checkout, [], false))
    assert.isNull(askingAbout(conversation, [], false))
  })

  test('T-UI-071 it goes once a message has been sent from the window', ({ assert }) => {
    assert.isNull(askingAbout(product, [], true))
  })

  test('T-UI-071 it is not shown again while the latest card is already this item', ({
    assert,
  }) => {
    const same = card({ type: 'product', title: 'Washed Hoodie' })
    const other = card({ type: 'product', title: 'Denim Jacket' })
    assert.isNull(askingAbout(product, [same, msg('m', 'customer', at(2))], false))
    assert.isNotNull(askingAbout(product, [other], false))
    // Only the latest card counts: an earlier card of this product does not hide it.
    assert.isNotNull(askingAbout(product, [same, other], false))
    assert.isNull(
      askingAbout(order, [card({ type: 'order', shop_order_number: 'DN-1234567-1' })], false)
    )
    assert.isNotNull(
      askingAbout(order, [card({ type: 'order', shop_order_number: 'DN-7654321-1' })], false)
    )
  })

  test('T-UI-071 the first send starts a conversation with an entry point that agrees with its item', ({
    assert,
  }) => {
    assert.deepEqual(startBody(product, 'cm-1', 'Hi'), {
      shop_slug: 'drip',
      entry_point: 'product',
      item: { type: 'product', product_public_id: 'ab12cd34' },
      client_message_id: 'cm-1',
      body: 'Hi',
    })
    assert.deepEqual(startBody(order, 'cm-2', 'Hi'), {
      shop_slug: 'drip',
      entry_point: 'order',
      item: { type: 'order', shop_order_number: 'DN-1234567-1' },
      client_message_id: 'cm-2',
      body: 'Hi',
    })
    assert.deepEqual(startBody(cart, 'cm-3', 'Hi'), {
      shop_slug: 'drip',
      entry_point: 'cart',
      item: null,
      client_message_id: 'cm-3',
      body: 'Hi',
    })
    assert.equal(startBody(checkout, 'cm-4', 'Hi')?.entry_point, 'checkout')
    assert.isNull(startBody(checkout, 'cm-4', 'Hi')?.item ?? null)
    assert.isNull(
      startBody(conversation, 'cm-5', 'Hi'),
      'a conversation is written into, not started'
    )
  })

  test('T-UI-071 the body holds `guest` only when a guest details are given, as the server takes them', ({
    assert,
  }) => {
    const guest = { name: 'Sita', email: 'sita@example.com', age_confirmed: true } as const
    // With the details: the member is the server's `{ name, email, age_confirmed: true }`, whatever the entry point.
    assert.deepEqual(startBody(product, 'cm-1', 'Hi', guest), {
      shop_slug: 'drip',
      entry_point: 'product',
      item: { type: 'product', product_public_id: 'ab12cd34' },
      client_message_id: 'cm-1',
      body: 'Hi',
      guest,
    })
    assert.deepEqual(startBody(order, 'cm-2', 'Hi', guest)?.guest, guest)
    assert.deepEqual(startBody(cart, 'cm-3', 'Hi', guest)?.guest, guest)
    assert.deepEqual(startBody(checkout, 'cm-4', 'Hi', guest)?.guest, guest)
    // Without them there is no member at all, not `null` and not `undefined`: a start that reuses a conversation leaves it out.
    for (const entry of [product, order, cart, checkout]) {
      const body = startBody(entry, 'cm-5', 'Hi')
      assert.isNotNull(body)
      assert.notProperty(body, 'guest')
      assert.notProperty(startBody(entry, 'cm-5', 'Hi', undefined), 'guest')
    }
    // A conversation is written into, with or without a guest.
    assert.isNull(startBody(conversation, 'cm-6', 'Hi', guest))
  })

  test('T-UI-071 the body of a start carries photo_ids in the strip order, and leaves out an empty body', ({
    assert,
  }) => {
    const photoIds = ['p2', 'p1']
    assert.deepEqual(startBody(product, 'cm-1', 'Hi', undefined, photoIds), {
      shop_slug: 'drip',
      entry_point: 'product',
      item: { type: 'product', product_public_id: 'ab12cd34' },
      client_message_id: 'cm-1',
      body: 'Hi',
      photo_ids: ['p2', 'p1'],
    })
    // Photos alone: `body` is not there, and not an empty string.
    const alone = startBody(order, 'cm-2', '', undefined, photoIds)
    assert.isNotNull(alone)
    assert.notProperty(alone, 'body')
    assert.deepEqual(alone?.photo_ids, ['p2', 'p1'])
    // With a guest's details, as before, and with the photos after the details.
    const guest = { name: 'Sita', email: 'sita@example.com', age_confirmed: true } as const
    assert.deepEqual(startBody(cart, 'cm-3', 'Hi', guest, photoIds)?.guest, guest)
    assert.deepEqual(startBody(cart, 'cm-3', 'Hi', guest, photoIds)?.photo_ids, ['p2', 'p1'])
    // The member is a copy: the strip can change after the body was made.
    const made = startBody(cart, 'cm-3', 'Hi', undefined, photoIds)
    photoIds.push('p3')
    assert.deepEqual(made?.photo_ids, ['p2', 'p1'])
  })

  test('T-UI-071 no photos leave photo_ids out, whether none or an empty list is given', ({
    assert,
  }) => {
    for (const photoIds of [undefined, []]) {
      for (const entry of [product, order, cart, checkout]) {
        const body = startBody(entry, 'cm-4', 'Hi', undefined, photoIds)
        assert.isNotNull(body)
        assert.notProperty(body, 'photo_ids')
      }
    }
    assert.isNull(startBody(conversation, 'cm-5', 'Hi', undefined, ['p1']))
  })

  test('T-UI-071 the body of a send is the ID, the text and the photos, each left out when there is none', ({
    assert,
  }) => {
    assert.deepEqual(sendBody('cm-1', 'Hi', ['p1', 'p2']), {
      client_message_id: 'cm-1',
      body: 'Hi',
      photo_ids: ['p1', 'p2'],
    })
    assert.deepEqual(sendBody('cm-1', '', ['p1']), { client_message_id: 'cm-1', photo_ids: ['p1'] })
    assert.deepEqual(sendBody('cm-1', 'Hi'), { client_message_id: 'cm-1', body: 'Hi' })
    assert.deepEqual(sendBody('cm-1', 'Hi', []), { client_message_id: 'cm-1', body: 'Hi' })
    assert.notProperty(sendBody('cm-1', 'Hi', []), 'photo_ids')
    assert.notProperty(sendBody('cm-1', '', ['p1']), 'body')
  })

  test('T-UI-071 each entry has its own key', ({ assert }) => {
    const keys = [product, order, cart, checkout, conversation].map(entryKey)
    assert.equal(new Set(keys).size, 5)
    assert.equal(entryKey(product), entryKey({ ...product, productTitle: 'Renamed' }))
    assert.notEqual(entryKey(product), entryKey({ ...product, productPublicId: 'zz99yy88' }))
  })
})

test.group('T-UI-071 an open chat whose channel is not live reads by itself', () => {
  type State = Parameters<typeof readsByTimer>[0]['state']
  const base = { state: 'failed', visible: true, following: true } as const

  test('T-UI-071 it reads every 30 seconds while the channel is failed or retrying', ({
    assert,
  }) => {
    assert.equal(CATCH_UP_EVERY_MS, 30_000)
    for (const state of ['failed', 'retrying'] as const) {
      assert.isTrue(readsByTimer({ ...base, state }), state)
    }
  })

  test('T-UI-071 it does not read while the channel is live, or before it has been answered', ({
    assert,
  }) => {
    for (const state of ['live', 'connecting'] as const) {
      assert.isFalse(readsByTimer({ ...base, state }), state)
    }
  })

  test('T-UI-071 it stops when the tab is hidden, and where there is nothing to read', ({
    assert,
  }) => {
    for (const state of ['failed', 'retrying'] as const) {
      assert.isFalse(readsByTimer({ state, visible: false, following: true }), `${state} hidden`)
      assert.isFalse(readsByTimer({ state, visible: true, following: false }), `${state} alone`)
    }
  })

  test('T-UI-071 every state, tab and conversation case has one answer', ({ assert }) => {
    const states: State[] = ['connecting', 'live', 'retrying', 'failed']
    const answers: boolean[] = []
    for (const state of states) {
      for (const visible of [true, false]) {
        for (const following of [true, false]) {
          answers.push(readsByTimer({ state, visible, following }))
        }
      }
    }
    // Only a visible tab that follows something, in a state that is not live, reads: 2 of 16.
    assert.equal(answers.filter(Boolean).length, 2)
  })
})
