import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { CHAT_PHOTO_LAYOUT, CHAT_PHOTO_LIMITS, PHOTO_UPLOAD } from '#shared/constants/limits'
import {
  NO_PHOTOS,
  POLL_EVERY_MS,
  POLL_FOR_MS,
  POLL_SERVER_ERRORS,
  PUT_STALL_MS,
  allReadyNow,
  canAttach,
  canRetry,
  holdLeft,
  nextUp,
  photoRefusal,
  photosAfter,
  readyForHold,
  roomLeft,
  sendGate,
  sendPhotoIds,
  stateWord,
  unavailableIndexes,
  type PhotoAnswer,
  type PhotoCall,
  type PhotoEvent,
  type PhotoProblem,
  type PhotosState,
} from '#shared/ui/chat_photos'
import { attemptFor, chatFailure, sendBody, startBody } from '#shared/ui/chat_thread'
import type { HeldPhoto } from '#shared/ui/guest_chat'
import type { ShrunkBlob } from '#shared/ui/photo_shrink'
import { FALLBACK_RETRY_SECONDS } from '#shared/ui/retry_wait'

/*
 * T-UI-078 (docs/08 §3.1 "Photos in chat", §4.3 `Composer`, `PhotoAttachments`, §9.1; docs/09
 * §13.12 rules 11, 14 and 15; docs/06 §13.8 "Photos"; chat part C5): the photos of a message in the
 * composer, with no browser. Each photo's states and moves from the choice to the send, the room
 * for 5, where "Add photos" shows, when Send may go and why not, what a refusal of each call means
 * (a 503 pauses nothing, a 429 holds a photo and fails none), the poll's times, one new address after
 * a storage 403, "Try again" and Remove in each state, what a refused send does to the photos, the
 * photos of another conversation, and the one announcement. The hook and the components that
 * perform these are checked where they are built (`T-UI-078` in their own files).
 */

const NOW = 1_700_000_000_000

// What `shrinkPhoto` returns: the only kind of Blob that the state holds and that is put.
const jpeg = () => new Blob(['made smaller'], { type: 'image/jpeg' }) as ShrunkBlob

const run = (state: PhotosState, ...events: PhotoEvent[]) => events.reduce(photosAfter, state)

// A strip in a conversation that exists.
const opened = (id = 'c-1') =>
  photosAfter(NO_PHOTOS, { type: 'conversation_changed', conversationId: id })

const chosen = (...keys: string[]): PhotoEvent => ({ type: 'chosen', keys })
const shrunk = (key: string): PhotoEvent => ({
  type: 'shrunk',
  key,
  blob: jpeg(),
  width: 1200,
  height: 900,
})

// The events that bring a chosen photo to each place, one after the other.
const toWaiting = (key: string): PhotoEvent[] => [shrunk(key)]
const toUploading = (key: string, photoId = `server-${key}`): PhotoEvent[] => [
  ...toWaiting(key),
  { type: 'started', key },
  { type: 'created', key, photoId },
]
const toChecking = (key: string, now = NOW): PhotoEvent[] => [
  ...toUploading(key),
  { type: 'put_done', key },
  { type: 'completed', key, status: 'processing', rejection_reason: null, now },
]
const toReady = (key: string): PhotoEvent[] => [
  ...toChecking(key),
  { type: 'polled', key, status: 'ready', rejection_reason: null },
]

const at = (state: PhotosState, key: string) => state.photos.find((photo) => photo.key === key)
const kindOf = (state: PhotosState, key: string) => at(state, key)?.status.kind
const keysOf = (state: PhotosState) => state.photos.map((photo) => photo.key)

const problem = (
  code: string,
  status: number,
  extra: Partial<PhotoProblem> = {}
): PhotoProblem => ({
  code,
  status,
  ...extra,
})

const refuse = (
  key: string,
  call: PhotoCall,
  answer: PhotoAnswer,
  guest = false,
  now = NOW
): PhotoEvent => ({ type: 'refused_call', key, call, answer, guest, now })

const gate = (state: PhotosState, text = '', sending = false) =>
  sendGate({ text, photos: state, sending })

test.group('T-UI-078 a photo from the choice to ready', () => {
  test('T-UI-078 it is chosen, made smaller, goes up, is checked and is ready, in that order', ({
    assert,
  }) => {
    let state = run(opened(), chosen('a'))
    assert.deepEqual(at(state, 'a')?.status, { kind: 'preparing' })
    // Made smaller: its Blob is kept with it, for "Try again".
    state = photosAfter(state, shrunk('a'))
    assert.deepEqual(at(state, 'a')?.status, { kind: 'waiting' })
    assert.instanceOf(at(state, 'a')?.blob, Blob)
    assert.equal(at(state, 'a')?.width, 1200)
    // Its turn, the answer with its ID, and the PUT with its progress in whole percent.
    state = photosAfter(state, { type: 'started', key: 'a' })
    assert.deepEqual(at(state, 'a')?.status, { kind: 'uploading', progress: 0 })
    assert.isNull(at(state, 'a')?.photoId)
    state = photosAfter(state, { type: 'created', key: 'a', photoId: 'server-a' })
    assert.equal(at(state, 'a')?.photoId, 'server-a')
    state = photosAfter(state, { type: 'progress', key: 'a', fraction: 0.426 })
    assert.deepEqual(at(state, 'a')?.status, { kind: 'uploading', progress: 43 })
    // A fraction outside 0 to 1, or none, never draws a bar that is not one.
    state = photosAfter(state, { type: 'progress', key: 'a', fraction: 7 })
    assert.deepEqual(at(state, 'a')?.status, { kind: 'uploading', progress: 100 })
    state = photosAfter(state, { type: 'progress', key: 'a', fraction: Number.NaN })
    assert.deepEqual(at(state, 'a')?.status, { kind: 'uploading', progress: 0 })
    state = photosAfter(state, { type: 'put_done', key: 'a' })
    assert.deepEqual(at(state, 'a')?.status, { kind: 'uploading', progress: 100 })
    // The finish answers 202: the worker has it, and the clock starts.
    state = photosAfter(state, {
      type: 'completed',
      key: 'a',
      status: 'processing',
      rejection_reason: null,
      now: NOW,
    })
    assert.deepEqual(at(state, 'a')?.status, { kind: 'checking' })
    assert.equal(at(state, 'a')?.checkingSince, NOW)
    // A check that says it is still processing changes nothing; ready is ready.
    state = photosAfter(state, {
      type: 'polled',
      key: 'a',
      status: 'processing',
      rejection_reason: null,
    })
    assert.deepEqual(at(state, 'a')?.status, { kind: 'checking' })
    state = photosAfter(state, {
      type: 'polled',
      key: 'a',
      status: 'ready',
      rejection_reason: null,
    })
    assert.deepEqual(at(state, 'a')?.status, { kind: 'ready' })
    assert.equal(at(state, 'a')?.photoId, 'server-a')
  })

  test('T-UI-078 the hidden word of a tile has one word for getting ready and waiting for a turn', ({
    assert,
  }) => {
    const word = (...events: PhotoEvent[]) =>
      stateWord(run(opened(), chosen('a'), ...events).photos[0])
    assert.equal(word(), 'preparing')
    assert.equal(word(...toWaiting('a')), 'preparing')
    assert.equal(word(...toUploading('a')), 'uploading')
    assert.equal(word(...toChecking('a')), 'checking')
    assert.equal(word(...toReady('a')), 'ready')
    assert.equal(word({ type: 'refused', key: 'a', reason: 'cannot_open' }), 'failed')
  })

  test('T-UI-078 the finish can refuse a photo at once, with the reason it gives', ({ assert }) => {
    const state = run(opened(), chosen('a'), ...toUploading('a'), {
      type: 'completed',
      key: 'a',
      status: 'rejected',
      rejection_reason: 'This looks like it is not a photo.',
      now: NOW,
    })
    assert.deepEqual(at(state, 'a')?.status, {
      kind: 'failed',
      reason: 'rejected',
      text: 'This looks like it is not a photo.',
    })
    assert.isFalse(canRetry(state.photos[0]))
    // A refusal that gives no reason is a rejection with no words of the server's.
    const none = run(opened(), chosen('a'), ...toUploading('a'), {
      type: 'completed',
      key: 'a',
      status: 'rejected',
      rejection_reason: '  ',
      now: NOW,
    })
    assert.deepEqual(at(none, 'a')?.status, { kind: 'failed', reason: 'rejected', text: null })
  })

  test('T-UI-078 the check says ready, rejected or deleted, and anything else goes on', ({
    assert,
  }) => {
    const checking = run(opened(), chosen('a'), ...toChecking('a'))
    const answered = (status: 'pending_upload' | 'processing' | 'rejected' | 'deleted') =>
      photosAfter(checking, {
        type: 'polled',
        key: 'a',
        status,
        rejection_reason: status === 'rejected' ? 'Not a photo of clothes.' : null,
      })
    assert.equal(kindOf(answered('pending_upload'), 'a'), 'checking')
    assert.equal(kindOf(answered('processing'), 'a'), 'checking')
    assert.deepEqual(at(answered('rejected'), 'a')?.status, {
      kind: 'failed',
      reason: 'rejected',
      text: 'Not a photo of clothes.',
    })
    // `deleted` is a photo that cannot be sent any more, and it can be uploaded again.
    const deleted = answered('deleted')
    assert.deepEqual(at(deleted, 'a')?.status, {
      kind: 'failed',
      reason: 'unavailable',
      text: null,
    })
    assert.isTrue(canRetry(deleted.photos[0]))
  })

  test('T-UI-078 a rejection with no reason is a rejection with none of the server words, and no Try again', ({
    assert,
  }) => {
    const state = run(opened(), chosen('a'), ...toChecking('a'), {
      type: 'polled',
      key: 'a',
      status: 'rejected',
      rejection_reason: null,
    })
    assert.deepEqual(at(state, 'a')?.status, { kind: 'failed', reason: 'rejected', text: null })
    assert.isFalse(canRetry(state.photos[0]))
  })

  test('T-UI-078 a late answer for a photo that is gone, or is not there yet, changes nothing', ({
    assert,
  }) => {
    const state = run(opened(), chosen('a', 'b'), ...toReady('a'))
    // A photo that was removed.
    const removed = photosAfter(state, { type: 'remove', key: 'b' })
    const late: PhotoEvent[] = [
      { type: 'polled', key: 'b', status: 'ready', rejection_reason: null },
      { type: 'created', key: 'b', photoId: 'server-b' },
      { type: 'put_failed', key: 'b', status: 0 },
      refuse('b', 'get', 'offline'),
    ]
    for (const event of late) assert.deepEqual(photosAfter(removed, event), removed, event.type)
    // A photo that is ready is not undone by a late answer of an earlier call.
    for (const event of [
      { type: 'progress', key: 'a', fraction: 0.5 },
      { type: 'put_failed', key: 'a', status: 500 },
      { type: 'polled', key: 'a', status: 'deleted', rejection_reason: null },
      { type: 'completed', key: 'a', status: 'rejected', rejection_reason: 'no', now: NOW },
      refuse('a', 'get', problem('INTERNAL', 500)),
      refuse('a', 'create', problem('PROVIDER_UNAVAILABLE', 503)),
    ] as PhotoEvent[]) {
      assert.equal(kindOf(photosAfter(state, event), 'a'), 'ready', event.type)
    }
    // A photo that is still being made smaller does not go up.
    assert.equal(kindOf(photosAfter(state, { type: 'started', key: 'b' }), 'b'), 'preparing')
  })

  test('T-UI-078 what a photo holds is its own, and never the address it goes up to', ({
    assert,
  }) => {
    const state = run(opened(), chosen('a'), ...toReady('a'))
    assert.sameMembers(Object.keys(state.photos[0]), [
      'key',
      'status',
      'photoId',
      'blob',
      'width',
      'height',
      'checkingSince',
      'pollErrors',
      'renewals',
      'holdUntil',
    ])
    assert.sameMembers(Object.keys(state), ['conversationId', 'photos', 'roomRefused'])
  })
})

