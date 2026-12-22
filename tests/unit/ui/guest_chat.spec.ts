import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'
import { EMPTY_THREAD, attemptFor, type ChatMessage } from '#shared/ui/chat_thread'
import {
  EMAIL_MARK,
  FIRST_STEPS,
  GUEST_NAME_MAX,
  START_REPEATS,
  START_REPEAT_WAIT_MS,
  aroundEmail,
  cleanCode,
  cleanEmail,
  cleanName,
  codeFits,
  emailFits,
  announcesNotice,
  asksAfterCode,
  closeShows,
  codeOpened,
  conversationToOpen,
  escapeTakenByStep,
  failureAfterStep,
  fieldMessages,
  focusAfterStep,
  gotNoAnswer,
  guestMeaning,
  guestOf,
  guestPress,
  guestShows,
  heldAfter,
  heldOf,
  lineStands,
  listAfterCode,
  nameFits,
  newChatThere,
  readsBeforeNo,
  readsOnShow,
  requiresGuest,
  startedThread,
  stepsAfter,
  stillOpen,
  type GuestCall,
  type GuestMeaning,
  type GuestNotice,
  type GuestStep,
  type GuestWrite,
  type HeldPhoto,
  type PressIo,
  type Refusal,
  type StepEvent,
  type Steps,
  type WindowWrite,
} from '#shared/ui/guest_chat'
import { openShows, stopShows } from '#shared/ui/chat_link'
import type { ShrunkBlob } from '#shared/ui/photo_shrink'

/*
 * T-UI-075 (docs/08 §3.1 "The guest's steps in the chat window", §4.3 `GuestDetails`,
 * `ContinueChat`, §9.1; docs/09 §13.12 rule 14; 02 J-22; chat part C3): a guest's window, with no
 * browser. The steps, where Back and Escape lead, and what each step keeps; the one
 * `client_message_id` and what the launcher keeps; what each answer means in a guest's window; the
 * one press, which never sends a request more than twice because of refusals, and the repeat of a
 * start after a 429; the checks of a name, an email and a code; and the two rules of the guest's
 * Messages page, what a refused close says and what a right code opened. The second half reads
 * the sources, as T-UI-072 does: the steps are in the window's own dialog, each heading takes
 * focus, a notice above a button is `role="alert"`, no channel is followed before a conversation
 * exists, of the texts of the guest's steps only the help under "Your email" says that an answer
 * comes by email, and nothing writes a name, an email, a question or a code to the browser's
 * storage or a log. The steps in Chromium and WebKit at 320, 390 and 1280 px, in both themes, are
 * a browser check, not this test. Comments are removed before a source is read. One group is T-UI-076's (chat part C4): the press on the
 * page of a link in an email goes through the same `guestPress`, as a first call of a browser that
 * may hold no cookie yet; what its refusals show is `tests/unit/ui/chat_link.spec.ts`.
 */

const walk = (events: StepEvent[], from: Steps = FIRST_STEPS) =>
  events.reduce((state, event) => stepsAfter(state, event), from)

const stepOf = (events: StepEvent[], from?: Steps) => walk(events, from).step

// A photo that was ready when the window closed (chat part C5): the launcher keeps data only.
const heldPhoto = (photoId: string, conversationId = 'c-1'): HeldPhoto => ({
  conversationId,
  photoId,
  blob: new Blob(['made smaller'], { type: 'image/jpeg' }) as ShrunkBlob,
  width: 1200,
  height: 900,
})