test.group('T-UI-078 one at a time, in the order chosen', () => {
  test('T-UI-078 the next photo goes only when none is uploading, and a photo being checked does not hold it back', ({
    assert,
  }) => {
    let state = run(opened(), chosen('a', 'b', 'c'), ...toWaiting('a'), ...toWaiting('b'))
    // c is still being made smaller.
    assert.equal(nextUp(state, NOW), 'a')
    state = photosAfter(state, { type: 'started', key: 'a' })
    assert.isNull(nextUp(state, NOW), 'a is uploading')
    state = run(
      state,
      { type: 'created', key: 'a', photoId: 'server-a' },
      { type: 'put_done', key: 'a' },
      { type: 'completed', key: 'a', status: 'processing', rejection_reason: null, now: NOW }
    )
    assert.equal(kindOf(state, 'a'), 'checking')
    assert.equal(nextUp(state, NOW), 'b', 'b goes up while a is checked')
    state = run(state, { type: 'started', key: 'b' })
    assert.isNull(nextUp(state, NOW))
  })

  test('T-UI-078 a photo made smaller early does not go before an earlier one that is not ready to', ({
    assert,
  }) => {
    const state = run(opened(), chosen('a', 'b'), ...toWaiting('b'))
    assert.isNull(nextUp(state, NOW), 'a is first and is not made smaller yet')
    assert.equal(nextUp(photosAfter(state, shrunk('a')), NOW), 'a')
    // A photo that failed to open does not hold the others.
    const failed = photosAfter(state, { type: 'refused', key: 'a', reason: 'cannot_open' })
    assert.equal(nextUp(failed, NOW), 'b')
  })

  test('T-UI-078 a photo that failed and is tried again goes in its place, before the later ones', ({
    assert,
  }) => {
    let state = run(
      opened(),
      chosen('a', 'b'),
      ...toUploading('a'),
      { type: 'put_failed', key: 'a', status: 500 },
      ...toWaiting('b')
    )
    assert.equal(kindOf(state, 'a'), 'failed')
    assert.equal(nextUp(state, NOW), 'b')
    state = photosAfter(state, { type: 'retry', key: 'a' })
    assert.equal(nextUp(state, NOW), 'a')
  })

  test('T-UI-078 a photo that is removed while it uploads frees the next one', ({ assert }) => {
    const state = run(opened(), chosen('a', 'b'), ...toUploading('a'), ...toWaiting('b'))
    assert.isNull(nextUp(state, NOW))
    assert.equal(nextUp(photosAfter(state, { type: 'remove', key: 'a' }), NOW), 'b')
  })
})

test.group('T-UI-078 at most 5 photos, and the room line', () => {
  test('T-UI-078 a sixth photo is refused with the room line and the five are added in order', ({
    assert,
  }) => {
    assert.equal(CHAT_PHOTO_LIMITS.perMessage, 5)
    const state = run(opened(), chosen('k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7'))
    assert.deepEqual(keysOf(state), ['k1', 'k2', 'k3', 'k4', 'k5'])
    assert.isTrue(state.roomRefused)
    assert.equal(roomLeft(state), 0)
    // Another choice with no room adds nothing and says so again.
    const again = photosAfter(state, chosen('k8'))
    assert.deepEqual(keysOf(again), ['k1', 'k2', 'k3', 'k4', 'k5'])
    assert.isTrue(again.roomRefused)
  })

  test('T-UI-078 a choice that fits clears the line, and so does making room', ({ assert }) => {
    const full = run(opened(), chosen('k1', 'k2', 'k3', 'k4', 'k5', 'k6'))
    assert.isTrue(full.roomRefused)
    const room = photosAfter(full, { type: 'remove', key: 'k3' })
    assert.isFalse(room.roomRefused)
    assert.equal(roomLeft(room), 1)
    const fits = photosAfter(room, chosen('k9'))
    assert.deepEqual(keysOf(fits), ['k1', 'k2', 'k4', 'k5', 'k9'])
    assert.isFalse(fits.roomRefused)
    // Part of a choice is added when only part fits.
    const part = run(opened(), chosen('a', 'b', 'c', 'd'), chosen('e', 'f', 'g'))
    assert.deepEqual(keysOf(part), ['a', 'b', 'c', 'd', 'e'])
    assert.isTrue(part.roomRefused)
  })

  test('T-UI-078 a photo that was not added still takes its place until it is removed', ({
    assert,
  }) => {
    const state = run(opened(), chosen('a', 'b', 'c', 'd', 'e'), {
      type: 'refused',
      key: 'c',
      reason: 'not_photo',
    })
    assert.equal(roomLeft(state), 0)
    assert.equal(roomLeft(photosAfter(state, { type: 'remove', key: 'c' })), 1)
  })

  test('T-UI-078 an empty choice, and a choice with no conversation, add nothing', ({ assert }) => {
    const state = opened()
    assert.deepEqual(photosAfter(state, chosen()), state)
    assert.deepEqual(photosAfter(NO_PHOTOS, chosen('a')), NO_PHOTOS)
  })
})

test.group('T-UI-078 where "Add photos" shows', () => {
  test('T-UI-078 only while the composer shows and its conversation exists', ({ assert }) => {
    assert.isTrue(canAttach({ conversationId: 'c-1' }))
    assert.isTrue(canAttach({ conversationId: 'c-1', step: 'question', note: false }))
  })

  test('T-UI-078 not on a new chat, after a chat is dropped, in a guest step or under a note', ({
    assert,
  }) => {
    // No conversation: a new chat, whose first message is text only, and a chat that was dropped.
    assert.isFalse(canAttach({ conversationId: null }))
    for (const step of ['details', 'email', 'code'] as const) {
      assert.isFalse(canAttach({ conversationId: 'c-1', step }), step)
    }
    // A note that takes the composer's place: chat paused, a shop that is not taking messages, a
    // signed-out window.
    assert.isFalse(canAttach({ conversationId: 'c-1', note: true }))
  })
})

test.group('T-UI-078 when Send may go, and what it says when it may not', () => {
  const asked = (...events: PhotoEvent[]) => run(opened(), ...events)

  test('T-UI-078 it needs the text or a photo', ({ assert }) => {
    assert.equal(gate(NO_PHOTOS), 'empty')
    assert.equal(gate(NO_PHOTOS, '  \n '), 'empty')
    assert.equal(gate(NO_PHOTOS, 'Is M true to size?'), 'ok')
    // A photo alone is a message, and so is a photo with spaces for text.
    const alone = asked(chosen('a'), ...toReady('a'))
    assert.equal(gate(alone), 'ok')
    assert.equal(gate(alone, '   '), 'ok')
    assert.equal(gate(alone, 'Is M true to size?'), 'ok')
  })

  test('T-UI-078 every photo must be ready: one that is being checked holds Send back', ({
    assert,
  }) => {
    const ready = [...toReady('a')]
    const states: [string, PhotosState][] = [
      ['preparing', asked(chosen('a', 'b'), ...ready)],
      ['waiting', asked(chosen('a', 'b'), ...ready, ...toWaiting('b'))],
      ['uploading', asked(chosen('a', 'b'), ...ready, ...toUploading('b'))],
      ['checking', asked(chosen('a', 'b'), ...ready, ...toChecking('b'))],
    ]
    for (const [label, state] of states) {
      assert.equal(gate(state, 'Is M true to size?'), 'wait_upload', label)
      assert.equal(gate(state), 'wait_upload', label)
    }
    const done = asked(chosen('a', 'b'), ...ready, ...toReady('b'))
    assert.equal(gate(done), 'ok')
  })

  test('T-UI-078 a photo that was not added needs the person, and says so before the wait', ({
    assert,
  }) => {
    const failed = asked(
      chosen('a', 'b'),
      { type: 'refused', key: 'a', reason: 'not_photo' },
      ...toUploading('b')
    )
    assert.equal(gate(failed, 'Hi'), 'fix_failed')
    // It is the same once the others are ready, and after "Try again" it waits instead.
    const ready = asked(chosen('a', 'b'), ...toReady('a'), ...toUploading('b'), {
      type: 'put_failed',
      key: 'b',
      status: 500,
    })
    assert.equal(gate(ready, 'Hi'), 'fix_failed')
    assert.equal(gate(photosAfter(ready, { type: 'retry', key: 'b' }), 'Hi'), 'wait_upload')
  })

  test('T-UI-078 while a send runs nothing else goes, and "Add photos" and every Remove wait too', ({
    assert,
  }) => {
    const ready = asked(chosen('a'), ...toReady('a'))
    assert.equal(gate(ready, 'Hi', true), 'sending')
    assert.equal(gate(NO_PHOTOS, 'Hi', true), 'sending')
    assert.equal(gate(asked(chosen('a')), 'Hi', true), 'sending')
  })

  test('T-UI-078 the photos of a send are those that are ready, in the strip order, none when there are none', ({
    assert,
  }) => {
    const state = asked(chosen('b', 'a'), ...toReady('b'), ...toReady('a'))
    // The strip's order, not the order of the IDs.
    assert.deepEqual(sendPhotoIds(state), ['server-b', 'server-a'])
    assert.deepEqual(sendPhotoIds(NO_PHOTOS), [])
    assert.deepEqual(sendPhotoIds(asked(chosen('a'), ...toChecking('a'))), [])
  })

  test('T-UI-078 the body holds photo_ids in the strip order, and leaves them out when there are none', ({
    assert,
  }) => {
    const state = asked(chosen('b', 'a'), ...toReady('b'), ...toReady('a'))
    assert.deepEqual(sendBody('cm-1', 'Is M true to size?', sendPhotoIds(state)), {
      client_message_id: 'cm-1',
      body: 'Is M true to size?',
      photo_ids: ['server-b', 'server-a'],
    })
    // Photos alone: no body member, not an empty one.
    assert.deepEqual(sendBody('cm-1', '', sendPhotoIds(state)), {
      client_message_id: 'cm-1',
      photo_ids: ['server-b', 'server-a'],
    })
    const text = sendBody('cm-1', 'Hi', sendPhotoIds(NO_PHOTOS))
    assert.notProperty(text, 'photo_ids')
    assert.deepEqual(text, { client_message_id: 'cm-1', body: 'Hi' })
    // A start that reuses the conversation carries the photos too.
    const entry = { entryPoint: 'cart', shopSlug: 'drip', shopName: 'Drip' } as const
    assert.deepEqual(startBody(entry, 'cm-2', '', undefined, sendPhotoIds(state)), {
      shop_slug: 'drip',
      client_message_id: 'cm-2',
      photo_ids: ['server-b', 'server-a'],
      entry_point: 'cart',
      item: null,
    })
  })

  test('T-UI-078 other photos, or the same ones in another order, are another message', ({
    assert,
  }) => {
    let drawn = 0
    const draw = () => `id-${++drawn}`
    const first = attemptFor(null, 'Hi', draw, ['server-a', 'server-b'])
    assert.equal(attemptFor(first, 'Hi', draw, ['server-a', 'server-b']).id, 'id-1')
    assert.equal(attemptFor(first, 'Hi', draw, ['server-b', 'server-a']).id, 'id-2')
    assert.equal(attemptFor(first, 'Hi', draw, ['server-a']).id, 'id-3')
    assert.equal(attemptFor(first, 'Hi', draw).id, 'id-4')
    // A photo tried again goes up as a new photo, so the message is another one.
    const state = run(
      opened(),
      chosen('a'),
      ...toReady('a'),
      { type: 'send_refused', indexes: [0] },
      { type: 'retry', key: 'a' },
      { type: 'started', key: 'a' },
      { type: 'created', key: 'a', photoId: 'server-a-again' },
      { type: 'put_done', key: 'a' },
      { type: 'completed', key: 'a', status: 'processing', rejection_reason: null, now: NOW },
      { type: 'polled', key: 'a', status: 'ready', rejection_reason: null }
    )
    const sent = attemptFor(null, 'Hi', draw, ['server-a'])
    assert.notEqual(attemptFor(sent, 'Hi', draw, sendPhotoIds(state)).id, sent.id)
  })
})