test.group('T-UI-075 the steps and where Back leads', () => {
  test('T-UI-075 "Send" without a conversation opens step 2, and from nowhere else', ({
    assert,
  }) => {
    assert.equal(stepOf([{ type: 'send' }]), 'details')
    for (const step of ['details', 'email', 'code'] as GuestStep[]) {
      assert.equal(stepsAfter({ ...FIRST_STEPS, step }, { type: 'send' }).step, step)
    }
  })

  test('T-UI-075 "Continue that chat" opens step 3 from the question and from step 2', ({
    assert,
  }) => {
    assert.equal(stepOf([{ type: 'continue' }]), 'email')
    assert.equal(stepOf([{ type: 'send' }, { type: 'continue' }]), 'email')
    // It is not offered in step 3 and 4, so it does nothing there.
    assert.equal(stepOf([{ type: 'continue' }, { type: 'continue' }]), 'email')
    assert.equal(stepOf([{ type: 'continue' }, { type: 'asked' }, { type: 'continue' }]), 'code')
  })

  test('T-UI-075 Back goes from 2 to 1, from 4 to 3, and from 3 to the step that opened it', ({
    assert,
  }) => {
    assert.equal(stepOf([{ type: 'send' }, { type: 'back' }]), 'question')
    assert.equal(stepOf([{ type: 'continue' }, { type: 'asked' }, { type: 'back' }]), 'email')
    // Step 3 opened from the question leads back to the question ...
    assert.equal(stepOf([{ type: 'continue' }, { type: 'back' }]), 'question')
    // ... and step 3 opened from step 2 leads back to step 2.
    assert.equal(stepOf([{ type: 'send' }, { type: 'continue' }, { type: 'back' }]), 'details')
    assert.equal(
      stepOf([
        { type: 'send' },
        { type: 'continue' },
        { type: 'asked' },
        { type: 'back' },
        { type: 'back' },
      ]),
      'details'
    )
    // Step 1 has nothing before it: Escape there closes the window, which is the dialog's own.
    assert.equal(stepOf([{ type: 'back' }]), 'question')
  })

  test('T-UI-075 Back and Escape do nothing while a request runs, and go on when it is answered', ({
    assert,
  }) => {
    for (const events of [
      [{ type: 'send' }],
      [{ type: 'continue' }],
      [{ type: 'continue' }, { type: 'asked' }],
    ] as StepEvent[][]) {
      const state = walk(events)
      assert.equal(stepsAfter(state, { type: 'back', busy: true }), state)
      assert.notEqual(stepsAfter(state, { type: 'back', busy: false }).step, state.step)
      assert.notEqual(stepsAfter(state, { type: 'back' }).step, state.step)
    }
  })

  test('T-UI-075 "Get a code" with a chat open is step 3 from the question: Back and Escape lead back to the chat', ({
    assert,
  }) => {
    // The same event as "Continue that chat" (chat part C6): one step back is the chat again.
    assert.equal(stepOf([{ type: 'continue' }]), 'email')
    assert.equal(stepOf([{ type: 'continue' }, { type: 'back' }]), 'question')
    assert.equal(
      stepOf([{ type: 'continue' }, { type: 'asked' }, { type: 'back' }, { type: 'back' }]),
      'question'
    )
  })

  test('T-UI-075 "Continue that chat" waits for the answer of a request, as Back does', ({
    assert,
  }) => {
    for (const events of [[], [{ type: 'send' }]] as StepEvent[][]) {
      const state = walk(events)
      assert.equal(stepsAfter(state, { type: 'continue', busy: true }), state)
      assert.equal(stepsAfter(state, { type: 'continue', busy: false }).step, 'email')
      assert.equal(stepsAfter(state, { type: 'continue' }).step, 'email')
    }
  })

  test('T-UI-075 Escape belongs to steps 2 to 4 and to nothing else', ({ assert }) => {
    assert.isFalse(escapeTakenByStep('question'))
    for (const step of ['details', 'email', 'code'] as GuestStep[]) {
      assert.isTrue(escapeTakenByStep(step), step)
    }
  })

  test('T-UI-075 "I already have a code" with no usable email says so on the field, reports it and stays in step 3', ({
    assert,
  }) => {
    const source = read('components/chat/continue_chat.tsx')
    assert.match(
      source,
      /function haveCode\(\) \{\s*if \(pending\) return\s*if \(!emailFits\(form\.state\.values\.email\)\) \{\s*showServerErrors\(form, \{ email: t\('chat\.guest\.email_rule'\) \}\)\s*report\.failed\(form\)\s*return\s*\}/
    )
  })

  test('T-UI-075 "I already have a code" opens step 4 from step 3 only, with no request, and with its own words', ({
    assert,
  }) => {
    const have = walk([{ type: 'continue' }, { type: 'have_code' }])
    assert.equal(have.step, 'code')
    assert.equal(have.codeKind, 'have')
    assert.equal(stepOf([{ type: 'have_code' }]), 'question')
    assert.equal(stepOf([{ type: 'send' }, { type: 'have_code' }]), 'details')
    // After a request for a code, step 4 is the one that says a code was sent.
    assert.equal(walk([{ type: 'continue' }, { type: 'asked' }]).codeKind, 'asked')
    // "Send a new code" in step 4 turns it into that one too.
    assert.equal(
      walk([{ type: 'continue' }, { type: 'have_code' }, { type: 'asked' }]).codeKind,
      'asked'
    )
    // Back from it leads to step 3, as from the other.
    assert.equal(stepOf([{ type: 'continue' }, { type: 'have_code' }, { type: 'back' }]), 'email')
  })

  test('T-UI-075 an answer can send the window to step 2, step 3 or step 1', ({ assert }) => {
    // 422 `required` on `guest`: the conversation left this browser.
    assert.equal(stepOf([{ type: 'to_details' }]), 'details')
    // 401 to a try of a code: step 3 again.
    assert.equal(stepOf([{ type: 'continue' }, { type: 'asked' }, { type: 'to_email' }]), 'email')
    // A chat that is lost, a right code, no chat under the email: the question.
    for (const events of [
      [{ type: 'send' }, { type: 'to_question' }],
      [{ type: 'continue' }, { type: 'asked' }, { type: 'to_question' }],
    ] as StepEvent[][]) {
      assert.equal(stepOf(events), 'question')
    }
  })

  test('T-UI-075 back at the question the focus goes to the text in the composer place, the field, or the heading', ({
    assert,
  }) => {
    for (const from of ['details', 'email', 'code'] as GuestStep[]) {
      assert.equal(focusAfterStep({ from, to: 'question', note: true, composer: true }), 'note')
      assert.equal(focusAfterStep({ from, to: 'question', note: false, composer: true }), 'field')
      // A window from a row whose chat is gone has no composer: its heading has the focus.
      assert.equal(
        focusAfterStep({ from, to: 'question', note: false, composer: false }),
        'heading'
      )
      assert.equal(focusAfterStep({ from, to: 'question', note: true, composer: false }), 'heading')
    }
    // Staying at the question, or going deeper, moves nothing.
    assert.isNull(focusAfterStep({ from: 'question', to: 'question', note: true, composer: true }))
    assert.isNull(focusAfterStep({ from: 'question', to: 'details', note: true, composer: true }))
  })
})

test.group('T-UI-075 what each step keeps', () => {
  const typed: StepEvent[] = [
    { type: 'type', change: { name: 'Sita' } },
    { type: 'type', change: { email: 'sita@example.com' } },
    { type: 'type', change: { ageConfirmed: true } },
  ]

  test('T-UI-075 the name, the box and one email stay through Back and forward', ({ assert }) => {
    const there = walk([{ type: 'send' }, ...typed, { type: 'back' }, { type: 'send' }])
    assert.equal(there.step, 'details')
    assert.deepEqual(there.kept, { name: 'Sita', email: 'sita@example.com', ageConfirmed: true })
    // Steps 3 and 4 use the same email, and typing there changes it for step 2.
    const through = walk([
      { type: 'send' },
      ...typed,
      { type: 'continue' },
      { type: 'type', change: { email: 'sita@home.test' } },
      { type: 'asked' },
      { type: 'back' },
      { type: 'back' },
    ])
    assert.equal(through.step, 'details')
    assert.deepEqual(through.kept, { name: 'Sita', email: 'sita@home.test', ageConfirmed: true })
  })

  test('T-UI-075 an answer that sends the window elsewhere keeps what was typed', ({ assert }) => {
    const state = walk([
      { type: 'send' },
      ...typed,
      { type: 'to_question' },
      { type: 'to_details' },
    ])
    assert.deepEqual(state.kept, { name: 'Sita', email: 'sita@example.com', ageConfirmed: true })
  })

  test('T-UI-075 the code is never kept: the state has no place for it', ({ assert }) => {
    const state = walk([
      { type: 'continue' },
      { type: 'asked' },
      { type: 'back' },
      { type: 'back' },
    ])
    assert.sameMembers(Object.keys(state.kept), ['name', 'email', 'ageConfirmed'])
    assert.notProperty(state, 'code')
  })

  test('T-UI-075 a new window starts empty, at the question', ({ assert }) => {
    assert.deepEqual(FIRST_STEPS.kept, { name: '', email: '', ageConfirmed: false })
    assert.equal(FIRST_STEPS.step, 'question')
  })

  test('T-UI-075 a reset forgets everything, the email and the box too, from every step: the page of a borrowed device keeps no address', ({
    assert,
  }) => {
    // Typed in step 2, carried to steps 3 and 4: where the guest's Messages page ends the steps.
    for (const events of [
      [...typed],
      [{ type: 'send' } as StepEvent, ...typed],
      [...typed, { type: 'continue' } as StepEvent],
      [...typed, { type: 'continue' } as StepEvent, { type: 'asked' } as StepEvent],
      [...typed, { type: 'continue' } as StepEvent, { type: 'have_code' } as StepEvent],
    ]) {
      const before = walk(events)
      assert.equal(before.kept.email, 'sita@example.com')
      assert.deepEqual(stepsAfter(before, { type: 'reset' }), FIRST_STEPS)
    }
    // After it the steps start as a new page's do: the next press finds no address in the field.
    const again = walk([...typed, { type: 'reset' }, { type: 'continue' }])
    assert.equal(again.step, 'email')
    assert.deepEqual(again.kept, { name: '', email: '', ageConfirmed: false })
    assert.equal(again.emailFrom, 'question')
  })

  test('T-UI-075 after the window closes the launcher keeps the question with its ID and the photos that were ready, and nothing else', ({
    assert,
  }) => {
    let drawn = 0
    const draw = () => `id-${++drawn}`
    const attempt = attemptFor(null, ' Is M true to size? ', draw)
    assert.deepEqual(heldOf(' Is M true to size? ', attempt), {
      text: ' Is M true to size? ',
      attempt,
      unanswered: false,
      photos: [],
    })
    assert.sameMembers(Object.keys(heldOf('Is M true to size?', attempt) ?? {}), [
      'text',
      'attempt',
      'unanswered',
      'photos',
    ])
    // The ID belongs to its text: once the text changed, it is drawn again at the next "Send".
    assert.deepEqual(heldOf('Is L true to size?', attempt), {
      text: 'Is L true to size?',
      attempt: null,
      unanswered: false,
      photos: [],
    })
    // Nothing typed and no photo, nothing kept; a question not yet sent has no ID.
    assert.isNull(heldOf('', attempt))
    assert.isNull(heldOf('  \n ', null))
    assert.deepEqual(heldOf('Hi', null), {
      text: 'Hi',
      attempt: null,
      unanswered: false,
      photos: [],
    })
  })

  test('T-UI-075 a start that was sent and not answered is kept with its text, and only with it', ({
    assert,
  }) => {
    const attempt = attemptFor(null, 'Is M true to size?', () => 'id-1')
    assert.isTrue(heldOf('Is M true to size?', attempt, true)?.unanswered)
    // The ID goes when the text changes, and what it said with it.
    assert.isFalse(heldOf('Is L true to size?', attempt, true)?.unanswered)
    assert.isFalse(heldOf('Hi', null, true)?.unanswered)
  })

  test('T-UI-075 a message that was sent after the window closed drops its text from the launcher', ({
    assert,
  }) => {
    const attempt = attemptFor(null, 'Is M true to size?', () => 'id-1')
    const held = heldOf('Is M true to size?', attempt, true)
    assert.isNull(
      heldAfter(held, { kind: 'sent', attemptId: 'id-1', sentDraft: 'Is M true to size?' })
    )
    // What was typed after the sent text stays, with no ID.
    const more = heldOf('Is M true to size? And L?', attempt, true)
    assert.deepEqual(
      heldAfter(more, { kind: 'sent', attemptId: 'id-9', sentDraft: 'Is M true to size?' }),
      { text: 'And L?', attempt: null, unanswered: false, photos: [] }
    )
    // The text of the ID, edited since, is the sent one all the same.
    const edited = heldOf(' Is M true to size?  ', attempt)
    assert.isNull(
      heldAfter(edited, { kind: 'sent', attemptId: 'id-1', sentDraft: 'Is M true to size?' })
    )
    // Nothing kept, nothing to drop.
    assert.isNull(heldAfter(null, { kind: 'sent', attemptId: 'id-1', sentDraft: 'x' }))
  })

  test('T-UI-075 a start that was answered is no longer one that may be running', ({ assert }) => {
    const attempt = attemptFor(null, 'Is M true to size?', () => 'id-1')
    const held = heldOf('Is M true to size?', attempt, true)
    assert.isFalse(heldAfter(held, { kind: 'answered', attemptId: 'id-1' })?.unanswered)
    // Another ID's answer changes nothing.
    assert.equal(heldAfter(held, { kind: 'answered', attemptId: 'id-2' }), held)
    assert.isNull(heldAfter(null, { kind: 'answered', attemptId: 'id-1' }))
  })

  test('T-UI-075 the launcher keeps the photos that were ready, with their conversation, and photos alone are kept', ({
    assert,
  }) => {
    const photos = [heldPhoto('p1'), heldPhoto('p2')]
    const kept = heldOf('Is M true to size?', null, false, photos)
    assert.deepEqual(kept?.photos, photos)
    assert.deepEqual(
      kept?.photos.map((photo) => [photo.conversationId, photo.photoId]),
      [
        ['c-1', 'p1'],
        ['c-1', 'p2'],
      ]
    )
    assert.instanceOf(kept?.photos[0].blob, Blob)
    // Photos with no text are a message: they are kept, with the field empty.
    const alone = heldOf('', null, false, photos)
    assert.equal(alone?.text, '')
    assert.equal(alone?.photos.length, 2)
    assert.isNull(heldOf('  ', null, false, []))
    // The list is the launcher's own: the strip changing later does not change what was kept.
    const strip = [heldPhoto('p1')]
    const copy = heldOf('Hi', null, false, strip)
    strip.push(heldPhoto('p2'))
    assert.equal(copy?.photos.length, 1)
  })

  test('T-UI-075 a held attempt with photos is the held one only while the text and the photo IDs match', ({
    assert,
  }) => {
    const photos = [heldPhoto('p1'), heldPhoto('p2')]
    const attempt = attemptFor(null, 'Is M true to size?', () => 'id-1', ['p1', 'p2'])
    const same = heldOf('Is M true to size?', attempt, true, photos)
    assert.strictEqual(same?.attempt, attempt)
    assert.isTrue(same?.unanswered)
    // Another order, fewer photos, other photos, or none: another message, so the ID goes with what it said.
    for (const other of [[photos[1], photos[0]], [photos[0]], [photos[0], heldPhoto('p9')], []]) {
      const held = heldOf('Is M true to size?', attempt, true, other)
      assert.isNull(held?.attempt, other.map((photo) => photo.photoId).join(','))
      assert.isFalse(held?.unanswered)
    }
    // Another text with the same photos is another message too.
    assert.isNull(heldOf('Is L true to size?', attempt, true, photos)?.attempt)
    // An ID drawn for a text only does not hold once photos are added.
    const textOnly = attemptFor(null, 'Is M true to size?', () => 'id-2')
    assert.isNull(heldOf('Is M true to size?', textOnly, false, photos)?.attempt)
    // Photos alone have an ID of their own.
    const aloneAttempt = attemptFor(null, '', () => 'id-3', ['p1', 'p2'])
    assert.strictEqual(heldOf('', aloneAttempt, false, photos)?.attempt, aloneAttempt)
  })

  test('T-UI-075 a message that was sent after the window closed drops its photos as it drops its text, and not the text typed after it', ({
    assert,
  }) => {
    const photos = [heldPhoto('p1'), heldPhoto('p2')]
    const attempt = attemptFor(null, 'Is M true to size?', () => 'id-1', ['p1', 'p2'])
    const held = heldOf('Is M true to size?', attempt, true, photos)
    assert.isNull(
      heldAfter(held, { kind: 'sent', attemptId: 'id-1', sentDraft: 'Is M true to size?' })
    )
    // Photos alone, sent: nothing is left.
    const aloneAttempt = attemptFor(null, '', () => 'id-2', ['p1', 'p2'])
    assert.isNull(
      heldAfter(heldOf('', aloneAttempt, false, photos), {
        kind: 'sent',
        attemptId: 'id-2',
        sentDraft: '',
      })
    )
    // Text typed after the sent text stays, with no ID, and the photos that were sent are gone.
    const more = heldOf('Is M true to size? And L?', attempt, true, photos)
    assert.deepEqual(
      heldAfter(more, { kind: 'sent', attemptId: 'id-1', sentDraft: 'Is M true to size?' }),
      { text: 'And L?', attempt: null, unanswered: false, photos: [] }
    )
    // The photos are the sent message's, and nothing else of the held ones goes with them: a change that
    // names its photos drops those, and a photo it does not name stays.
    const named = heldAfter(more, {
      kind: 'sent',
      attemptId: 'id-1',
      sentDraft: 'Is M true to size?',
      photoIds: ['p1'],
    })
    assert.deepEqual(named, {
      text: 'And L?',
      attempt: null,
      unanswered: false,
      photos: [photos[1]],
    })
    const unrelated = heldAfter(more, {
      kind: 'sent',
      attemptId: 'id-1',
      sentDraft: 'Is M true to size?',
      photoIds: ['p9'],
    })
    assert.deepEqual(unrelated?.photos, photos)
    // Photos with no text left, once the sent ones are gone, are nothing to keep.
    assert.isNull(
      heldAfter(heldOf('Is M true to size?', null, false, photos), {
        kind: 'sent',
        attemptId: 'id-9',
        sentDraft: 'Is M true to size?',
      })
    )
  })

  test('T-UI-075 a start that was answered keeps the photos, and one that is not this attempt changes nothing', ({
    assert,
  }) => {
    const photos = [heldPhoto('p1')]
    const attempt = attemptFor(null, 'Is M true to size?', () => 'id-1', ['p1'])
    const held = heldOf('Is M true to size?', attempt, true, photos)
    const answered = heldAfter(held, { kind: 'answered', attemptId: 'id-1' })
    assert.isFalse(answered?.unanswered)
    assert.deepEqual(answered?.photos, photos)
    assert.equal(heldAfter(held, { kind: 'answered', attemptId: 'id-2' }), held)
  })

  test('T-UI-075 one client_message_id from the first "Send" to the answer', ({ assert }) => {
    let drawn = 0
    const draw = () => `id-${++drawn}`
    // "Send" in step 1 draws it; step 2, the request sent once more and a retry reuse it.
    const first = attemptFor(null, 'Is M true to size?', draw)
    const inDetails = attemptFor(first, 'Is M true to size?', draw)
    const resent = attemptFor(inDetails, ' Is M true to size?', draw)
    assert.equal(first.id, 'id-1')
    assert.equal(inDetails.id, 'id-1')
    assert.equal(resent.id, 'id-1')
    // A held question comes back with it, so a window opened again keeps it.
    const held = heldOf('Is M true to size?', first)
    assert.equal(attemptFor(held?.attempt ?? null, 'Is M true to size?', draw).id, 'id-1')
    // Another text is another message.
    assert.equal(attemptFor(first, 'Is L true to size?', draw).id, 'id-2')
  })
})

test.group('T-UI-075 the name, the email and the code', () => {
  test('T-UI-075 a name is 1 to 80 characters in code points after trimming', ({ assert }) => {
    assert.isTrue(nameFits('Sita'))
    assert.isTrue(nameFits('  Sita  '))
    assert.isFalse(nameFits(''))
    assert.isFalse(nameFits('   '))
    assert.isTrue(nameFits('a'.repeat(GUEST_NAME_MAX)))
    assert.isFalse(nameFits('a'.repeat(GUEST_NAME_MAX + 1)))
    // 80 emoji are 80 code points, though 160 UTF-16 units.
    assert.isTrue(nameFits('😀'.repeat(GUEST_NAME_MAX)))
    assert.isFalse(nameFits('😀'.repeat(GUEST_NAME_MAX + 1)))
    assert.isFalse(nameFits('Sita\u0000'))
  })

  test('T-UI-075 a name is trimmed and NFC-normalised, as the server keeps it', ({ assert }) => {
    assert.equal(cleanName('  Rene\u0301e '), 'Ren\u00e9e')
    assert.equal(GUEST_NAME_MAX, 80)
  })

  test('T-UI-075 an email is shown back trimmed and in lower case, once it looks like one', ({
    assert,
  }) => {
    assert.equal(cleanEmail('  Sita@Example.COM '), 'sita@example.com')
    assert.isTrue(emailFits('  Sita@Example.COM '))
    assert.isTrue(emailFits('a@b.co'))
    for (const bad of ['', 'sita', 'sita@', '@example.com', 'sita@example', 'si ta@example.com']) {
      assert.isFalse(emailFits(bad), bad)
    }
    // The reserved domain has no mailbox, and more than 254 characters is refused.
    assert.isFalse(emailFits('sita@example.invalid'))
    assert.isFalse(emailFits(`${'a'.repeat(250)}@b.co`))
    assert.isTrue(emailFits(`${'a'.repeat(247)}@b.co`))
  })

  test('T-UI-075 spaces in a code are dropped, and only six digits are sent', ({ assert }) => {
    assert.equal(cleanCode(' 123 456 '), '123456')
    assert.equal(cleanCode('123\u00a0456'), '123456')
    assert.isTrue(codeFits('123456'))
    assert.isTrue(codeFits('123 456'))
    for (const bad of ['', '12345', '1234567', '12345a', 'abcdef', '12-3456']) {
      assert.isFalse(codeFits(bad), bad)
    }
  })

  test('T-UI-075 a guest is sent as the checked name and email with the confirmation', ({
    assert,
  }) => {
    assert.deepEqual(
      guestOf({ name: '  Sita ', email: ' Sita@Example.com ', ageConfirmed: true }),
      { name: 'Sita', email: 'sita@example.com', age_confirmed: true }
    )
  })

  test('T-UI-075 the address in a message is cut at its mark, so it can be set in bold', ({
    assert,
  }) => {
    const text = `Is ${EMAIL_MARK} right? Whoever reads email at that address can open this chat.`
    assert.deepEqual(aroundEmail(text), {
      before: 'Is ',
      after: ' right? Whoever reads email at that address can open this chat.',
    })
    assert.deepEqual(aroundEmail('No address here.'), { before: 'No address here.', after: '' })
  })
})

const refusal = (code: string, errors: Refusal['errors'] = undefined): Refusal => ({
  code,
  errors,
})
const unauthenticated = refusal('UNAUTHENTICATED')
const stale = refusal('FORBIDDEN')
const onField = (field: string, code: string) => refusal('VALIDATION_FAILED', [{ field, code }])

test.group('T-UI-075 what each answer means in a guest window', () => {
  const rows: { call: GuestCall; problem: Refusal; expected: GuestMeaning; order?: boolean }[] = [
    // The first list: a 401 is "no chats yet" and is not sent again.
    { call: 'first_list', problem: unauthenticated, expected: 'no_chats' },
    { call: 'first_list', problem: refusal('INTERNAL'), expected: 'retry' },
    { call: 'first_list', problem: refusal('RATE_LIMITED'), expected: 'wait' },
    // A later read, a send, a read mark and a start without `guest`: the browser or the chat is gone.
    { call: 'read', problem: unauthenticated, expected: 'lost' },
    { call: 'read', problem: refusal('NOT_FOUND'), expected: 'lost' },
    { call: 'read', problem: refusal('INTERNAL'), expected: 'retry' },
    { call: 'send', problem: unauthenticated, expected: 'lost' },
    { call: 'send', problem: refusal('NOT_FOUND'), expected: 'lost' },
    { call: 'mark', problem: unauthenticated, expected: 'lost' },
    { call: 'mark', problem: refusal('NOT_FOUND'), expected: 'lost' },
    { call: 'mark', problem: refusal('PROVIDER_UNAVAILABLE'), expected: 'paused' },
    { call: 'start', problem: unauthenticated, expected: 'lost' },
    // A 403 that is not the stale page is the shop's, and the stale page alone is "try again".
    { call: 'send', problem: refusal('SHOP_NOT_ACTIVE'), expected: 'shop_inactive' },
    { call: 'send', problem: stale, expected: 'retry' },
    { call: 'start_guest', problem: stale, expected: 'retry' },
    { call: 'verify_code', problem: stale, expected: 'retry' },
    { call: 'request_code', problem: stale, expected: 'retry' },
    // A start with `guest` or a request for a code that is still refused: the press says why.
    { call: 'start_guest', problem: unauthenticated, expected: 'retry' },
    { call: 'request_code', problem: unauthenticated, expected: 'retry' },
    // A try of a code that the server no longer knows a browser for: step 3 again.
    { call: 'verify_code', problem: unauthenticated, expected: 'email_step' },
    // Chat paused, and a start that finds no active shop; an order's start speaks of the order.
    { call: 'send', problem: refusal('PROVIDER_UNAVAILABLE'), expected: 'paused' },
    { call: 'start_guest', problem: refusal('PROVIDER_UNAVAILABLE'), expected: 'paused' },
    { call: 'request_code', problem: refusal('PROVIDER_UNAVAILABLE'), expected: 'paused' },
    { call: 'verify_code', problem: refusal('PROVIDER_UNAVAILABLE'), expected: 'paused' },
    { call: 'start_guest', problem: refusal('NOT_FOUND'), expected: 'shop_inactive' },
    { call: 'start', problem: refusal('NOT_FOUND'), expected: 'shop_inactive' },
    { call: 'start_guest', problem: refusal('NOT_FOUND'), expected: 'order_lost', order: true },
    { call: 'start', problem: refusal('NOT_FOUND'), expected: 'order_lost', order: true },
    { call: 'request_code', problem: refusal('NOT_FOUND'), expected: 'retry' },
    // 429 is the button's own wait.
    { call: 'start_guest', problem: refusal('RATE_LIMITED'), expected: 'wait' },
    { call: 'request_code', problem: refusal('RATE_LIMITED'), expected: 'wait' },
    { call: 'verify_code', problem: refusal('RATE_LIMITED'), expected: 'wait' },
    { call: 'send', problem: refusal('INTERNAL'), expected: 'retry' },
    { call: 'start_guest', problem: refusal('INTERNAL'), expected: 'retry' },
    // A call of the ⋮ menu is a write into the open chat, as a send is (chat part C6).
    { call: 'menu', problem: unauthenticated, expected: 'lost' },
    { call: 'menu', problem: refusal('NOT_FOUND'), expected: 'lost' },
    { call: 'menu', problem: stale, expected: 'retry' },
    { call: 'menu', problem: refusal('PROVIDER_UNAVAILABLE'), expected: 'paused' },
    { call: 'menu', problem: refusal('RATE_LIMITED'), expected: 'wait' },
    { call: 'menu', problem: refusal('INTERNAL'), expected: 'retry' },
    // A side has blocked the chat.
    { call: 'send', problem: refusal('CHAT_BLOCKED'), expected: 'blocked' },
    { call: 'start', problem: refusal('CHAT_BLOCKED'), expected: 'blocked' },
    { call: 'start_guest', problem: refusal('CHAT_BLOCKED'), expected: 'blocked' },
  ]

  test('T-UI-075 a {call} answered {label} means {expected}')
    .with(
      rows.map((row) => ({
        ...row,
        label: `${row.problem.code}${row.order === true ? ' for an order' : ''}`,
      }))
    )
    .run(({ assert }, { call, problem, expected, order }) => {
      assert.equal(guestMeaning(call, problem, { order }), expected)
    })

  test('T-UI-075 a 422 on the guest members lands on their fields', ({ assert }) => {
    for (const field of ['guest.name', 'guest.email', 'guest.age_confirmed']) {
      assert.equal(guestMeaning('start_guest', onField(field, 'required')), 'fields', field)
    }
    assert.deepEqual(
      fieldMessages(
        refusal('VALIDATION_FAILED', [
          { field: 'guest.name', code: 'max_length' },
          { field: 'guest.email', code: 'email' },
          { field: 'guest.age_confirmed', code: 'accepted' },
        ])
      ),
      { name: 'name_rule', email: 'email_rule', age_confirmed: 'age_rule' }
    )
  })

  test('T-UI-075 a 422 in the steps of the code lands on `email` and `code`', ({ assert }) => {
    assert.equal(guestMeaning('request_code', onField('email', 'email')), 'fields')
    assert.equal(guestMeaning('verify_code', onField('email', 'email')), 'fields')
    assert.equal(guestMeaning('verify_code', onField('code', 'regex')), 'fields')
    assert.deepEqual(fieldMessages(onField('email', 'email')), { email: 'email_rule' })
    // Every code that does not work is one message; a malformed one is the rule.
    assert.deepEqual(fieldMessages(onField('code', 'code_incorrect')), { code: 'code_incorrect' })
    assert.deepEqual(fieldMessages(onField('code', 'regex')), { code: 'code_rule' })
    assert.deepEqual(fieldMessages(onField('code', 'required')), { code: 'code_rule' })
  })

  test('T-UI-075 `required` on `guest` opens step 2, `not_allowed` says somebody signed in', ({
    assert,
  }) => {
    for (const call of ['start', 'start_guest'] as GuestCall[]) {
      assert.equal(guestMeaning(call, onField('guest', 'required')), 'details', call)
      assert.equal(guestMeaning(call, onField('guest', 'not_allowed')), 'signed_in', call)
    }
    assert.equal(guestMeaning('start_guest', onField('guest.email', 'not_allowed')), 'signed_in')
    assert.equal(guestMeaning('request_code', onField('email', 'not_allowed')), 'signed_in')
    assert.equal(guestMeaning('verify_code', onField('email', 'not_allowed')), 'signed_in')
  })

  test('T-UI-075 any other 422 of a first message leads back to the question', ({ assert }) => {
    for (const field of [
      'body',
      'client_message_id',
      'item',
      'item.shop_order_number',
      'entry_point',
    ]) {
      assert.equal(guestMeaning('start_guest', onField(field, 'invalid')), 'question', field)
      assert.equal(guestMeaning('start', onField(field, 'invalid')), 'question', field)
    }
    // A 422 of a later message is only "try again".
    assert.equal(guestMeaning('send', onField('body', 'max_length')), 'retry')
  })

  test('T-UI-075 a product that is no longer for sale is a state of its own, not a repeat', ({
    assert,
  }) => {
    const notListed = onField('item.product_public_id', 'not_listed')
    assert.equal(guestMeaning('start_guest', notListed), 'not_for_sale')
    assert.equal(guestMeaning('start', notListed), 'not_for_sale')
    assert.equal(
      guestMeaning('start_guest', onField('item.product_public_id', 'regex')),
      'question'
    )
  })

  test('T-UI-075 a signed-in customer window reads `required` on `guest` as signed out, and nothing else', ({
    assert,
  }) => {
    assert.isTrue(requiresGuest(onField('guest', 'required')))
    assert.isFalse(requiresGuest(onField('guest', 'not_allowed')))
    assert.isFalse(requiresGuest(onField('body', 'required')))
    assert.isFalse(requiresGuest(refusal('UNAUTHENTICATED')))
    assert.isFalse(requiresGuest({ code: 'VALIDATION_FAILED' }))
  })

  test('T-UI-075 a try of a code that got no answer is checked against the list before it says no', ({
    assert,
  }) => {
    assert.isTrue(readsBeforeNo({ answer: 'no_answer', earlierWithoutAnswer: false }))
    assert.isTrue(readsBeforeNo({ answer: 'no_answer', earlierWithoutAnswer: true }))
    // A wrong code after one that got no answer: the first may have been the right one.
    assert.isTrue(readsBeforeNo({ answer: 'incorrect', earlierWithoutAnswer: true }))
    assert.isFalse(readsBeforeNo({ answer: 'incorrect', earlierWithoutAnswer: false }))
  })
})

test.group('T-UI-075 what a refused start or send shows, and when the window says so', () => {
  const lost: GuestNotice = 'lost'
  const shows = (
    call: 'start_guest' | 'start' | 'send',
    answer: Parameters<typeof guestShows>[0]['answer'],
    lostNotice: GuestNotice = lost
  ) => guestShows({ call, answer, lostNotice })
  const nothing = {
    step: null,
    drop: null,
    closed: null,
    failure: null,
    sendFailed: false,
    fields: false,
  }

  test('T-UI-075 no answer, and a failure to try again, say "Not sent. Try again" where the press was', ({
    assert,
  }) => {
    for (const answer of ['no_answer', 'retry', 'email_step', 'no_chats'] as const) {
      assert.deepEqual(shows('start_guest', answer), { ...nothing, failure: 'retry' }, answer)
      assert.deepEqual(shows('start', answer), { ...nothing, sendFailed: true }, answer)
      assert.deepEqual(shows('send', answer), { ...nothing, sendFailed: true }, answer)
    }
  })

  test('T-UI-075 the cookie message and "signed in meanwhile" are step 2\'s notices', ({
    assert,
  }) => {
    assert.deepEqual(shows('start_guest', 'cookies'), { ...nothing, failure: 'cookies' })
    assert.deepEqual(shows('start_guest', 'signed_in'), { ...nothing, failure: 'signed_in' })
  })

  test('T-UI-075 a 422 on the fields shows nothing but the fields, a wait shows nothing at all', ({
    assert,
  }) => {
    assert.deepEqual(shows('start_guest', 'fields'), { ...nothing, fields: true })
    assert.deepEqual(shows('start_guest', 'wait'), nothing)
    assert.deepEqual(shows('send', 'wait'), nothing)
  })

  test('T-UI-075 a block shows nothing by itself: its note comes with the chat that is open', ({
    assert,
  }) => {
    for (const call of ['start_guest', 'start', 'send'] as const) {
      assert.deepEqual(shows(call, 'blocked'), nothing, call)
    }
  })

  test('T-UI-075 paused, a shop that stopped, an order and a product off sale take the composer place at the question', ({
    assert,
  }) => {
    for (const closed of ['paused', 'shop_inactive', 'order_lost', 'not_for_sale'] as const) {
      for (const call of ['start_guest', 'start', 'send'] as const) {
        assert.deepEqual(shows(call, closed), { ...nothing, step: 'question', closed }, closed)
      }
    }
  })

  test('T-UI-075 a chat that is gone is dropped with the notice of the window, and names the account', ({
    assert,
  }) => {
    assert.deepEqual(shows('send', 'lost'), { ...nothing, drop: { notice: 'lost' } })
    assert.deepEqual(shows('start', 'lost', 'lost_row'), {
      ...nothing,
      drop: { notice: 'lost_row' },
    })
    // `required` on `guest` drops it with no notice and opens step 2.
    assert.deepEqual(shows('start', 'details'), {
      ...nothing,
      step: 'details',
      drop: { notice: null },
    })
  })

  test('T-UI-075 another 422 of a first message goes back to the question', ({ assert }) => {
    assert.deepEqual(shows('start_guest', 'question'), {
      ...nothing,
      step: 'question',
      sendFailed: true,
    })
  })

  test('T-UI-075 a notice that comes with its list is announced; one that the list reads out is not', ({
    assert,
  }) => {
    // A chat lost while it was on the screen, the question's or a row's, is read by its list's `role="log"`.
    assert.isFalse(announcesNotice(true))
    // After the right code, or when a row's window opens, the list is mounted with its text in it.
    assert.isTrue(announcesNotice(false))
  })

  test('T-UI-075 an answer for a chat that is gone, or for another one, changes nothing', ({
    assert,
  }) => {
    assert.isTrue(stillOpen('c-1', 'c-1'))
    // Dropped, or another chat opened since: the answer is not for what is on the screen.
    assert.isFalse(stillOpen(null, 'c-1'))
    assert.isFalse(stillOpen('c-2', 'c-1'))
    // Asked when no chat was open: there is nothing to apply it to.
    assert.isFalse(stillOpen(null, null))
    assert.isFalse(stillOpen('c-1', null))
  })

  test("T-UI-075 a row's window opens its own chat, and after a right code the shop's newest when its own is gone", ({
    assert,
  }) => {
    const rows = ['c-9', 'c-4', 'c-2']
    // An entry point opens the newest.
    assert.equal(conversationToOpen({ knownId: null, afterCode: false, rows }), 'c-9')
    assert.equal(conversationToOpen({ knownId: null, afterCode: false, rows: [] }), null)
    // A row opens its own, before and after a code.
    assert.equal(conversationToOpen({ knownId: 'c-4', afterCode: false, rows }), 'c-4')
    assert.equal(conversationToOpen({ knownId: 'c-4', afterCode: true, rows }), 'c-4')
    // Its own is gone: before a code it is read all the same (its 404 is "not open here any more") ...
    assert.equal(conversationToOpen({ knownId: 'c-7', afterCode: false, rows }), 'c-7')
    // ... after one the shop's newest opens, and with none the window says there are none.
    assert.equal(conversationToOpen({ knownId: 'c-7', afterCode: true, rows }), 'c-9')
    assert.equal(conversationToOpen({ knownId: 'c-7', afterCode: true, rows: [] }), null)
  })

  test('T-UI-075 a code that opened a chat is told by a chat that was not there before', ({
    assert,
  }) => {
    assert.isTrue(newChatThere({ before: [], now: ['c-1'] }))
    assert.isTrue(newChatThere({ before: ['c-1'], now: ['c-1', 'c-2'] }))
    assert.isFalse(newChatThere({ before: ['c-1'], now: ['c-1'] }))
    assert.isFalse(newChatThere({ before: ['c-1'], now: [] }))
    assert.isFalse(newChatThere({ before: [], now: [] }))
  })

  test('T-UI-075 an answer is none when the network failed or the server did, chat paused excepted', ({
    assert,
  }) => {
    assert.isTrue(gotNoAnswer('offline'))
    assert.isTrue(gotNoAnswer({ code: 'INTERNAL', status: 500 }))
    assert.isTrue(gotNoAnswer({ code: 'INTERNAL', status: 502 }))
    assert.isTrue(gotNoAnswer({ code: 'INTERNAL', status: 504 }))
    // An answer: chat paused, a refusal, a 422, a 429.
    assert.isFalse(gotNoAnswer({ code: 'PROVIDER_UNAVAILABLE', status: 503 }))
    assert.isFalse(gotNoAnswer({ code: 'RATE_LIMITED', status: 429 }))
    assert.isFalse(gotNoAnswer({ code: 'VALIDATION_FAILED', status: 422 }))
    assert.isFalse(gotNoAnswer({ code: 'UNAUTHENTICATED', status: 401 }))
    assert.isFalse(gotNoAnswer({ code: 'INTERNAL' }))
  })

  test('T-UI-075 a notice of a step is gone with the step, but "gone" goes with the guest to step 3', ({
    assert,
  }) => {
    for (const kind of ['retry', 'cookies', 'paused', 'signed_in'] as const) {
      for (const step of ['question', 'details', 'email', 'code'] as GuestStep[]) {
        assert.isNull(failureAfterStep(kind, step), `${kind} ${step}`)
      }
    }
    assert.equal(failureAfterStep('gone', 'email'), 'gone')
    assert.isNull(failureAfterStep('gone', 'code'))
    assert.isNull(failureAfterStep('gone', 'details'))
    assert.isNull(failureAfterStep(null, 'email'))
  })
})

// A scripted answer of the server, and the press over it.
type Answer = 'ok' | 'offline' | Refusal
const OK_DATA = { answered: true }

function scripted(answers: Answer[], options: { refresh?: boolean[]; stopAfter?: number } = {}) {
  const log = { sends: 0, refreshes: 0, waits: [] as number[] }
  const refresh = [...(options.refresh ?? [])]
  const io: PressIo = {
    problemOf: (error) =>
      error !== null && typeof error === 'object' && 'code' in error ? (error as Refusal) : null,
    refresh: async () => {
      log.refreshes += 1
      return refresh.shift() ?? true
    },
    wait: async (ms) => {
      log.waits.push(ms)
    },
    stopped: () => options.stopAfter !== undefined && log.sends >= options.stopAfter,
  }
  const send = async () => {
    // A press that has lost its "once" would never end: past ten sends the network "fails", which
    // ends it, and the count it leaves fails the test instead of hanging it.
    if (log.sends >= 10) throw new Error('more than ten sends')
    const answer = answers[log.sends] ?? answers[answers.length - 1]
    log.sends += 1
    if (answer === 'ok') return OK_DATA
    if (answer === 'offline') throw new Error('network')
    throw answer
  }
  return { io, send, log }
}

async function press(
  call: GuestWrite,
  answers: Answer[],
  options: { unanswered?: boolean; refresh?: boolean[]; stopAfter?: number } = {}
) {
  const { io, send, log } = scripted(answers, options)
  const pressed = guestPress({ call, send, io, unanswered: options.unanswered })
  let thrown: unknown = null
  let data: unknown = null
  try {
    data = await pressed.run()
  } catch (error) {
    thrown = error
  }
  return { data, thrown, log, trail: pressed.trail }
}

const label = (answer: Answer) => (typeof answer === 'string' ? answer : answer.code)

test.group('T-UI-075 one press of a button', () => {
  test('T-UI-075 an answer sends nothing more', async ({ assert }) => {
    const result = await press('start_guest', ['ok'])
    assert.deepEqual(result.data, OK_DATA)
    assert.equal(result.log.sends, 1)
    assert.equal(result.log.refreshes, 0)
    assert.isFalse(result.trail.cookies)
  })

  test('T-UI-075 a start with `guest` and a request for a code that answer 401 are sent once more, exactly once', async ({
    assert,
  }) => {
    for (const call of ['start_guest', 'request_code'] as GuestWrite[]) {
      const mended = await press(call, [unauthenticated, 'ok'])
      assert.deepEqual(mended.data, OK_DATA, call)
      assert.equal(mended.log.sends, 2, call)
      assert.equal(mended.log.refreshes, 0, 'a 401 is mended by the cookie it set, not by a read')
      const refused = await press(call, [unauthenticated, unauthenticated, 'ok'])
      assert.equal(refused.log.sends, 2, call)
      assert.equal(refused.thrown, unauthenticated)
      assert.isTrue(refused.trail.cookies, 'a second 401 says the browser keeps no cookies')
    }
  })

  test('T-UI-075 a 403 FORBIDDEN is followed by one read and the same request once more', async ({
    assert,
  }) => {
    for (const call of [
      'start_guest',
      'start',
      'send',
      'menu',
      'request_code',
      'verify_code',
    ] as GuestWrite[]) {
      const result = await press(call, [stale, 'ok'])
      assert.deepEqual(result.data, OK_DATA, call)
      assert.equal(result.log.sends, 2, call)
      assert.equal(result.log.refreshes, 1, call)
      assert.isFalse(result.trail.cookies, call)
    }
  })

  test('T-UI-075 the cookie message is for a start with `guest` and a request for a code, after two refusals', async ({
    assert,
  }) => {
    const refusals = [unauthenticated, stale]
    for (const call of ['start_guest', 'request_code'] as GuestWrite[]) {
      for (const first of refusals) {
        for (const second of refusals) {
          const result = await press(call, [first, second])
          assert.equal(result.log.sends, 2, `${call} ${first.code} ${second.code}`)
          assert.isTrue(result.trail.cookies, `${call} ${first.code} ${second.code}`)
          assert.equal(result.thrown, second)
        }
      }
    }
    // The repeat answered something else: no cookie message.
    const other = await press('start_guest', [unauthenticated, refusal('VALIDATION_FAILED')])
    assert.isFalse(other.trail.cookies)
  })

  test('T-UI-075 on a send, a call of the ⋮ menu, a start without `guest` and a try of a code a 401 keeps its own meaning, also after a 403', async ({
    assert,
  }) => {
    for (const call of ['send', 'menu', 'start', 'verify_code'] as WindowWrite[]) {
      // At once: not sent again.
      const at = await press(call, [unauthenticated, 'ok'])
      assert.equal(at.log.sends, 1, call)
      assert.equal(at.thrown, unauthenticated, call)
      assert.isFalse(at.trail.cookies, call)
      // After a 403 and its read: the 401 is the answer, not a cookie message.
      const after = await press(call, [stale, unauthenticated])
      assert.equal(after.log.sends, 2, call)
      assert.equal(after.log.refreshes, 1, call)
      assert.equal(after.thrown, unauthenticated, call)
      assert.isFalse(after.trail.cookies, call)
      // A second 403 is not the cookie message either: it says "try again".
      const again = await press(call, [stale, stale])
      assert.equal(again.log.sends, 2, call)
      assert.isFalse(again.trail.cookies, call)
      assert.equal(guestMeaning(call, stale), 'retry', call)
    }
  })

  test('T-UI-075 only the code FORBIDDEN is the stale page: SHOP_NOT_ACTIVE is the shop', async ({
    assert,
  }) => {
    const shop = refusal('SHOP_NOT_ACTIVE')
    for (const call of ['send', 'start', 'start_guest'] as GuestWrite[]) {
      const result = await press(call, [shop, 'ok'])
      assert.equal(result.log.sends, 1, call)
      assert.equal(result.log.refreshes, 0, call)
      assert.equal(result.thrown, shop)
    }
  })

  test('T-UI-075 a read after a 403 that fails gives the 403 back, which says "try again"', async ({
    assert,
  }) => {
    for (const call of ['start_guest', 'send', 'request_code', 'verify_code'] as WindowWrite[]) {
      const result = await press(call, [stale, 'ok'], { refresh: [false] })
      assert.equal(result.log.sends, 1, call)
      assert.equal(result.log.refreshes, 1, call)
      assert.equal(result.thrown, stale, call)
      assert.isFalse(result.trail.cookies, call)
      assert.equal(guestMeaning(call, stale), 'retry', call)
    }
  })

  test('T-UI-075 no press sends a request more than twice, whatever mix of 401 and 403 comes back', async ({
    assert,
  }) => {
    const answers: Answer[] = [
      unauthenticated,
      stale,
      refusal('SHOP_NOT_ACTIVE'),
      refusal('INTERNAL'),
      'offline',
      'ok',
    ]
    const calls: GuestWrite[] = [
      'start_guest',
      'start',
      'send',
      'menu',
      'request_code',
      'verify_code',
    ]
    let presses = 0
    for (const call of calls) {
      for (const first of answers) {
        for (const second of answers) {
          for (const third of answers) {
            const result = await press(call, [first, second, third])
            presses += 1
            const mix = `${call}: ${[first, second, third].map(label).join(', ')}`
            assert.isAtMost(result.log.sends, 2, mix)
            assert.isAtMost(result.log.refreshes, 1, mix)
          }
        }
      }
    }
    assert.equal(presses, calls.length * answers.length ** 3)
  })

  test('T-UI-075 an error that is no answer (the network) is not sent again', async ({
    assert,
  }) => {
    for (const call of ['start_guest', 'request_code', 'send'] as GuestWrite[]) {
      const result = await press(call, ['offline', 'ok'])
      assert.equal(result.log.sends, 1, call)
      assert.instanceOf(result.thrown, Error)
    }
  })

  test('T-UI-075 nothing is sent again once the window is closed', async ({ assert }) => {
    const result = await press('start_guest', [unauthenticated, 'ok'], { stopAfter: 1 })
    assert.equal(result.log.sends, 1)
    assert.equal(result.thrown, unauthenticated)
    const stopped = await press('send', [stale, 'ok'], { stopAfter: 1 })
    assert.equal(stopped.log.sends, 1)
  })
})

test.group('T-UI-076 the press on the link in an email', () => {
  const notFound = refusal('NOT_FOUND')
  const paused = refusal('PROVIDER_UNAVAILABLE')
  const tooMany = refusal('RATE_LIMITED')

  test('T-UI-076 an answer is sent once, with no read and no word about cookies', async ({
    assert,
  }) => {
    const result = await press('open_link', ['ok'])
    assert.deepEqual(result.data, OK_DATA)
    assert.equal(result.log.sends, 1)
    assert.equal(result.log.refreshes, 0)
    assert.isFalse(result.trail.cookies)
  })

  test('T-UI-076 a 401 is sent once more, at once and with no read: the answer has set the browser a cookie', async ({
    assert,
  }) => {
    const mended = await press('open_link', [unauthenticated, 'ok'])
    assert.deepEqual(mended.data, OK_DATA)
    assert.equal(mended.log.sends, 2)
    assert.equal(mended.log.refreshes, 0)
    assert.isFalse(mended.trail.cookies)
  })

  test('T-UI-076 the 403 of a stale page is followed by one read of the list and the same request once more', async ({
    assert,
  }) => {
    const mended = await press('open_link', [stale, 'ok'])
    assert.deepEqual(mended.data, OK_DATA)
    assert.equal(mended.log.sends, 2)
    assert.equal(mended.log.refreshes, 1)
    assert.isFalse(mended.trail.cookies)
    // A read that fails gives the 403 back and sends nothing more.
    const unread = await press('open_link', [stale, 'ok'], { refresh: [false] })
    assert.equal(unread.thrown, stale)
    assert.equal(unread.log.sends, 1)
    assert.isFalse(unread.trail.cookies)
    assert.equal(openShows(stale, unread.trail.cookies), 'failed')
  })

  test('T-UI-076 two refusals of one press, each a 401 or a stale 403, say that the browser keeps no cookies', async ({
    assert,
  }) => {
    const refusals = [unauthenticated, stale]
    for (const first of refusals) {
      for (const second of refusals) {
        const result = await press('open_link', [first, second, 'ok'])
        const mix = `${first.code}, ${second.code}`
        assert.equal(result.log.sends, 2, mix)
        assert.isTrue(result.trail.cookies, mix)
        assert.equal(result.thrown, second, mix)
        // The page's words for it.
        assert.equal(openShows(result.thrown as Refusal, result.trail.cookies), 'cookies', mix)
      }
    }
    // The repeat answered something else: no cookie message, and the page reads its own state again.
    const other = await press('open_link', [unauthenticated, notFound])
    assert.isFalse(other.trail.cookies)
    assert.equal(openShows(other.thrown as Refusal, other.trail.cookies), 'read_again')
  })

  test('T-UI-076 a 404, a paused chat and a 429 are given back at once, and are not sent again', async ({
    assert,
  }) => {
    const shows: [Refusal, ReturnType<typeof openShows>][] = [
      [notFound, 'read_again'],
      [paused, 'paused'],
      [tooMany, 'wait'],
    ]
    for (const [answer, expected] of shows) {
      // Not even a press that is marked as sent before and unanswered, which is a start's rule.
      const result = await press('open_link', [answer, 'ok'], { unanswered: true })
      assert.equal(result.log.sends, 1, answer.code)
      assert.equal(result.log.refreshes, 0, answer.code)
      assert.deepEqual(result.log.waits, [], answer.code)
      assert.equal(result.thrown, answer, answer.code)
      assert.equal(openShows(answer, result.trail.cookies), expected, answer.code)
    }
  })

  test('T-UI-076 no answer is sent again: the connection may have been lost after the server answered', async ({
    assert,
  }) => {
    const result = await press('open_link', ['offline', 'ok'])
    assert.equal(result.log.sends, 1)
    assert.instanceOf(result.thrown, Error)
    assert.equal(openShows('offline', result.trail.cookies), 'failed')
  })

  test('T-UI-076 no mix of answers makes a press send more than twice or read more than once', async ({
    assert,
  }) => {
    const answers: Answer[] = [
      unauthenticated,
      stale,
      notFound,
      tooMany,
      refusal('INTERNAL'),
      'offline',
      'ok',
    ]
    let presses = 0
    for (const first of answers) {
      for (const second of answers) {
        for (const third of answers) {
          const result = await press('open_link', [first, second, third])
          presses += 1
          const mix = [first, second, third].map(label).join(', ')
          assert.isAtMost(result.log.sends, 2, mix)
          assert.isAtMost(result.log.refreshes, 1, mix)
        }
      }
    }
    assert.equal(presses, answers.length ** 3)
  })

  test('T-UI-076 the stop press is a `send`: sent once more after the 403 of a stale page and one read, and no cookie step, so a page left open does not fail an unsubscribe', async ({
    assert,
  }) => {
    const mended = await press('send', [stale, 'ok'])
    assert.deepEqual(mended.data, OK_DATA)
    assert.equal(mended.log.sends, 2)
    assert.equal(mended.log.refreshes, 1)
    assert.isFalse(mended.trail.cookies)
    // A page whose token is stale again, or whose read fails, says that it did not work, and says nothing of cookies.
    const again = await press('send', [stale, stale, 'ok'])
    assert.equal(again.log.sends, 2)
    assert.isFalse(again.trail.cookies)
    assert.equal(stopShows(again.thrown as Refusal), 'failed')
    const unread = await press('send', [stale, 'ok'], { refresh: [false] })
    assert.equal(unread.log.sends, 1)
    assert.equal(stopShows(unread.thrown as Refusal), 'failed')
    // A 401 is no cookie step here: it is given back at once, and the page says that it did not work.
    const signedOut = await press('send', [unauthenticated, 'ok'])
    assert.equal(signedOut.log.sends, 1)
    assert.isFalse(signedOut.trail.cookies)
    assert.equal(stopShows(signedOut.thrown as Refusal), 'failed')
    // A 404 and a 429 are the page's own answers and are never sent again.
    for (const [answer, expected] of [
      [notFound, 'not_open'],
      [tooMany, 'wait'],
    ] as const) {
      const result = await press('send', [answer, 'ok'])
      assert.equal(result.log.sends, 1, answer.code)
      assert.equal(result.log.refreshes, 0, answer.code)
      assert.equal(stopShows(result.thrown as Refusal), expected, answer.code)
    }
    // No answer at all is not sent again either.
    const offline = await press('send', ['offline', 'ok'])
    assert.equal(offline.log.sends, 1)
    assert.equal(stopShows('offline'), 'failed')
  })

  test('T-UI-076 nothing is sent again once the page has been left', async ({ assert }) => {
    const first = await press('open_link', [unauthenticated, 'ok'], { stopAfter: 1 })
    assert.equal(first.log.sends, 1)
    assert.equal(first.thrown, unauthenticated)
    const second = await press('open_link', [stale, 'ok'], { stopAfter: 1 })
    assert.equal(second.log.sends, 1)
    assert.equal(second.log.refreshes, 0)
  })
})

test.group('T-UI-075 a first message sent again after a lost answer', () => {
  const tooMany = refusal('RATE_LIMITED')

  test('T-UI-075 a 429 to a start sent for the first time shows its wait at once', async ({
    assert,
  }) => {
    const result = await press('start_guest', [tooMany, 'ok'])
    assert.equal(result.log.sends, 1)
    assert.deepEqual(result.log.waits, [])
    assert.equal(result.thrown, tooMany)
  })

  test('T-UI-075 a 429 to a start that was sent before and got no answer is sent again after 5 seconds', async ({
    assert,
  }) => {
    const result = await press('start_guest', [tooMany, 'ok'], { unanswered: true })
    assert.deepEqual(result.data, OK_DATA)
    assert.equal(result.log.sends, 2)
    assert.deepEqual(result.log.waits, [START_REPEAT_WAIT_MS])
    assert.equal(START_REPEAT_WAIT_MS, 5000)
  })

  test('T-UI-075 it goes at most three times more, and then the wait of the last 429 shows', async ({
    assert,
  }) => {
    const result = await press('start_guest', [tooMany], { unanswered: true })
    assert.equal(START_REPEATS, 3)
    assert.equal(result.log.sends, 1 + START_REPEATS)
    assert.deepEqual(result.log.waits, [5000, 5000, 5000])
    assert.equal(result.thrown, tooMany)
  })

  test('T-UI-075 only a start with `guest` is sent again after a 429', async ({ assert }) => {
    for (const call of ['start', 'send', 'request_code', 'verify_code'] as GuestWrite[]) {
      const result = await press(call, [tooMany, 'ok'], { unanswered: true })
      assert.equal(result.log.sends, 1, call)
      assert.deepEqual(result.log.waits, [], call)
    }
  })

  test('T-UI-075 the repeat is the same request, and a 401 after it is still mended once', async ({
    assert,
  }) => {
    const result = await press('start_guest', [tooMany, unauthenticated, 'ok'], {
      unanswered: true,
    })
    assert.deepEqual(result.data, OK_DATA)
    assert.equal(result.log.sends, 3)
  })
})

test.group('T-UI-075 the thread of a guest window', () => {
  const message = (id: string): ChatMessage => ({
    id,
    side: 'customer',
    kind: 'message',
    body: id,
    item: null,
    photo_count: 0,
    photos: [],
    created_at: '2026-12-20T05:00:00.000Z',
  })
  const open = { messages: [message('old-1'), message('old-2')], older: null }

  test('T-UI-075 a start that answers with the open conversation joins the thread', ({
    assert,
  }) => {
    const thread = startedThread(open, 'c-1', 'c-1', message('new'))
    assert.deepEqual(
      thread.messages.map((item) => item.id),
      ['new', 'old-1', 'old-2']
    )
    assert.isNull(thread.older)
    // With no conversation open, the first message is the thread.
    const first = startedThread(EMPTY_THREAD, null, 'c-1', message('new'))
    assert.deepEqual(
      first.messages.map((item) => item.id),
      ['new']
    )
  })

  test('T-UI-075 a start that answers with another conversation replaces the thread, never joins it', ({
    assert,
  }) => {
    const thread = startedThread(open, 'c-1', 'c-2', message('new'))
    assert.deepEqual(
      thread.messages.map((item) => item.id),
      ['new']
    )
    assert.isUndefined(thread.older)
  })

  test('T-UI-075 a guest window with a conversation reads it again when its tab is shown, a signed-in one does not', ({
    assert,
  }) => {
    assert.isTrue(readsOnShow({ signedIn: false, hasConversation: true }))
    assert.isFalse(readsOnShow({ signedIn: false, hasConversation: false }))
    assert.isFalse(readsOnShow({ signedIn: true, hasConversation: true }))
    assert.isFalse(readsOnShow({ signedIn: true, hasConversation: false }))
  })
})

test.group('T-UI-075 the guest’s Messages page: what a close says and what a code opened', () => {
  const problem = (code: string, status: number): Refusal => ({ code, status })

  test('T-UI-075 a refused close says that the chats are still open, except for a 429, which is the button’s wait, and for no answer at all, which leaves it unknown', ({
    assert,
  }) => {
    // The delete did not run: a second 403 (after the read), the shop's 409, an internal error of the app.
    assert.equal(closeShows(problem('FORBIDDEN', 403)), 'failed')
    assert.equal(closeShows(problem('UNAUTHENTICATED', 401)), 'failed')
    assert.equal(closeShows(problem('CONFLICT', 409)), 'failed')
    assert.equal(closeShows(problem('NOT_FOUND', 404)), 'failed')
    // A wait is shown next to the button, never as a failure.
    assert.equal(closeShows(problem('RATE_LIMITED', 429)), 'wait')
    // No answer: the network, a timeout, or a failure of the server that may have followed the commit.
    assert.equal(closeShows('offline'), 'unknown')
    assert.equal(closeShows(problem('INTERNAL', 500)), 'unknown')
    assert.equal(closeShows(problem('BAD_GATEWAY', 502)), 'unknown')
    // Chat paused is an answer, though the close does not ask for the switch: it is still open.
    assert.equal(closeShows(problem('PROVIDER_UNAVAILABLE', 503)), 'failed')
  })

  test('T-UI-075 after a right code the page says that the chats are open, or that there are none under the email when its list is still empty', ({
    assert,
  }) => {
    assert.equal(codeOpened(1), 'opened')
    assert.equal(codeOpened(20), 'opened')
    assert.equal(codeOpened(0), 'none')
  })

  test('T-UI-075 after a right code the page asks the refresher, again, then visits /messages, and on a later page makes one visit to the first page', ({
    assert,
  }) => {
    assert.deepEqual(asksAfterCode(false), ['read', 'read', 'visit'])
    // A chat the code opened is the newest, so a later page does not hold it: only the first page does.
    // One visit: a second would cancel what the guest pressed after an interrupted first.
    assert.deepEqual(asksAfterCode(true), ['visit'])
  })

  test('T-UI-075 a line about the list stands against a list with the same chats in any order, and goes with another', ({
    assert,
  }) => {
    assert.isTrue(lineStands([], []), 'closed here, and still nothing')
    assert.isTrue(lineStands(['a', 'b'], ['b', 'a']), 'the same chats, another order')
    // Another tab closed the chats: "open on this device" has nothing to say any more.
    assert.isFalse(lineStands(['a', 'b'], []))
    // Another tab opened one: "closed on this device" is not true of this list.
    assert.isFalse(lineStands([], ['a']))
    assert.isFalse(lineStands(['a', 'b'], ['a', 'c']))
    assert.isFalse(lineStands(['a'], ['a', 'a']), 'a list that repeats one is not the same list')
  })

  // The loop after a right code over fakes that count their asks and give up after ten, so a guard
  // that is gone ends the test with a count that fails it, not with a hang.
  function loop(options: {
    laterPage?: boolean
    read?: (string[] | null)[]
    visit?: (string[] | null)[]
    // Whether the page has been left or the chats closed, from the asks made so far.
    stopped?: (asks: string[]) => boolean
  }) {
    const asks: string[] = []
    const answers = { read: [...(options.read ?? [])], visit: [...(options.visit ?? [])] }
    const ask = (name: 'read' | 'visit') => async () => {
      if (asks.length >= 10) throw new Error('more than ten asks')
      asks.push(name)
      return answers[name].shift() ?? null
    }
    const done = listAfterCode<string[]>({
      laterPage: options.laterPage ?? false,
      read: ask('read'),
      visit: ask('visit'),
      stopped: () => options.stopped?.(asks) ?? false,
    })
    return { done, asks }
  }

  test('T-UI-075 the loop after a right code stops at the first ask that brings the list, and says which', async ({
    assert,
  }) => {
    const first = loop({ read: [['a']] })
    assert.deepEqual(await first.done, { kind: 'list', list: ['a'], by: 'read' })
    assert.deepEqual(first.asks, ['read'])
    const second = loop({ read: [null, ['a', 'b']] })
    assert.deepEqual(await second.done, { kind: 'list', list: ['a', 'b'], by: 'read' })
    assert.deepEqual(second.asks, ['read', 'read'])
    // An empty list is a list: the code opened nothing, which the page says.
    const empty = loop({ read: [[]] })
    assert.deepEqual(await empty.done, { kind: 'list', list: [], by: 'read' })
    // Only a visit says `visit`, and the page ends its forgetting by itself then.
    const visited = loop({ read: [null, null], visit: [['a']] })
    assert.deepEqual(await visited.done, { kind: 'list', list: ['a'], by: 'visit' })
    assert.deepEqual(visited.asks, ['read', 'read', 'visit'])
  })

  test('T-UI-075 when every ask fails and the page is still there, the loop says failed, after three asks on the first page and one visit on a later page', async ({
    assert,
  }) => {
    const first = loop({})
    assert.deepEqual(await first.done, { kind: 'failed' })
    assert.deepEqual(first.asks, ['read', 'read', 'visit'])
    const later = loop({ laterPage: true })
    assert.deepEqual(await later.done, { kind: 'failed' })
    assert.deepEqual(later.asks, ['visit'], 'nothing follows an interrupted visit')
    const laterOk = loop({ laterPage: true, visit: [['new']] })
    assert.deepEqual(await laterOk.done, { kind: 'list', list: ['new'], by: 'visit' })
    assert.deepEqual(laterOk.asks, ['visit'])
  })

  test('T-UI-075 the loop runs on no more once the page is left (Back, a link, the unmounting) while a read runs, and uses no answer', async ({
    assert,
  }) => {
    // The page is left while the first read runs: that read answers null (it was cancelled) or even
    // the list, and neither is for the page that is there now. No second read, no visit.
    for (const answer of [null, ['a']]) {
      const left = loop({ read: [answer], stopped: (asks) => asks.length >= 1 })
      assert.deepEqual(await left.done, { kind: 'stopped' })
      assert.deepEqual(left.asks, ['read'])
    }
    // The same on a later page, where a link pressed during the visit interrupts it.
    const link = loop({ laterPage: true, stopped: (asks) => asks.length >= 1 })
    assert.deepEqual(await link.done, { kind: 'stopped' })
    assert.deepEqual(link.asks, ['visit'])
    // Left before the first ask: nothing is asked.
    const gone = loop({ read: [['a']], stopped: () => true })
    assert.deepEqual(await gone.done, { kind: 'stopped' })
    assert.deepEqual(gone.asks, [])
    // Left between two asks: the second is not made.
    const between = loop({ read: [null, ['a']], stopped: (asks) => asks.length >= 1 })
    assert.deepEqual(await between.done, { kind: 'stopped' })
    assert.deepEqual(between.asks, ['read'])
  })

  test('T-UI-075 a close while the code’s read is under way stops the loop, and the chats that the read brought do not undo it', async ({
    assert,
  }) => {
    // The read began before the close and brings the chats that the close has just ended: the loop
    // is stopped by then, so it brings no list and ends no forgetting.
    const closing = loop({ read: [['old chat']], stopped: (asks) => asks.length >= 1 })
    assert.deepEqual(await closing.done, { kind: 'stopped' })
    // And in the second read, or in the visit, the same.
    const second = loop({ read: [null, ['old chat']], stopped: (asks) => asks.length >= 2 })
    assert.deepEqual(await second.done, { kind: 'stopped' })
    assert.deepEqual(second.asks, ['read', 'read'])
    const visit = loop({
      read: [null, null],
      visit: [['old chat']],
      stopped: (asks) => asks.length >= 3,
    })
    assert.deepEqual(await visit.done, { kind: 'stopped' })
    assert.deepEqual(visit.asks, ['read', 'read', 'visit'])
  })

  test('T-UI-075 no order makes the loop ask more than three times', async ({ assert }) => {
    // Every combination of answers and of the moment the page goes: the loop always ends, and in three asks at most.
    const answers: (string[] | null)[] = [null, ['a']]
    for (const laterPage of [false, true]) {
      for (const first of answers) {
        for (const second of answers) {
          for (const third of answers) {
            for (const leaves of [1, 2, 3, 99]) {
              const run = loop({
                laterPage,
                read: [first, second],
                visit: [third],
                stopped: (asks) => asks.length >= leaves,
              })
              await run.done
              assert.isAtMost(run.asks.length, 3)
            }
          }
        }
      }
    }
  })

  test('T-UI-075 the close is pressed as a send is: a 403 goes once more after one read, a second 403 is given back, and none of it says that the browser keeps no cookies', async ({
    assert,
  }) => {
    const mended = await press('send', [stale, 'ok'])
    assert.deepEqual(mended.data, OK_DATA)
    assert.equal(mended.log.sends, 2)
    assert.equal(mended.log.refreshes, 1)
    // A second 403: given back as it is, and the dialog says that the chats are still open.
    const refused = await press('send', [stale, stale, 'ok'])
    assert.equal(refused.thrown, stale)
    assert.equal(refused.log.sends, 2)
    assert.isFalse(refused.trail.cookies)
    assert.equal(closeShows(stale), 'failed')
    // The read after a 403 fails: nothing is sent again, and the same words.
    const unread = await press('send', [stale, 'ok'], { refresh: [false] })
    assert.equal(unread.thrown, stale)
    assert.equal(unread.log.sends, 1)
    // A 401 is its own answer, sent once, and never the cookie message.
    const signedOut = await press('send', [unauthenticated, 'ok'])
    assert.equal(signedOut.thrown, unauthenticated)
    assert.equal(signedOut.log.sends, 1)
    assert.isFalse(signedOut.trail.cookies)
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
// The window's one hook in its two files: what it reads, and what it writes (`useChatSend`).
const windowHook = () =>
  `${read('hooks/use_chat_conversation.ts')}\n${read('hooks/use_chat_send.ts')}`
const chatCatalog = () =>
  JSON.parse(readFileSync(`${lang}chat.json`, 'utf8')) as Record<string, string>

function sourceFiles(dir: string, files: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) sourceFiles(path, files)
    else if (/\.tsx?$/.test(entry.name)) files.push(path)
  }
  return files
}

test.group('T-UI-075 the words of the steps', () => {
  test('T-UI-075 the words are the approved ones', ({ assert }) => {
    const chat = chatCatalog()
    const words: Record<string, string> = {
      'guest.continue': 'Chatted with us before? Continue that chat',
      'guest.back': 'Back',
      'guest.heading': 'Where should the reply go?',
      'guest.name': 'Your name',
      'guest.name_rule': 'Enter your name, up to {max} characters.',
      'guest.email': 'Your email',
      'guest.email_help':
        "We'll email you here if the shop answers while you're away. The shop sees your name, never your email.",
      'guest.email_rule': 'Enter an email address, like name@example.com.',
      'guest.age': "I'm 18 or older",
      'guest.age_rule': 'Confirm that you are 18 or older to send your message.',
      'guest.check_email':
        'Is {email} right? Whoever reads email at that address can open this chat.',
      'guest.send': 'Send message',
      'guest.sending': 'Sending…',
      'guest.accept': 'By sending you accept the',
      'guest.accept_link': 'privacy notice',
      'guest.have_account': 'Have an account?',
      'guest.sign_in': 'Sign in',
      'guest.cookies':
        'Your browser is blocking cookies, and chat needs one to keep your chat open on this device. Allow cookies for this site, then try again.',
      'guest.signed_in': "You're signed in on this browser now. Reload the page to go on.",
      'guest.reload': 'Reload the page',
      'guest.lost':
        "This chat isn't open on this device any more. If you have an account, sign in to find it. Or continue it with a code, or send your message to start a new one.",
      'guest.lost_row':
        "This chat isn't open on this device any more. If you have an account, sign in to find it, or continue it with a code.",
      'guest.not_for_sale':
        "This product isn't for sale any more, so you can't ask about it here. Ask {shop} from another product's page.",
      'guest.order_lost':
        "We can't take a question about this order here now. Look the order up again to ask from its page.",
      'guest.order_link': 'Track an order',
      'guest.no_chat':
        'There is no chat with {shop} under this email. Send your question to start one.',
      'code.email_heading': 'Continue an earlier chat',
      'code.email_body':
        "Enter the email you used for your chat. If there are chats under it, we'll send a 6-digit code that opens them on this device.",
      'code.email_help':
        'This device opens the chats of one email at a time. A new email takes the place of the last one.',
      'code.send': 'Send code',
      'code.sending': 'Sending…',
      'code.have_code': 'I already have a code',
      'code.heading': 'Enter the code',
      'code.body':
        "If you've chatted with us using this email, we've sent a code to {email}. It works for 10 minutes.",
      'code.have_body':
        'Enter the newest code you asked for on this device. We emailed it to {email}.',
      'code.field': '6-digit code',
      'code.help': 'Use the newest code if you asked more than once.',
      'code.rule': 'Enter the 6 digits from the email.',
      'code.incorrect': "That code didn't work. Use the newest code, or ask for another one.",
      'code.open': 'Open my chats',
      'code.opening': 'Checking…',
      'code.again': 'Send a new code',
      'code.sent_again':
        "If you've chatted with us using this email, we've sent a new code. Use the newest code.",
      'code.gone': "This code can't be used here any more. Ask for a new one.",
      'code.failed': "That didn't work. Check your connection and try again.",
      'code.no_chat_row': 'There are no chats with {shop} under this email.',
      'mine.sign_in': 'Chats in your account show once you sign in.',
    }
    for (const [key, text] of Object.entries(words)) assert.equal(chat[key], text, key)
  })

  test('T-UI-075 of the texts of the guest steps only the help under "Your email" says that an answer comes by email, and none says "the newest email"', ({
    assert,
  }) => {
    const chat = chatCatalog()
    const steps = Object.entries(chat).filter(([key]) => /^(guest|code|mine)\./.test(key))
    assert.isAtLeast(steps.length, 40)
    // What a promise of an email looks like: the answer and "by email", or a verb that says it will email.
    const promises = (text: string) =>
      /\b(answer|answers|reply|replies|response|message|messages)\b[^.?]{0,60}\b(emailed|by email|to your email|in your inbox|to your inbox)\b/i.test(
        text
      ) ||
      // "The email you used" is an address, not a promise.
      /\b(notify|notification|email you(?! used)|emails you|we will email|we'll email)\b/i.test(
        text
      )
    // One key may promise it (chat part C4), and it is exactly this one, in the words of 08 §3.1.
    assert.deepEqual(
      steps.filter(([, text]) => promises(text)).map(([key]) => key),
      ['guest.email_help']
    )
    assert.equal(
      chat['guest.email_help'],
      "We'll email you here if the shop answers while you're away. The shop sees your name, never your email."
    )
    // Two kinds of chat email reach one inbox, so a code is "the newest code", never "the newest email".
    for (const [key, text] of Object.entries(chat)) assert.notMatch(text, /newest email/i, key)
    // The chat says "the answer shows up here", never "by email", and a new chat says that photos come after
    // the first message (chat part C5).
    assert.equal(
      chat['thread.empty'],
      'Ask {shop} a question. The answer shows up here. You can add photos after your first message.'
    )
  })

  test('T-UI-075 the lost chat names the account first, with the link "Sign in"', ({ assert }) => {
    const chat = chatCatalog()
    assert.match(chat['guest.lost'], /any more\. If you have an account, sign in to find it\./)
    assert.match(chat['guest.lost_row'], /any more\. If you have an account, sign in to find it/)
    const chatWindow = read('components/chat/chat_window.tsx')
    // The lost words come with the link, in a window of the question and in one of a row.
    assert.match(
      chatWindow,
      /chat\.notice === 'lost' \|\| chat\.notice === 'lost_row'\s*\?\s*\(\s*<SignInLink returnTo=\{returnTo\} onFollow=\{onFollow\} \/>/
    )
  })
})

test.group('T-UI-075 the wiring of the steps', () => {
  test('T-UI-075 the steps are in the window own dialog, in the window chunk, and no second dialog opens', ({
    assert,
  }) => {
    const chatWindow = read('components/chat/chat_window.tsx')
    assert.match(
      chatWindow,
      /^import \{ GuestDetails \} from '~\/components\/chat\/guest_details'$/m
    )
    assert.match(
      chatWindow,
      /^import \{ ContinueChat \} from '~\/components\/chat\/continue_chat'$/m
    )
    assert.include(chatWindow, '<GuestDetails')
    assert.include(chatWindow, '<ContinueChat')
    // Both are drawn inside `Conversation`, under the one `SheetContent` and its header.
    assert.equal(chatWindow.match(/<SheetContent\b/g)?.length, 1)
    assert.isBelow(chatWindow.indexOf('<SheetContent'), chatWindow.indexOf('<GuestDetails'))
    assert.isBelow(chatWindow.indexOf('<SheetContent'), chatWindow.indexOf('<ContinueChat'))
    for (const path of [
      'components/chat/guest_details.tsx',
      'components/chat/continue_chat.tsx',
      'components/chat/guest_links.tsx',
      'components/chat/failure_alert.tsx',
    ]) {
      assert.notMatch(
        read(path),
        /components\/ui\/(dialog|sheet|alert-dialog|drawer|popover)|confirm_dialog|<Dialog\b|<Sheet\b/,
        path
      )
    }
  })

  test('T-UI-075 the steps load with the window on its first press, and with no page', ({
    assert,
  }) => {
    const launcher = read('components/chat/chat_launcher.tsx')
    // The launcher knows the unsent text by a type only, which costs no code.
    assert.notMatch(
      launcher,
      /^import (?!type )[^\n]*(guest_details|continue_chat|guest_chat|guest_links|@tanstack\/react-form)/m
    )
    assert.include(launcher, "import('~/components/chat/chat_window')")
    // Only the window imports the steps statically; a page that wants `ContinueChat` loads it on a press.
    const importers: string[] = []
    for (const path of sourceFiles(root)) {
      const source = withoutComments(readFileSync(path, 'utf8'))
      if (/^import [^\n]*from '~\/components\/chat\/(guest_details|continue_chat)'/m.test(source)) {
        importers.push(path.slice(root.length))
      }
    }
    assert.deepEqual(importers, ['components/chat/chat_window.tsx'])
  })

  test('T-UI-075 each step heading takes focus when it shows', ({ assert }) => {
    for (const path of ['components/chat/guest_details.tsx', 'components/chat/continue_chat.tsx']) {
      const source = read(path)
      // Step 2's heading is an `h3`; the email and code steps take their level from the caller.
      assert.match(source, /<(h3|Heading) ref=\{heading\} tabIndex=\{-1\}/, path)
      assert.match(source, /heading\.current\?\.focus\(\)/, path)
    }
    // Continue has two headings, one for each of its forms, at the level the caller says: `h3`
    // under the window's title, `h2` under the guest's page's `h1`, so no level is skipped.
    const cont = read('components/chat/continue_chat.tsx')
    assert.equal(cont.match(/<Heading ref=\{heading\} tabIndex=\{-1\}/g)?.length, 2)
    assert.equal(cont.match(/heading\.current\?\.focus\(\)/g)?.length, 2)
    assert.include(cont, "headingLevel = 'h3'")
  })

  test('T-UI-075 back at the question the focus goes to the field, the text in its place, or the heading', ({
    assert,
  }) => {
    const chatWindow = read('components/chat/chat_window.tsx')
    assert.include(chatWindow, 'focusAfterStep({')
    assert.include(chatWindow, 'field.current?.focus()')
    assert.include(chatWindow, `querySelector<HTMLElement>('[tabindex="-1"]')?.focus()`)
    // A window from a row whose chat is gone has no composer: the heading has the focus.
    assert.include(chatWindow, 'heading.current?.focus()')
    assert.include(chatWindow, 'composer: !rowGone')
  })

  test('T-UI-075 only the reads set which chat is open: the writing half looks at it and never sets it', ({
    assert,
  }) => {
    const sets = /\b(openId|session|seenRows|marked|caughtUp|reading|heldIds)\.current\s*=(?!=)/
    assert.match(read('hooks/use_chat_conversation.ts'), sets)
    assert.notMatch(read('hooks/use_chat_send.ts'), sets)
    assert.notMatch(read('hooks/use_chat_menu.ts'), sets)
  })

  test('T-UI-075 the hook follows no channel before a conversation exists, nor once it is gone', ({
    assert,
  }) => {
    const hook = windowHook()
    assert.match(hook, /conversationId === null \|\| phase === 'signed_out'\s*\? null/)
    assert.include(hook, "following: phase !== 'signed_out' && conversationId !== null")
    // A chat that is gone drops its conversation, so the channel and the timer let go.
    assert.match(hook, /const dropChat = useCallback\(/)
    assert.match(hook, /openId\.current = null[\s\S]{0,200}setConversation\(null\)/)
    // A read that was on its way does not bring a dropped chat back.
    assert.include(hook, 'stillOpen(openId.current, id)')
    // Nor does one more turn of a read that was asked for again just before the drop.
    assert.include(hook, '} while (mine.newestAgain && stillOpen(openId.current, id))')
    assert.include(hook, '} while (mine.listingAgain && stillOpen(openId.current, id))')
  })

  test('T-UI-075 a notice says whether its list was on the screen: a dropped chat had one, a read that finds none had not', ({
    assert,
  }) => {
    const hook = windowHook()
    // `dropChat` asks before it lets go of the conversation, and tells it with the notice.
    assert.match(
      hook,
      /const shown = openId\.current !== null[\s\S]{0,600}setNotice\(next\)\s*setNoticeListShown\(shown\)/
    )
    // The first read that finds no chat, and a read after a code, mount their list with the text in it.
    assert.match(hook, /setNotice\(emptyNotice\(\)\)\s*setNoticeListShown\(false\)/)
    assert.include(hook, '    noticeListShown,')
  })

  test('T-UI-075 a guest window with a conversation reads it when its tab is shown, whatever its channel', ({
    assert,
  }) => {
    const hook = windowHook()
    // A listener of its own: `useLiveChannel` reads on `visibilitychange` in the state `failed` only.
    assert.include(hook, 'wasVisible')
    assert.match(
      hook,
      /readsOnShow\(\{ signedIn, hasConversation: openId\.current !== null \}\)\) \{\s*void refreshNewest\(\)/
    )
    // A start answered with another conversation clears the thread first (`withNewest` merges).
    assert.include(hook, 'startedThread(current, previous, started, message)')
  })

  test('T-UI-075 Back, Escape and the close button: Escape is the steps, and Back waits', ({
    assert,
  }) => {
    const chatWindow = read('components/chat/chat_window.tsx')
    assert.match(
      chatWindow,
      /onEscapeKeyDown=\{\(event\) => \{\s*if \(escapeRef\.current\?\.\(\)\) event\.preventDefault\(\)/
    )
    const steps = read('hooks/use_guest_steps.ts')
    assert.include(steps, 'escapeTakenByStep(')
    assert.match(steps, /go\(\{ type: 'back', busy \}\)/)
    assert.include(windowHook(), 'useGuestSteps(mutation.pending || codeBusy || opening)')
    // "Back" and "Continue that chat" are `aria-disabled` while a request runs, as the buttons with a wait are.
    const links = read('components/chat/guest_links.tsx')
    assert.equal(links.match(/aria-disabled=\{busy \|\| undefined\}/g)?.length, 2)
    assert.match(links, /if \(!busy\) onBack\(\)/)
    assert.match(links, /if \(!busy\) onClick\(\)/)
    assert.match(steps, /go\(\{ type: 'continue', busy \}\)/)
    assert.include(
      read('components/chat/guest_details.tsx'),
      '<ContinueLink onClick={onContinue} busy={busy} />'
    )
    assert.include(chatWindow, '<ContinueLink onClick={guest.continueChat} busy={guest.busy} />')
    // The close button is the dialog's own and is not tied to a request.
    assert.include(chatWindow, '<SheetClose asChild>')
  })

  test('T-UI-075 each button has its own wait, and a 401 never visits the sign-in page', ({
    assert,
  }) => {
    const cont = read('components/chat/continue_chat.tsx')
    assert.equal(cont.match(/useApiMutation\(\{ signInOnUnauthenticated: false \}\)/g)?.length, 2)
    assert.include(cont, 'ask.run(pressed.run)')
    assert.include(cont, 'open.run(pressed.run)')
    assert.include(windowHook(), 'useApiMutation({ signInOnUnauthenticated: false })')
    // "I already have a code" sends nothing, so it waits for no 429, and stays usable during one.
    assert.match(
      cont,
      /<Button[^>]*aria-disabled=\{pending \|\| undefined\}[^>]*onClick=\{haveCode\}[^>]*>\s*\{t\('chat\.code\.have_code'\)\}/
    )
    assert.notMatch(cont, /function haveCode\(\) \{[^}]*retryIn/)
  })

  test('T-UI-075 the press that repeats a request is inside the send the mutation is given', ({
    assert,
  }) => {
    const hook = windowHook()
    assert.equal(hook.match(/mutation\.run\(pressed \? pressed\.run : request\)/g)?.length, 2)
    assert.include(hook, "guestPress({ call: 'send'")
    assert.match(hook, /const call: GuestWrite = details === null \? 'start' : 'start_guest'/)
    assert.match(
      read('components/chat/continue_chat.tsx'),
      /call: 'request_code'[\s\S]*call: 'verify_code'/
    )
  })

  test('T-UI-075 a notice above a button is a role="alert", and the steps of the question are read out politely', ({
    assert,
  }) => {
    // `FailureAlert` is the one notice above a button, in step 2 and in steps 3 and 4.
    assert.match(read('components/chat/failure_alert.tsx'), /<div role="alert"/)
    for (const path of ['components/chat/guest_details.tsx', 'components/chat/continue_chat.tsx']) {
      assert.include(read(path), '<FailureAlert', path)
    }
    // "A new code was asked for" is a status line that is there before its text is.
    assert.match(
      read('components/chat/continue_chat.tsx'),
      /<p role="status" className="text-sm">\s*\{sentAgain/
    )
    // A notice that comes with its list is not read out by the list: the window announces it, and
    // only for the ones that `announcesNotice` says (the chat lost on the screen is the log's).
    const chatWindow = read('components/chat/chat_window.tsx')
    assert.match(
      chatWindow,
      /useEffect\(\(\) => \{\s*if \(notice !== null && announcesNotice\(noticeListShown\)\) \{\s*announce\(emptyText\(notice, shopName\)\)\s*\}\s*\}, \[notice, noticeListShown, shopName\]\)/
    )
    assert.include(chatWindow, "import { announce } from '~/lib/announce'")
    // So that the same notice twice in a row is a new one: a code starts from no notice.
    assert.match(
      windowHook(),
      /codeVerified\.current = true\s*setNotice\(null\)\s*setPhase\('loading'\)/
    )
  })

  test('T-UI-075 ContinueChat is told where it is, and only the window shows the sign-in line', ({
    assert,
  }) => {
    const cont = read('components/chat/continue_chat.tsx')
    assert.match(cont, /place\.where === 'window'/)
    assert.include(cont, "t('chat.mine.sign_in')")
    assert.match(cont, /\| \{ where: 'messages' \}/)
    // The window says it is the window, and hands the link what a plain click needs.
    assert.include(
      read('components/chat/chat_window.tsx'),
      "place={{ where: 'window', returnTo, onFollow }}"
    )
    // The link follows a plain click only, as the window's sign-in links do.
    assert.match(
      read('components/chat/guest_links.tsx'),
      /onClick=\{\(event\) => \{\s*if \(!plainClick\(event\)\) return\s*event\.preventDefault\(\)\s*onFollow\(href\)/
    )
  })

  test('T-UI-075 a product that is not for sale and an order that takes no question are the composer note, which has the focus', ({
    assert,
  }) => {
    const chatWindow = read('components/chat/chat_window.tsx')
    assert.include(chatWindow, "t('chat.guest.not_for_sale', { shop })")
    assert.include(chatWindow, "if (note === 'order_lost') return t('chat.guest.order_lost')")
    // The link is the note's child, and no block of the window's own stands in for the composer:
    // the composer is what moves the focus to its note when it replaced the field (`noteTakesFocus`).
    assert.match(
      chatWindow,
      /noteExtra=\{\s*chat\.note === 'order_lost' \? \(\s*<TrackLink onFollow=\{onFollow\} \/>\s*\) :/
    )
    assert.lengthOf(chatWindow.match(/=== 'order_lost'/g) ?? [], 2)
    assert.equal(chatWindow.match(/<Composer\b/g)?.length, 1)
    assert.match(read('components/chat/composer.tsx'), /<\/p>\s*\{noteExtra\}/)
  })

  test('T-UI-075 in a signed-in customer window, `required` on `guest` reads as signed out', ({
    assert,
  }) => {
    const hook = windowHook()
    assert.match(
      hook,
      /call === 'start' && requiresGuest\(outcome\.problem\)\) \{\s*setPhase\('signed_out'\)/
    )
    // A signed-in customer's writes are not pressed: the 403 rule is a guest's.
    assert.match(hook, /const pressed = signedIn\s*\? null\s*: guestPress\(/)
  })

  test('T-UI-075 the first list answers before anything can be sent, for a guest too', ({
    assert,
  }) => {
    const hook = windowHook()
    // The window starts loading whoever the customer is; the composer shows once it has answered.
    assert.include(hook, "useState<ChatPhase>('loading')")
    assert.notInclude(hook, "signedIn ? 'loading' : 'signed_out'")
    assert.notMatch(hook, /if \(!signedIn\) return\s*\n\s*const abort/)
    assert.match(read('components/chat/chat_window.tsx'), /chat\.phase === 'loading'/)
    // A guest's first list is `first_list`, whose 401 is "no chats yet".
    assert.include(hook, "guestMeaning(first ? 'first_list' : 'read', outcome.problem)")
  })

  test('T-UI-075 the launcher keeps the unsent question with its ID while the page stays open', ({
    assert,
  }) => {
    const launcher = read('components/chat/chat_launcher.tsx')
    assert.match(launcher, /const unsent = useRef<Held \| null>\(null\)/)
    assert.include(launcher, 'held: unsent.current')
    assert.include(launcher, 'onHold={keep}')
    // A request outlives the window: what it learns later amends what is kept, and the launcher
    // only stores the result: the rule is applied in the window's chunk, not downloaded with a page.
    assert.match(
      launcher,
      /const amend = useCallback\(\(update: \(held: Held \| null\) => Held \| null\) => \{\s*unsent\.current = update\(unsent\.current\)/
    )
    assert.include(launcher, 'onAmend={amend}')
    assert.notInclude(launcher, 'heldAfter')
    assert.include(read('components/chat/chat_window.tsx'), 'heldAfter(current, change)')
    const hook = windowHook()
    // A message that is written tells it, whatever the window is by then; a start that is answered too.
    assert.equal(hook.match(/onChange\(\{\s*kind: 'sent'/g)?.length, 2)
    assert.equal(hook.match(/onChange\(\{\s*kind: 'answered'/g)?.length, 1)
    // A start with `guest` is "sent, not answered" for the launcher from the moment it goes.
    assert.match(
      hook,
      /if \(details !== null\) setUnansweredId\(prepared\.next\.id\)\s*const outcome/
    )
    assert.include(hook, 'useState<string | null>(\n    held?.unanswered === true')
    assert.include(hook, 'heldOf(draft, ')
    assert.include(hook, 'held?.attempt')
    assert.include(hook, "useState(held?.text ?? '')")
  })

  test('T-UI-075 nothing writes a name, an email, a question or a code to storage or a log', ({
    assert,
  }) => {
    const sources = [
      read('components/chat/guest_details.tsx'),
      read('components/chat/continue_chat.tsx'),
      read('components/chat/guest_links.tsx'),
      read('components/chat/failure_alert.tsx'),
      read('components/chat/chat_window.tsx'),
      read('components/chat/chat_launcher.tsx'),
      read('components/chat/close_chats_dialog.tsx'),
      read('pages/storefront/messages.tsx'),
      read('hooks/use_guest_messages.ts'),
      windowHook(),
      read('hooks/use_guest_steps.ts'),
      read('lib/guest_press.ts'),
      read('lib/chat_calls.ts'),
      readShared('ui/guest_chat.ts'),
    ]
    for (const source of sources) {
      assert.notMatch(
        source,
        /localStorage|sessionStorage|indexedDB|document\.cookie|window\.name|useRemember|\bconsole\.|\blogger\b|setItem\(|history\.(pushState|replaceState)|cookieStore/
      )
    }
  })

  test('T-UI-075 the rules are pure: no React, no page, no request in `guest_chat.ts`', ({
    assert,
  }) => {
    const source = readShared('ui/guest_chat.ts')
    const imports = [...source.matchAll(/\bfrom '([^']+)'/g)].map((match) => match[1])
    assert.isAtLeast(imports.length, 2)
    for (const path of imports) assert.match(path, /^\.\/|^\.\.\/api\/problem\.js$/, path)
    // The one line of the checkout it needs lives with the problem, not in the checkout's module.
    assert.include(source, "import { isStaleToken } from '../api/problem.js'")
    assert.notInclude(source, 'checkout_review')
    assert.notMatch(source, /\bwindow\b|\bdocument\b|\bfetch\(|setTimeout|Date\.now|crypto\./)
  })
  test('T-UI-075 a late answer is for the chat it was asked for: reads, a send, a mark, earlier messages', ({
    assert,
  }) => {
    const hook = windowHook()
    // The four reads and the two writes check that the chat is still the one open.
    assert.isAtLeast(hook.match(/stillOpen\(openId\.current, /g)?.length ?? 0, 6)
    // Reads on their way belong to their chat: a new chat has fresh flags, so its first read is made.
    assert.match(hook, /reading\.current = freshReading\(\)/)
    assert.equal(hook.match(/const mine = reading\.current/g)?.length, 2)
    assert.notMatch(hook, /reading\.current\.(newest|listing)/)
    // A send that succeeds after the chat was dropped joins no thread, but is not sent again, and the
    // header still learns that the chats changed (chat part C3).
    assert.match(
      hook,
      /setDraft\(\(current\) => draftAfterSend\(current, prepared\.sentDraft\)\)\s*photos\.sent\(prepared\.photoIds\)\s*onChange\(\{[^}]*\}\)\s*onChats\(\)\s*if \(!stillOpen\(openId\.current, id\)\) return false\s*setSent\(true\)/
    )
    // And a chat that is dropped forgets what was open: the next one starts with no "earlier" state.
    assert.match(hook, /reading\.current = freshReading\(\)[\s\S]{0,200}setEarlier\('idle'\)/)
  })

  test('T-UI-075 from a row, a right code opens the shop newest chat, and counts only a chat that was not there before', ({
    assert,
  }) => {
    const hook = windowHook()
    // A chat that was open when the code was entered is asked for first (chat part C6).
    assert.match(
      hook,
      /conversationToOpen\(\{\s*knownId: openBeforeCode\.current \?\? knownId,\s*afterCode: codeVerified\.current,/
    )
    assert.include(hook, 'newChatThere({')
    assert.include(hook, 'before: [...seenRows.current]')
    // What the code found is told even when it found nothing, and a retried read tells it as well.
    assert.match(
      hook,
      /setNotice\(emptyNotice\(\)\)\s*setNoticeListShown\(false\)\s*setPhase\('ready'\)\s*return 'none'/
    )
    assert.include(hook, "dropChat(during === 'refresh' ? lostNotice : emptyNotice())")
  })

  test('T-UI-075 one notice for the steps of the code, cleared by each request and each step, and one for step 2', ({
    assert,
  }) => {
    const cont = read('components/chat/continue_chat.tsx')
    assert.include(cont, 'useStepFailure<CodeFailure>(step)')
    assert.notMatch(cont, /useState<CodeFailure/)
    assert.equal(cont.match(/setFailure\(null\)/g)?.length, 2)
    // "Send a new code" empties the status line before it asks, so a new answer is read again.
    assert.match(cont, /setSentAgain\(false\)\s*const answer = await requestCode\(email\)/)
    assert.include(windowHook(), 'useStepFailure<StartFailure>(guest.step)')
    // The state is adjusted while rendering, not in an effect.
    assert.match(read('hooks/use_guest_steps.ts'), /if \(seen !== step\) \{\s*setSeen\(step\)/)
  })

  test('T-UI-075 no answer is read the same for a start with `guest` and for a try of a code', ({
    assert,
  }) => {
    assert.include(windowHook(), "gotNoAnswer(problem ?? 'offline')")
    assert.include(
      read('components/chat/continue_chat.tsx'),
      "'offline' in outcome || gotNoAnswer(outcome.problem)"
    )
  })

  test('T-UI-075 what a refused start shows is decided by `guestShows`, and the calls are in `chat_calls.ts`', ({
    assert,
  }) => {
    const hook = windowHook()
    assert.include(hook, 'guestShows({ call, answer, lostNotice })')
    assert.notMatch(hook, /meaning === '(order_lost|not_for_sale|shop_inactive|details)'/)
    assert.include(hook, "from '~/lib/chat_calls'")
    assert.notMatch(hook, /function (listConversations|listMessages|markRead|pageOf)\b/)
    const calls = read('lib/chat_calls.ts')
    for (const name of ['listConversations', 'listMessages', 'markRead', 'pageOf']) {
      assert.include(calls, `export function ${name}(`)
    }
    // The stale token's code is one definition, with the problem, and the checkout re-exports it.
    assert.include(read('../shared/api/problem.ts'), 'export function isStaleToken(')
    assert.include(readShared('ui/checkout_review.ts'), 'export { isStaleToken }')
  })
})

test.group('T-UI-075 the wiring of the guest’s close', () => {
  test('T-UI-075 the dialog presses closeGuestChats through a send press, shows what closeShows says, and hands the focus and the announcement to the page once it is gone', ({
    assert,
  }) => {
    const dialog = read('components/chat/close_chats_dialog.tsx')
    assert.include(dialog, "client.request('closeGuestChats'")
    assert.match(dialog, /guestPress\(\{\s*call: 'send',\s*send: request,/)
    assert.include(dialog, 'mutation.run(pressed.run)')
    assert.include(dialog, 'useApiMutation({ signInOnUnauthenticated: false })')
    assert.include(dialog, "closeShows('offline' in outcome ? 'offline' : outcome.problem)")
    // Tier 1, not a destructive one: the confirm button is not red (docs/08 §7.3).
    assert.include(dialog, 'destructive={false}')
    assert.include(dialog, 'retryIn={mutation.retryIn}')
    // The words are the catalog's, one for each failure.
    assert.include(dialog, "failed: () => t('chat.close.failed')")
    assert.include(dialog, "unknown: () => t('chat.close.unknown')")
    // The focus moves after the dialog's exit: the page is told then, and not at the 204.
    assert.match(
      dialog,
      /onCloseAutoFocus=\{\(event\) => \{\s*event\.preventDefault\(\)\s*if \(closed\.current\) \{\s*closed\.current = false\s*afterClosed\(\)\s*return\s*\}\s*opener\.current\?\.focus\(\)/
    )
    assert.match(dialog, /closed\.current = true\s*onOpenChange\(false\)\s*onClosed\(\)/)
  })

  test('T-UI-075 the page keeps the steps in the one reducer of the window and the dialog never sends the cookie message', ({
    assert,
  }) => {
    // No `cookies` message in the dialog: it has none of the window's words for it.
    assert.notInclude(read('components/chat/close_chats_dialog.tsx'), 'chat.guest.cookies')
    // The page and the window share `stepsAfter`, so Back leads the same way.
    assert.include(read('hooks/use_guest_messages.ts'), 'useReducer(stepsAfter, FIRST_STEPS)')
    assert.include(read('hooks/use_guest_steps.ts'), 'useReducer(stepsAfter, FIRST_STEPS)')
  })
})