test.group('T-UI-078 what a refusal of a photo call means', () => {
  const CALLS: PhotoCall[] = ['create', 'complete', 'get']

  test('T-UI-078 a 401 signs a signed-in caller out and drops a guest chat, a 404 drops a guest chat only', ({
    assert,
  }) => {
    for (const call of CALLS) {
      const unauthenticated = problem('UNAUTHENTICATED', 401)
      assert.deepEqual(photoRefusal({ call, answer: unauthenticated, guest: false }), {
        kind: 'signed_out',
      })
      assert.deepEqual(photoRefusal({ call, answer: unauthenticated, guest: true }), {
        kind: 'drop_chat',
      })
      const missing = problem('NOT_FOUND', 404)
      assert.deepEqual(photoRefusal({ call, answer: missing, guest: true }), { kind: 'drop_chat' })
      // Elsewhere only that photo is not added.
      assert.deepEqual(photoRefusal({ call, answer: missing, guest: false }), {
        kind: 'failed',
        reason: 'upload_failed',
      })
    }
  })

  test('T-UI-078 a shop that is not active is the note of a send', ({ assert }) => {
    for (const call of CALLS) {
      assert.deepEqual(
        photoRefusal({ call, answer: problem('SHOP_NOT_ACTIVE', 403), guest: false }),
        { kind: 'shop_inactive' }
      )
    }
  })

  test('T-UI-078 a block is the note of a send, with the side that the refusal names', ({
    assert,
  }) => {
    for (const call of CALLS) {
      for (const guest of [false, true]) {
        const blocked = (by?: string) =>
          photoRefusal({
            call,
            answer: problem('CHAT_BLOCKED', 403, { blocked_by: by }),
            guest,
          })
        assert.deepEqual(blocked('customer'), { kind: 'blocked', by: 'customer' })
        assert.deepEqual(blocked('shop'), { kind: 'blocked', by: 'shop' })
        assert.deepEqual(blocked(), { kind: 'blocked', by: 'shop' })
      }
    }
  })

  test('T-UI-078 a 429 waits as long as Retry-After says, and fails nothing', ({ assert }) => {
    for (const call of CALLS) {
      const wait = (extra: Partial<PhotoProblem>) =>
        photoRefusal({ call, answer: problem('RATE_LIMITED', 429, extra), guest: false })
      assert.deepEqual(wait({ retry_after_seconds: 12 }), { kind: 'wait', seconds: 12 })
      assert.deepEqual(wait({ retry_after_seconds: 11.2 }), { kind: 'wait', seconds: 12 })
      assert.deepEqual(wait({}), { kind: 'wait', seconds: FALLBACK_RETRY_SECONDS })
    }
  })

  test('T-UI-078 a 503 fails that photo and never pauses the window', ({ assert }) => {
    const unavailable = problem('PROVIDER_UNAVAILABLE', 503)
    assert.deepEqual(photoRefusal({ call: 'create', answer: unavailable, guest: false }), {
      kind: 'failed',
      reason: 'busy',
    })
    assert.deepEqual(photoRefusal({ call: 'complete', answer: unavailable, guest: true }), {
      kind: 'failed',
      reason: 'busy',
    })
    // The check asks again, and the third failure of its own fails the photo.
    assert.deepEqual(photoRefusal({ call: 'get', answer: unavailable, guest: false }), {
      kind: 'again',
      counted: true,
    })
    // Whatever the call and whoever asks, the meaning is that photo's and no window's.
    for (const call of CALLS) {
      for (const guest of [true, false]) {
        const { kind } = photoRefusal({ call, answer: unavailable, guest })
        assert.include(['failed', 'again'], kind, `${call} ${guest}`)
      }
    }
    // A send of the same 503 does say that chat is paused.
    assert.equal(chatFailure({ code: 'PROVIDER_UNAVAILABLE' }, 'send'), 'paused')
  })

  test('T-UI-078 a 503 on the call for an address fails that photo and no other, and it can be tried again', ({
    assert,
  }) => {
    const before = run(
      opened(),
      chosen('a', 'b', 'c'),
      ...toReady('a'),
      ...toUploading('b'),
      ...toWaiting('c')
    )
    const after = photosAfter(before, refuse('b', 'create', problem('PROVIDER_UNAVAILABLE', 503)))
    assert.deepEqual(at(after, 'b')?.status, { kind: 'failed', reason: 'busy', text: null })
    assert.isTrue(canRetry(after.photos[1]))
    assert.equal(kindOf(after, 'a'), 'ready')
    assert.equal(kindOf(after, 'c'), 'waiting')
    assert.equal(after.conversationId, 'c-1')
    assert.equal(gate(after, 'Hi'), 'fix_failed')
  })

  test('T-UI-078 a 422 on the size or the type, and a 413, are too large, and no retry is offered', ({
    assert,
  }) => {
    const invalid = (field: string) =>
      problem('VALIDATION_FAILED', 422, { errors: [{ field, code: 'max' }] })
    for (const field of ['bytes', 'mime']) {
      assert.deepEqual(photoRefusal({ call: 'create', answer: invalid(field), guest: false }), {
        kind: 'failed',
        reason: 'too_large',
      })
    }
    for (const call of CALLS) {
      assert.deepEqual(
        photoRefusal({ call, answer: problem('PAYLOAD_TOO_LARGE', 413), guest: false }),
        { kind: 'failed', reason: 'too_large' }
      )
    }
    // Another field is the default.
    assert.deepEqual(photoRefusal({ call: 'create', answer: invalid('name'), guest: false }), {
      kind: 'failed',
      reason: 'upload_failed',
    })
    const state = run(
      opened(),
      chosen('a'),
      ...toUploading('a'),
      refuse('a', 'create', invalid('bytes'))
    )
    assert.deepEqual(at(state, 'a')?.status, { kind: 'failed', reason: 'too_large', text: null })
    assert.isFalse(canRetry(state.photos[0]))
  })

  test('T-UI-078 the finish: a 409 that the photo is past its upload goes on checking, one that no file came is not added', ({
    assert,
  }) => {
    const lost = problem('INVALID_STATE_TRANSITION', 409)
    assert.deepEqual(photoRefusal({ call: 'complete', answer: lost, guest: false }), {
      kind: 'keep_checking',
    })
    // Only the finish reads it so; anywhere else it is an upload that failed.
    assert.deepEqual(photoRefusal({ call: 'create', answer: lost, guest: false }), {
      kind: 'failed',
      reason: 'upload_failed',
    })
    // No file came: the line did not carry it, which says "Check your connection".
    const missing = problem('CONFLICT', 409, { errors: [{ field: null, code: 'upload_missing' }] })
    assert.deepEqual(photoRefusal({ call: 'complete', answer: missing, guest: false }), {
      kind: 'failed',
      reason: 'no_connection',
    })
    // Any other 409 is the default.
    assert.deepEqual(
      photoRefusal({ call: 'complete', answer: problem('CONFLICT', 409), guest: false }),
      { kind: 'failed', reason: 'upload_failed' }
    )
    const finishing = run(opened(), chosen('a'), ...toUploading('a'), {
      type: 'put_done',
      key: 'a',
    })
    const kept = photosAfter(finishing, refuse('a', 'complete', lost))
    assert.deepEqual(at(kept, 'a')?.status, { kind: 'checking' })
    assert.equal(at(kept, 'a')?.checkingSince, NOW)
    const gone = photosAfter(finishing, refuse('a', 'complete', missing))
    assert.deepEqual(at(gone, 'a')?.status, { kind: 'failed', reason: 'no_connection', text: null })
    assert.isTrue(canRetry(gone.photos[0]))
  })

  test('T-UI-078 any refusal that no other row names is the default, "It didn\'t upload. Try again.", which can be tried again', ({
    assert,
  }) => {
    const rows: [string, PhotoAnswer][] = [
      ['a 400', problem('INVALID_QUERY_PARAMETER', 400)],
      ['a 403 FORBIDDEN', problem('FORBIDDEN', 403)],
      ['a 403 ACCOUNT_SUSPENDED', problem('ACCOUNT_SUSPENDED', 403)],
      [
        'a 422 on another member than mime or bytes',
        problem('VALIDATION_FAILED', 422, { errors: [{ field: 'name', code: 'unknown_field' }] }),
      ],
      ['a 500', problem('INTERNAL', 500)],
      ['a 502', problem('INTERNAL', 502)],
      ['an unknown code', problem('SOMETHING_NEW', 418)],
    ]
    for (const call of ['create', 'complete'] as const) {
      for (const [label, answer] of rows) {
        assert.deepEqual(
          photoRefusal({ call, answer, guest: false }),
          { kind: 'failed', reason: 'upload_failed' },
          `${call}: ${label}`
        )
      }
    }
    // A 404 to a signed-in caller or the shop is the default too (a guest's is the chat gone).
    for (const call of ['create', 'complete', 'get'] as const) {
      assert.deepEqual(
        photoRefusal({ call, answer: problem('NOT_FOUND', 404), guest: false }),
        { kind: 'failed', reason: 'upload_failed' },
        call
      )
    }
  })

  test('T-UI-078 no network or no answer in time says "Check your connection", for the upload and the finish', ({
    assert,
  }) => {
    for (const call of ['create', 'complete'] as const) {
      assert.deepEqual(photoRefusal({ call, answer: 'offline', guest: false }), {
        kind: 'failed',
        reason: 'no_connection',
      })
      assert.deepEqual(photoRefusal({ call, answer: 'offline', guest: true }), {
        kind: 'failed',
        reason: 'no_connection',
      })
    }
    const state = run(opened(), chosen('a'), ...toWaiting('a'), { type: 'started', key: 'a' })
    const refused = photosAfter(state, refuse('a', 'create', 'offline'))
    assert.deepEqual(at(refused, 'a')?.status, {
      kind: 'failed',
      reason: 'no_connection',
      text: null,
    })
    assert.isTrue(canRetry(refused.photos[0]))
  })

  test('T-UI-078 a check that gets no answer asks again, and a server error is counted', ({
    assert,
  }) => {
    assert.deepEqual(photoRefusal({ call: 'get', answer: 'offline', guest: false }), {
      kind: 'again',
      counted: false,
    })
    for (const status of [500, 502, 503, 504]) {
      assert.deepEqual(
        photoRefusal({ call: 'get', answer: problem('INTERNAL', status), guest: true }),
        { kind: 'again', counted: true },
        String(status)
      )
    }
  })

  test('T-UI-078 the third server error of one photo check fails it, and no answer is never counted', ({
    assert,
  }) => {
    assert.equal(POLL_SERVER_ERRORS, 3)
    const error = refuse('a', 'get', problem('INTERNAL', 500))
    let state = run(opened(), chosen('a'), ...toChecking('a'))
    state = run(state, error)
    assert.equal(at(state, 'a')?.pollErrors, 1)
    // No answer asks again at the next tick and counts nothing; nor does an answer in between reset it.
    state = run(state, refuse('a', 'get', 'offline'), refuse('a', 'get', 'offline'))
    assert.equal(at(state, 'a')?.pollErrors, 1)
    state = run(
      state,
      { type: 'polled', key: 'a', status: 'processing', rejection_reason: null },
      error
    )
    assert.equal(at(state, 'a')?.pollErrors, 2)
    assert.equal(kindOf(state, 'a'), 'checking')
    state = run(state, error)
    assert.deepEqual(at(state, 'a')?.status, {
      kind: 'failed',
      reason: 'upload_failed',
      text: null,
    })
    assert.isTrue(canRetry(state.photos[0]))
  })

  test('T-UI-078 a 403 SHOP_NOT_ACTIVE on the call for an address fails that photo, which can be tried again once the note is over', ({
    assert,
  }) => {
    const state = run(opened(), chosen('a', 'b'), ...toWaiting('a'), ...toReady('b'), {
      type: 'started',
      key: 'a',
    })
    assert.equal(kindOf(state, 'a'), 'uploading')
    const refused = photosAfter(state, refuse('a', 'create', problem('SHOP_NOT_ACTIVE', 403)))
    assert.deepEqual(at(refused, 'a')?.status, {
      kind: 'failed',
      reason: 'upload_failed',
      text: null,
    })
    assert.isTrue(canRetry(refused.photos[0]))
    // Not a photo that Send waits for, and the ready one is not touched.
    assert.equal(gate(refused, 'Hi'), 'fix_failed')
    assert.equal(kindOf(refused, 'b'), 'ready')
    // Once the shop answers again, "Try again" puts it back in the queue.
    const again = photosAfter(refused, { type: 'retry', key: 'a' })
    assert.equal(nextUp(again, NOW), 'a')
    // Removed instead, the others can go.
    assert.equal(gate(photosAfter(refused, { type: 'remove', key: 'a' })), 'ok')
  })

  test('T-UI-078 a 403 SHOP_NOT_ACTIVE on the finish fails that photo, whose upload is lost with the note', ({
    assert,
  }) => {
    const finishing = run(opened(), chosen('a'), ...toUploading('a'), {
      type: 'put_done',
      key: 'a',
    })
    const refused = photosAfter(finishing, refuse('a', 'complete', problem('SHOP_NOT_ACTIVE', 403)))
    assert.deepEqual(at(refused, 'a')?.status, {
      kind: 'failed',
      reason: 'upload_failed',
      text: null,
    })
    assert.isTrue(canRetry(refused.photos[0]))
    assert.equal(gate(refused), 'fix_failed')
    // It goes up again as a new photo.
    const again = photosAfter(refused, { type: 'retry', key: 'a' })
    assert.deepEqual(at(again, 'a')?.status, { kind: 'waiting' })
    assert.isNull(at(again, 'a')?.photoId)
  })

  test('T-UI-078 a 403 CHAT_BLOCKED on the call for an address fails that photo alone, and the ready ones are kept for after the block', ({
    assert,
  }) => {
    const state = run(opened(), chosen('a', 'b'), ...toWaiting('a'), ...toReady('b'), {
      type: 'started',
      key: 'a',
    })
    const answer = problem('CHAT_BLOCKED', 403, { blocked_by: 'shop' })
    const refused = photosAfter(state, refuse('a', 'create', answer))
    assert.deepEqual(at(refused, 'a')?.status, {
      kind: 'failed',
      reason: 'upload_failed',
      text: null,
    })
    assert.isTrue(canRetry(refused.photos[0]))
    assert.equal(kindOf(refused, 'b'), 'ready')
  })

  test('T-UI-078 a 401 fails the photo too, to a signed-in caller, the seller and a guest, on every call', ({
    assert,
  }) => {
    const places: [PhotoCall, PhotoEvent[]][] = [
      ['create', [...toWaiting('a'), { type: 'started', key: 'a' }]],
      ['complete', [...toUploading('a'), { type: 'put_done', key: 'a' }]],
      ['get', toChecking('a')],
    ]
    for (const [call, events] of places) {
      const state = run(opened(), chosen('a'), ...events)
      for (const guest of [false, true]) {
        const refused = photosAfter(
          state,
          refuse('a', call, problem('UNAUTHENTICATED', 401), guest)
        )
        assert.deepEqual(
          at(refused, 'a')?.status,
          { kind: 'failed', reason: 'upload_failed', text: null },
          `${call} ${guest ? 'guest' : 'signed in'}`
        )
      }
    }
    // A guest's 404 drops the chat, and the photo is not left waiting for it either.
    const checking = run(opened(), chosen('a'), ...toChecking('a'))
    const gone = photosAfter(checking, refuse('a', 'get', problem('NOT_FOUND', 404), true))
    assert.equal(kindOf(gone, 'a'), 'failed')
  })

  test('T-UI-078 no refusal leaves a photo where no event can take it out', ({ assert }) => {
    const answers: [string, PhotoAnswer][] = [
      ['offline', 'offline'],
      ['401', problem('UNAUTHENTICATED', 401)],
      ['403 SHOP_NOT_ACTIVE', problem('SHOP_NOT_ACTIVE', 403)],
      ['403 CHAT_BLOCKED', problem('CHAT_BLOCKED', 403, { blocked_by: 'customer' })],
      ['403 FORBIDDEN', problem('FORBIDDEN', 403)],
      ['403 ACCOUNT_SUSPENDED', problem('ACCOUNT_SUSPENDED', 403)],
      ['404', problem('NOT_FOUND', 404)],
      ['409 INVALID_STATE_TRANSITION', problem('INVALID_STATE_TRANSITION', 409)],
      ['409 CONFLICT', problem('CONFLICT', 409)],
      ['413', problem('PAYLOAD_TOO_LARGE', 413)],
      ['422', problem('VALIDATION_FAILED', 422)],
      ['429', problem('RATE_LIMITED', 429, { retry_after_seconds: 45 })],
      ['429 with no wait', problem('RATE_LIMITED', 429)],
      ['500', problem('INTERNAL', 500)],
      ['503', problem('PROVIDER_UNAVAILABLE', 503)],
    ]
    const places: [PhotoCall, PhotoEvent[]][] = [
      ['create', [...toWaiting('a'), { type: 'started', key: 'a' }]],
      ['complete', [...toUploading('a'), { type: 'put_done', key: 'a' }]],
      ['get', toChecking('a')],
    ]
    for (const [call, events] of places) {
      for (const [label, answer] of answers) {
        for (const guest of [false, true]) {
          const state = run(opened(), chosen('a'), ...events)
          // The refusal, then the clock ten minutes on: the longest wait, and the check's 2 minutes, are over.
          const later = run(state, refuse('a', call, answer, guest), {
            type: 'poll_tick',
            now: NOW + 10 * 60_000,
          })
          const photo = at(later, 'a')
          const where = `${call} ${label}${guest ? ' guest' : ''}`
          // Never held, and never checked for ever.
          assert.isNull(photo?.holdUntil, where)
          assert.notEqual(photo?.status.kind, 'checking', where)
          // What is left is failed, or waiting for its turn, or at the finish that goes again: each has a call
          // that leaves it, which has its own timeout, and Remove takes any of them out.
          assert.isTrue(
            ['failed', 'waiting', 'uploading'].includes(photo?.status.kind ?? ''),
            where
          )
          if (call === 'create') assert.notEqual(photo?.status.kind, 'uploading', where)
          if (call === 'get') assert.equal(photo?.status.kind, 'failed', where)
          assert.deepEqual(keysOf(photosAfter(later, { type: 'remove', key: 'a' })), [], where)
        }
      }
    }
  })
})

test.group('T-UI-078 a 429 holds a photo and fails none', () => {
  const limited = (seconds?: number) =>
    problem('RATE_LIMITED', 429, seconds === undefined ? {} : { retry_after_seconds: seconds })

  test('T-UI-078 a 429 on the call for an address sends the photo back to its place, held until Retry-After', ({
    assert,
  }) => {
    const state = run(opened(), chosen('a', 'b'), ...toWaiting('a'), ...toWaiting('b'), {
      type: 'started',
      key: 'a',
    })
    const held = photosAfter(state, refuse('a', 'create', limited(30)))
    assert.deepEqual(at(held, 'a')?.status, { kind: 'waiting' })
    assert.equal(at(held, 'a')?.holdUntil, NOW + 30_000)
    assert.equal(holdLeft(held, NOW), 30)
    assert.equal(holdLeft(held, NOW + 29_001), 1)
    // Nobody starts while it holds, and the person is told by the gate.
    assert.isNull(nextUp(held, NOW + 10_000))
    assert.equal(gate(held, 'Hi'), 'wait_limit')
    // The clock ends the hold, and the photo goes first again, in its place.
    const over = photosAfter(held, { type: 'poll_tick', now: NOW + 30_000 })
    assert.isNull(at(over, 'a')?.holdUntil)
    assert.equal(holdLeft(over, NOW + 30_000), 0)
    assert.equal(nextUp(over, NOW + 30_000), 'a')
    assert.equal(gate(over, 'Hi'), 'wait_upload')
    // Before the tick it is already free for whoever asks at that time.
    assert.equal(nextUp(held, NOW + 30_000), 'a')
  })

  test('T-UI-078 a 429 on the finish, and on the check, hold that photo where it is and do not fail it', ({
    assert,
  }) => {
    const finishing = run(opened(), chosen('a'), ...toUploading('a'), {
      type: 'put_done',
      key: 'a',
    })
    const held = photosAfter(finishing, refuse('a', 'complete', limited(20)))
    assert.deepEqual(at(held, 'a')?.status, { kind: 'uploading', progress: 100 })
    assert.equal(at(held, 'a')?.holdUntil, NOW + 20_000)
    assert.equal(gate(held), 'wait_limit')
    // The finish goes through later, and the hold goes with the answer.
    const done = photosAfter(held, {
      type: 'completed',
      key: 'a',
      status: 'processing',
      rejection_reason: null,
      now: NOW + 21_000,
    })
    assert.deepEqual(at(done, 'a')?.status, { kind: 'checking' })
    assert.isNull(at(done, 'a')?.holdUntil)
    // The check: still checking, held, never failed by a 429, however often it comes.
    let checking = photosAfter(done, refuse('a', 'get', limited(5), false, NOW + 22_000))
    for (let again = 0; again < 5; again += 1) {
      checking = photosAfter(checking, refuse('a', 'get', limited(5), false, NOW + 23_000))
    }
    assert.equal(kindOf(checking, 'a'), 'checking')
    assert.equal(at(checking, 'a')?.pollErrors, 0)
    assert.equal(at(checking, 'a')?.holdUntil, NOW + 28_000)
    const answered = photosAfter(checking, {
      type: 'polled',
      key: 'a',
      status: 'ready',
      rejection_reason: null,
    })
    assert.deepEqual(at(answered, 'a')?.status, { kind: 'ready' })
    assert.isNull(at(answered, 'a')?.holdUntil)
  })

  test('T-UI-078 the wait of a 429 on a check does not count toward its 2 minutes', ({
    assert,
  }) => {
    const state = run(opened(), chosen('a'), ...toChecking('a', NOW))
    // Ten seconds into the check a 429 holds it for 30 seconds.
    const held = photosAfter(state, refuse('a', 'get', limited(30), false, NOW + 10_000))
    assert.equal(at(held, 'a')?.holdUntil, NOW + 40_000)
    assert.equal(at(held, 'a')?.checkingSince, NOW + 30_000)
    // The 2 minutes run out 30 seconds later than they would have: a moment before, still checked.
    const before = photosAfter(held, { type: 'poll_tick', now: NOW + 30_000 + POLL_FOR_MS - 1 })
    assert.equal(kindOf(before, 'a'), 'checking')
    const after = photosAfter(held, { type: 'poll_tick', now: NOW + 30_000 + POLL_FOR_MS })
    assert.deepEqual(at(after, 'a')?.status, { kind: 'failed', reason: 'too_slow', text: null })
    // The same wait asked for again is not counted twice, and a longer one adds only what is longer.
    const again = photosAfter(held, refuse('a', 'get', limited(30), false, NOW + 10_000))
    assert.equal(at(again, 'a')?.checkingSince, NOW + 30_000)
    const longer = photosAfter(held, refuse('a', 'get', limited(35), false, NOW + 10_000))
    assert.equal(at(longer, 'a')?.holdUntil, NOW + 45_000)
    assert.equal(at(longer, 'a')?.checkingSince, NOW + 35_000)
    // A wait that came after the first one is over is a wait of its own.
    const over = photosAfter(held, { type: 'poll_tick', now: NOW + 40_000 })
    assert.isNull(at(over, 'a')?.holdUntil)
    const second = photosAfter(over, refuse('a', 'get', limited(10), false, NOW + 41_000))
    assert.equal(at(second, 'a')?.checkingSince, NOW + 40_000)
    // No photo fails for it, however often it comes, and none of it is counted as a server error.
    let hammered = state
    for (let turn = 0; turn < 10; turn += 1) {
      hammered = photosAfter(hammered, refuse('a', 'get', limited(1), false, NOW + turn * 1000))
    }
    assert.equal(kindOf(hammered, 'a'), 'checking')
    assert.equal(at(hammered, 'a')?.pollErrors, 0)
  })

  test('T-UI-078 without Retry-After a 429 waits the fallback, and ready photos are never sent without the held one', ({
    assert,
  }) => {
    const state = run(opened(), chosen('a', 'b'), ...toReady('a'), ...toChecking('b'))
    const held = photosAfter(state, refuse('b', 'get', limited()))
    assert.equal(at(held, 'b')?.holdUntil, NOW + FALLBACK_RETRY_SECONDS * 1000)
    // A is ready and B is attached and not ready: Send waits, with its own line.
    assert.equal(gate(held, 'Hi'), 'wait_limit')
    assert.equal(gate(held), 'wait_limit')
    assert.deepEqual(sendPhotoIds(photosAfter(held, { type: 'remove', key: 'b' })), ['server-a'])
    // Removing the held photo lets the others go.
    assert.equal(gate(photosAfter(held, { type: 'remove', key: 'b' })), 'ok')
  })

  test('T-UI-078 a photo that failed is no longer held, and a hold is no failure', ({ assert }) => {
    const held = run(
      opened(),
      chosen('a'),
      ...toWaiting('a'),
      { type: 'started', key: 'a' },
      refuse('a', 'create', limited(30))
    )
    assert.equal(gate(held), 'wait_limit')
    const state = photosAfter(
      photosAfter(held, { type: 'started', key: 'a' }),
      refuse('a', 'create', problem('PROVIDER_UNAVAILABLE', 503))
    )
    assert.isNull(at(state, 'a')?.holdUntil)
    assert.equal(gate(state), 'fix_failed')
  })
})

test.group('T-UI-078 the poll, the stall and the new address', () => {
  test('T-UI-078 the checks are every 2 s for at most 2 minutes, and a PUT stops after 60 s without progress', ({
    assert,
  }) => {
    assert.equal(POLL_EVERY_MS, 2000)
    assert.equal(POLL_FOR_MS, 120_000)
    assert.equal(PUT_STALL_MS, 60_000)
    assert.equal(PUT_STALL_MS, PHOTO_UPLOAD.putStallMs)
    // Five photos checked at once, each every 2 s, stay inside 300 calls a minute (docs/06 §9.1).
    const perMinute = (60_000 / POLL_EVERY_MS) * CHAT_PHOTO_LIMITS.perMessage
    assert.isBelow(perMinute, 300)
  })

  test('T-UI-078 a photo is still checked just before 2 minutes and is too slow at them', ({
    assert,
  }) => {
    const state = run(opened(), chosen('a', 'b'), ...toChecking('a', NOW), ...toReady('b'))
    const early = photosAfter(state, { type: 'poll_tick', now: NOW + POLL_FOR_MS - 1 })
    assert.equal(kindOf(early, 'a'), 'checking')
    const late = photosAfter(state, { type: 'poll_tick', now: NOW + POLL_FOR_MS })
    assert.deepEqual(at(late, 'a')?.status, { kind: 'failed', reason: 'too_slow', text: null })
    assert.isTrue(canRetry(late.photos[0]))
    // Only a photo being checked is too slow.
    assert.equal(kindOf(late, 'b'), 'ready')
  })

  test('T-UI-078 a storage 403 starts the photo again with one new address, and a second one fails it', ({
    assert,
  }) => {
    let state = run(opened(), chosen('a', 'b'), ...toUploading('a'), ...toWaiting('b'))
    state = photosAfter(state, { type: 'put_failed', key: 'a', status: 403 })
    assert.deepEqual(at(state, 'a')?.status, { kind: 'waiting' })
    assert.isNull(at(state, 'a')?.photoId)
    assert.equal(at(state, 'a')?.renewals, 1)
    // It goes before b: it is first in the strip, and is a new photo with a new ID.
    assert.equal(nextUp(state, NOW), 'a')
    state = run(
      state,
      { type: 'started', key: 'a' },
      { type: 'created', key: 'a', photoId: 'server-a-2' }
    )
    assert.equal(at(state, 'a')?.photoId, 'server-a-2')
    // A second address that expired is a line too slow to carry the photo.
    state = photosAfter(state, { type: 'put_failed', key: 'a', status: 403 })
    assert.deepEqual(at(state, 'a')?.status, {
      kind: 'failed',
      reason: 'no_connection',
      text: null,
    })
  })

  test('T-UI-078 a PUT with no answer or that stalled says "Check your connection", and any other failure is the default, at once', ({
    assert,
  }) => {
    // 0 is no answer: the network, an abort or a stall.
    const reasons: [number, string][] = [
      [0, 'no_connection'],
      [400, 'upload_failed'],
      [404, 'upload_failed'],
      [413, 'upload_failed'],
      [500, 'upload_failed'],
      [503, 'upload_failed'],
    ]
    for (const [status, reason] of reasons) {
      const state = run(opened(), chosen('a'), ...toUploading('a'), {
        type: 'put_failed',
        key: 'a',
        status,
      })
      assert.deepEqual(
        at(state, 'a')?.status,
        { kind: 'failed', reason, text: null },
        String(status)
      )
      assert.isTrue(canRetry(state.photos[0]))
    }
  })
})

test.group('T-UI-078 "Try again" and Remove', () => {
  const failedWith = (reason: 'not_photo' | 'cannot_open' | 'too_large') =>
    run(opened(), chosen('a'), { type: 'refused', key: 'a', reason })

  test('T-UI-078 a file that is not a photo, cannot be opened or is too large offers no "Try again"', ({
    assert,
  }) => {
    for (const reason of ['not_photo', 'cannot_open', 'too_large'] as const) {
      const state = failedWith(reason)
      assert.deepEqual(at(state, 'a')?.status, { kind: 'failed', reason, text: null }, reason)
      assert.isNull(at(state, 'a')?.blob)
      assert.isFalse(canRetry(state.photos[0]), reason)
      assert.deepEqual(photosAfter(state, { type: 'retry', key: 'a' }), state, reason)
      assert.equal(gate(state, 'Hi'), 'fix_failed')
    }
  })

  test('T-UI-078 a photo that cannot be sent any more keeps its Blob, and tried again it goes up as a new photo', ({
    assert,
  }) => {
    const ready = run(opened(), chosen('a', 'b'), ...toReady('a'), ...toReady('b'))
    const blob = at(ready, 'b')?.blob
    assert.instanceOf(blob, Blob)
    const refused = photosAfter(ready, { type: 'send_refused', indexes: [1] })
    assert.deepEqual(at(refused, 'b')?.status, {
      kind: 'failed',
      reason: 'unavailable',
      text: null,
    })
    assert.strictEqual(at(refused, 'b')?.blob, blob)
    assert.isTrue(canRetry(refused.photos[1]))
    const again = photosAfter(refused, { type: 'retry', key: 'b' })
    assert.deepEqual(at(again, 'b')?.status, { kind: 'waiting' })
    // The same tile, in the same place, with no ID: a new photo is asked for.
    assert.deepEqual(keysOf(again), ['a', 'b'])
    assert.isNull(at(again, 'b')?.photoId)
    assert.strictEqual(at(again, 'b')?.blob, blob)
    assert.equal(nextUp(again, NOW), 'b')
    // The other photo stays ready.
    assert.equal(kindOf(again, 'a'), 'ready')
  })

  test('T-UI-078 "Try again" starts a photo from nothing: no count, no hold, no address of the first try', ({
    assert,
  }) => {
    let state = run(opened(), chosen('a'), ...toUploading('a'), {
      type: 'put_failed',
      key: 'a',
      status: 403,
    })
    state = run(
      state,
      { type: 'started', key: 'a' },
      { type: 'created', key: 'a', photoId: 'server-a-2' },
      { type: 'put_failed', key: 'a', status: 403 }
    )
    assert.equal(at(state, 'a')?.renewals, 1)
    state = photosAfter(state, { type: 'retry', key: 'a' })
    assert.equal(at(state, 'a')?.renewals, 0)
    assert.equal(at(state, 'a')?.pollErrors, 0)
    assert.isNull(at(state, 'a')?.holdUntil)
    assert.isNull(at(state, 'a')?.photoId)
    // So the new address allowance is back too.
    state = run(state, { type: 'started', key: 'a' }, { type: 'put_failed', key: 'a', status: 403 })
    assert.deepEqual(at(state, 'a')?.status, { kind: 'waiting' })
  })

  test('T-UI-078 "Try again" is for a photo that failed and for nothing else', ({ assert }) => {
    for (const events of [
      [] as PhotoEvent[],
      toWaiting('a'),
      toUploading('a'),
      toChecking('a'),
      toReady('a'),
    ]) {
      const state = run(opened(), chosen('a'), ...events)
      assert.deepEqual(photosAfter(state, { type: 'retry', key: 'a' }), state)
      assert.isFalse(canRetry(state.photos[0]))
    }
    // Each reason that allows it does, with the photo made smaller.
    const uploading = run(opened(), chosen('a'), ...toWaiting('a'), { type: 'started', key: 'a' })
    const byReason: Record<string, PhotosState> = {
      upload_failed: photosAfter(uploading, { type: 'put_failed', key: 'a', status: 500 }),
      no_connection: photosAfter(uploading, { type: 'put_failed', key: 'a', status: 0 }),
      busy: photosAfter(uploading, refuse('a', 'create', problem('PROVIDER_UNAVAILABLE', 503))),
      too_slow: run(opened(), chosen('a'), ...toChecking('a'), {
        type: 'poll_tick',
        now: NOW + POLL_FOR_MS,
      }),
      unavailable: run(opened(), chosen('a'), ...toReady('a'), {
        type: 'send_refused',
        indexes: [0],
      }),
    }
    for (const [reason, failed] of Object.entries(byReason)) {
      const status = at(failed, 'a')?.status
      assert.equal(status?.kind === 'failed' ? status.reason : null, reason)
      assert.isTrue(canRetry(failed.photos[0]), reason)
      assert.equal(kindOf(photosAfter(failed, { type: 'retry', key: 'a' }), 'a'), 'waiting', reason)
    }
  })

  test('T-UI-078 Remove drops a photo in any state, and only that one', ({ assert }) => {
    const places: [string, PhotoEvent[]][] = [
      ['preparing', []],
      ['waiting', toWaiting('a')],
      ['uploading', toUploading('a')],
      ['checking', toChecking('a')],
      ['ready', toReady('a')],
      ['failed', [{ type: 'refused', key: 'a', reason: 'not_photo' }]],
    ]
    for (const [label, events] of places) {
      const state = run(opened(), chosen('a', 'b'), ...events)
      const removed = photosAfter(state, { type: 'remove', key: 'a' })
      assert.deepEqual(keysOf(removed), ['b'], label)
      assert.equal(kindOf(removed, 'b'), 'preparing', label)
    }
    // Remove of a photo that is not there is nothing.
    const state = opened()
    assert.deepEqual(photosAfter(state, { type: 'remove', key: 'zz' }), state)
  })
})

test.group('T-UI-078 what a refused send does to the photos', () => {
  const problemOf = (items: { field: string | null; code: string }[]) =>
    problem('VALIDATION_FAILED', 422, { errors: items })

  test('T-UI-078 the photos a 422 names are the places of photo_unavailable, in the order of the answer', ({
    assert,
  }) => {
    const found = unavailableIndexes(
      problemOf([
        { field: 'photo_ids.2', code: 'photo_unavailable' },
        { field: 'photo_ids.0', code: 'photo_unavailable' },
      ])
    )
    assert.deepEqual(found, [2, 0])
    // A start that would make a chat names every index.
    assert.deepEqual(
      unavailableIndexes(
        problemOf(
          [0, 1, 2].map((index) => ({ field: `photo_ids.${index}`, code: 'photo_unavailable' }))
        )
      ),
      [0, 1, 2]
    )
    // Twice is once.
    assert.deepEqual(
      unavailableIndexes(
        problemOf([
          { field: 'photo_ids.1', code: 'photo_unavailable' },
          { field: 'photo_ids.1', code: 'photo_unavailable' },
        ])
      ),
      [1]
    )
  })

  test('T-UI-078 any other refusal names no photo, and says "Not sent. Try again"', ({
    assert,
  }) => {
    assert.deepEqual(unavailableIndexes(problemOf([{ field: 'photo_ids', code: 'invalid' }])), [])
    assert.deepEqual(unavailableIndexes(problemOf([{ field: 'photo_ids', code: 'distinct' }])), [])
    assert.deepEqual(unavailableIndexes(problemOf([{ field: 'photo_ids.1', code: 'uuid' }])), [])
    assert.deepEqual(unavailableIndexes(problemOf([{ field: 'body', code: 'required' }])), [])
    assert.deepEqual(unavailableIndexes(problemOf([])), [])
    assert.deepEqual(unavailableIndexes({ code: 'VALIDATION_FAILED' }), [])
    // The code of the item, on a field that is not a photo's place.
    assert.deepEqual(
      unavailableIndexes(problemOf([{ field: 'item', code: 'photo_unavailable' }])),
      []
    )
    assert.deepEqual(
      unavailableIndexes({
        code: 'NOT_FOUND',
        errors: [{ field: 'photo_ids.0', code: 'photo_unavailable' }],
      }),
      []
    )
    assert.equal(chatFailure({ code: 'VALIDATION_FAILED' }, 'send'), 'retry')
  })

  test('T-UI-078 the photos a 422 names cannot be sent any more, the others stay ready, and the text is no photo business', ({
    assert,
  }) => {
    const state = run(
      opened(),
      chosen('a', 'b', 'c'),
      ...toReady('a'),
      ...toReady('b'),
      ...toReady('c')
    )
    const refused = photosAfter(state, { type: 'send_refused', indexes: [0, 2] })
    assert.deepEqual(
      refused.photos.map((photo) => photo.status.kind),
      ['failed', 'ready', 'failed']
    )
    assert.equal(
      refused.photos.every(
        (photo) => photo.status.kind !== 'failed' || photo.status.reason === 'unavailable'
      ),
      true
    )
    assert.equal(gate(refused, 'Hi'), 'fix_failed')
    // A start that would make a chat marks every photo.
    const all = photosAfter(state, { type: 'send_refused', indexes: [0, 1, 2] })
    assert.deepEqual(
      all.photos.map((photo) => photo.status.kind),
      ['failed', 'failed', 'failed']
    )
    // An index that is not a photo of the message is nothing.
    assert.deepEqual(photosAfter(state, { type: 'send_refused', indexes: [7] }), state)
    // The index counts the photos a send names, which are the ready ones in the strip's order.
    assert.deepEqual(sendPhotoIds(refused), ['server-b'])
  })

  test('T-UI-078 a send that worked clears the photos it took, and leaves the others', ({
    assert,
  }) => {
    const state = run(opened(), chosen('a', 'b', 'c'), ...toReady('a'), ...toReady('b'))
    const sent = photosAfter(state, { type: 'sent', photoIds: ['server-a', 'server-b'] })
    assert.deepEqual(keysOf(sent), ['c'])
    assert.equal(sent.conversationId, 'c-1')
    assert.isFalse(sent.roomRefused)
    assert.deepEqual(photosAfter(state, { type: 'sent', photoIds: [] }), state)
  })
})

test.group('T-UI-078 the photos of a conversation', () => {
  const held = (conversationId: string, photoId: string): HeldPhoto => ({
    conversationId,
    photoId,
    blob: jpeg(),
    width: 1200,
    height: 900,
  })

  test('T-UI-078 photos of another conversation are dropped, and so are photos of none', ({
    assert,
  }) => {
    const state = run(opened('c-1'), chosen('a', 'b', 'c', 'd', 'e', 'f'), ...toReady('a'))
    assert.isTrue(state.roomRefused)
    const other = photosAfter(state, { type: 'conversation_changed', conversationId: 'c-2' })
    assert.deepEqual(other, { conversationId: 'c-2', photos: [], roomRefused: false })
    const none = photosAfter(state, { type: 'conversation_changed', conversationId: null })
    assert.deepEqual(none, { conversationId: null, photos: [], roomRefused: false })
    // The same conversation again is nothing.
    assert.strictEqual(
      photosAfter(state, { type: 'conversation_changed', conversationId: 'c-1' }),
      state
    )
  })

  test('T-UI-078 a window that opens the same conversation shows the photos that were ready, and none of another', ({
    assert,
  }) => {
    const photos = [held('c-1', 'p1'), held('c-2', 'p9'), held('c-1', 'p2')]
    const back = photosAfter(NO_PHOTOS, {
      type: 'conversation_changed',
      conversationId: 'c-1',
      held: photos,
    })
    assert.equal(back.conversationId, 'c-1')
    assert.deepEqual(keysOf(back), ['p1', 'p2'])
    assert.deepEqual(
      back.photos.map((photo) => photo.status),
      [{ kind: 'ready' }, { kind: 'ready' }]
    )
    assert.deepEqual(sendPhotoIds(back), ['p1', 'p2'])
    assert.equal(gate(back), 'ok')
    // A window that opens another conversation, or none, drops them.
    for (const conversationId of ['c-3', null]) {
      const dropped = photosAfter(NO_PHOTOS, {
        type: 'conversation_changed',
        conversationId,
        held: photos,
      })
      assert.deepEqual(dropped.photos, [])
    }
    // No more than a message holds.
    const many = Array.from({ length: 7 }, (_, index) => held('c-1', `p${index}`))
    const capped = photosAfter(NO_PHOTOS, {
      type: 'conversation_changed',
      conversationId: 'c-1',
      held: many,
    })
    assert.equal(capped.photos.length, CHAT_PHOTO_LIMITS.perMessage)
  })

  test('T-UI-078 only the photos that are ready go to the launcher, with their conversation', ({
    assert,
  }) => {
    const state = run(
      opened('c-1'),
      chosen('a', 'b', 'c', 'd', 'e'),
      ...toReady('a'),
      ...toUploading('b'),
      ...toChecking('c'),
      { type: 'refused', key: 'd', reason: 'not_photo' },
      ...toReady('e')
    )
    const kept = readyForHold(state)
    assert.deepEqual(
      kept.map((photo) => [photo.conversationId, photo.photoId]),
      [
        ['c-1', 'server-a'],
        ['c-1', 'server-e'],
      ]
    )
    assert.instanceOf(kept[0].blob, Blob)
    assert.deepEqual([kept[0].width, kept[0].height], [1200, 900])
    assert.deepEqual(readyForHold(NO_PHOTOS), [])
    // What the launcher kept comes back as the same photos, and goes up no more.
    const back = photosAfter(NO_PHOTOS, {
      type: 'conversation_changed',
      conversationId: 'c-1',
      held: kept,
    })
    assert.deepEqual(sendPhotoIds(back), ['server-a', 'server-e'])
  })

  test('T-UI-078 a photo that came back and is refused by a send can be tried again', ({
    assert,
  }) => {
    const back = photosAfter(NO_PHOTOS, {
      type: 'conversation_changed',
      conversationId: 'c-1',
      held: [held('c-1', 'p1')],
    })
    const refused = photosAfter(back, { type: 'send_refused', indexes: [0] })
    assert.isTrue(canRetry(refused.photos[0]))
    assert.equal(nextUp(photosAfter(refused, { type: 'retry', key: 'p1' }), NOW), 'p1')
  })
})

test.group('T-UI-078 "Photos ready to send." is said once', () => {
  const before = (...events: PhotoEvent[]) => run(opened(), ...events)

  test('T-UI-078 it is said when the last photo on its way becomes ready, and not before', ({
    assert,
  }) => {
    const uploading = before(chosen('a'), ...toChecking('a'))
    const ready = photosAfter(uploading, {
      type: 'polled',
      key: 'a',
      status: 'ready',
      rejection_reason: null,
    })
    assert.isTrue(allReadyNow(uploading, ready))
    // Two photos: the first becoming ready says nothing, the second says it.
    const two = before(chosen('a', 'b'), ...toChecking('a'), ...toChecking('b'))
    const first = photosAfter(two, {
      type: 'polled',
      key: 'a',
      status: 'ready',
      rejection_reason: null,
    })
    assert.isFalse(allReadyNow(two, first))
    const second = photosAfter(first, {
      type: 'polled',
      key: 'b',
      status: 'ready',
      rejection_reason: null,
    })
    assert.isTrue(allReadyNow(first, second))
  })

  test('T-UI-078 a state that did not change, a photo removed, a failure and a photo that came back say nothing', ({
    assert,
  }) => {
    const ready = before(chosen('a'), ...toReady('a'))
    assert.isFalse(allReadyNow(ready, ready))
    assert.isFalse(allReadyNow(NO_PHOTOS, ready))
    // The photo on its way is removed, and the ones that are ready are all that is left.
    const mixed = before(chosen('a', 'b'), ...toReady('a'), ...toChecking('b'))
    assert.isFalse(allReadyNow(mixed, photosAfter(mixed, { type: 'remove', key: 'b' })))
    // One was not added: the others being ready is not the strip being ready.
    const beside = before(chosen('a', 'b'), ...toReady('a'), ...toChecking('b'))
    const failed = photosAfter(beside, {
      type: 'polled',
      key: 'b',
      status: 'rejected',
      rejection_reason: 'No.',
    })
    assert.isFalse(allReadyNow(beside, failed))
    // Photos that the launcher held are ready from the start.
    const held: HeldPhoto = {
      conversationId: 'c-1',
      photoId: 'p1',
      blob: jpeg(),
      width: 1,
      height: 1,
    }
    const back = photosAfter(NO_PHOTOS, {
      type: 'conversation_changed',
      conversationId: 'c-1',
      held: [held],
    })
    assert.isFalse(allReadyNow(NO_PHOTOS, back))
    // A photo that is chosen, and a photo that is tried again, are on their way again.
    const retried = photosAfter(photosAfter(ready, { type: 'send_refused', indexes: [0] }), {
      type: 'retry',
      key: 'a',
    })
    const again = run(
      retried,
      { type: 'started', key: 'a' },
      { type: 'created', key: 'a', photoId: 'server-a-2' },
      { type: 'put_done', key: 'a' },
      { type: 'completed', key: 'a', status: 'processing', rejection_reason: null, now: NOW }
    )
    const done = photosAfter(again, {
      type: 'polled',
      key: 'a',
      status: 'ready',
      rejection_reason: null,
    })
    assert.isTrue(allReadyNow(again, done))
  })
})

const withoutComments = (source: string) =>
  source.replaceAll(/(?<=^|[\s{(])\/\*[\s\S]*?\*\//gm, '').replaceAll(/^\s*\/\/.*$/gm, '')

test.group('T-UI-078 what is put is only what the photo was made smaller as', () => {
  test('T-UI-078 only shrinkPhoto makes a ShrunkBlob, so no chosen file is ever the body of a PUT', ({
    assert,
  }) => {
    const root = process.cwd()
    const made = join('inertia', 'lib', 'shrink_photo.ts')
    const offenders: string[] = []
    for (const folder of ['inertia', 'shared']) {
      for (const entry of readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })) {
        if (!/\.tsx?$/.test(entry) || join(folder, entry) === made) continue
        const source = withoutComments(readFileSync(join(root, folder, entry), 'utf8'))
        if (/\bas\s+ShrunkBlob\b|<\s*ShrunkBlob\s*>/.test(source))
          offenders.push(join(folder, entry))
      }
    }
    assert.deepEqual(offenders, [])
    const shrink = withoutComments(readFileSync(join(root, made), 'utf8'))
    assert.equal(shrink.split('as ShrunkBlob').length - 1, 1)
  })

  test("T-UI-078 the controls of the photos are 44 px with at least 36 px visible, and the 60 s stall is A-76's", ({
    assert,
  }) => {
    assert.isAtLeast(CHAT_PHOTO_LAYOUT.removeVisiblePx, 36)
    assert.isAtLeast(CHAT_PHOTO_LAYOUT.removeTargetPx, 44)
    assert.isAtLeast(CHAT_PHOTO_LAYOUT.viewerStepTargetPx, 44)
    assert.isAtLeast(CHAT_PHOTO_LAYOUT.removeTargetPx, CHAT_PHOTO_LAYOUT.removeVisiblePx)
    assert.equal(CHAT_PHOTO_LAYOUT.stripTilePx, 64)
    assert.equal(PHOTO_UPLOAD.putStallMs, 60_000)
  })
})

test.group('T-UI-078 the rules read no page, no clock and no storage', () => {
  test('T-UI-078 the state machine takes its times and answers as arguments, and holds no address', ({
    assert,
  }) => {
    const source = withoutComments(
      readFileSync(join(process.cwd(), 'shared', 'ui', 'chat_photos.ts'), 'utf8')
    )
    for (const word of [
      'upload_url',
      'Date.now',
      'new Date',
      'setTimeout',
      'setInterval',
      'fetch(',
      'window',
      'document',
      'localStorage',
      'sessionStorage',
      'indexedDB',
      'console.',
    ]) {
      assert.notInclude(source, word)
    }
  })
})
