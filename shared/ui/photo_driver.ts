import {
  NO_PHOTOS,
  POLL_EVERY_MS,
  PUT_STALL_MS,
  allReadyNow,
  holdLeft,
  nextUp,
  photoRefusal,
  photosAfter,
  readyForHold,
  type PhotoAnswer,
  type PhotoCall,
  type PhotoEvent,
  type PhotoMeaning,
  type PhotosState,
  type PhotoStatusName,
} from './chat_photos.js'
import type { BlockedBy } from './chat_block.js'
import type { HeldPhoto } from './guest_chat.js'
import { SHRINK_TYPE, type ShrinkFailure, type ShrunkBlob } from './photo_shrink.js'

/*
 * What drives a message's photos (docs/08 §3.1 "Photos in chat"; docs/09 §13.12 rules 13 and 15;
 * chat part C5; T-UI-078): the steps of each photo in time, which the state machine of
 * `chat_photos.ts` only names. `useChatPhotos` (`inertia/hooks/use_chat_photos.ts`) binds it to React;
 * this module reads no page, no network and no clock of its own: the browser's parts (the shrink,
 * the calls, the PUT, the clock, the sleep, the object URLs and the announcements) come in as
 * arguments, so its unit tests run it with fakes and need no browser.
 *
 * - Each chosen file is made smaller, one at a time in the order chosen; the file goes to `shrink`
 *   and nowhere else, and a shrink that throws is a photo that cannot be opened. Then each photo goes
 *   up, one at a time in that order (`nextUp`): the call for its address, the PUT of the photo made
 *   smaller (the blob of the state, never a file) and the finish. A PUT without progress for
 *   `PUT_STALL_MS` is stopped, and a PUT that throws did not go up.
 * - A photo being checked is asked about every `POLL_EVERY_MS` while the next one goes up; an answer
 *   about an earlier upload of a photo that was tried again since says nothing of the new one.
 * - A 429 to any call holds the whole queue until its `Retry-After`, since the limit is the caller's:
 *   no upload starts while any photo is held (`nextUp`), and the refused photo's own next step waits
 *   too, an upload back in its place, a finish or a check asked again after the wait. Nothing fails
 *   for it, and the other photos' checks go on, each with a hold of its own.
 * - `tick` is the clock the binder calls while `ticking`: it ends the holds that have passed, fails a
 *   check that took 2 minutes, and starts what may start. The clock of the photos does not count
 *   the time that the page slept (`clock`): a phone's tab that was away for minutes fails no check
 *   and no upload on its return before an answer that is already waiting can come.
 * - A refusal that the window or the page takes over (signed out, a shop that is not active, a side
 *   that has blocked the chat, a chat that left the browser) goes to its handler with the conversation its call was for, and stops the
 *   queue: no further photo is sent to the same refusal until the person tries one again, removes
 *   one or chooses more. The photo itself fails (`photosAfter`), and the others wait.
 * - Remove aborts that photo's PUT and checks; the next photo starts once the aborted step is over.
 *   Another conversation, and `stop`, abort every call, PUT and check, and a late answer to an
 *   aborted call changes nothing.
 * - Each photo made smaller has one object URL, made when it is added and dropped once, when it
 *   leaves (removed, sent, another conversation) or at `stop`.
 * - The photos that the launcher held are offered once, to the first conversation the driver learns,
 *   and let go of then; until it learns one, they are what the launcher keeps (`toHold`).
 */

// ---- the calls and the browser's parts --------------------------------------------------------

// The body of `createChatPhoto` and `createShopChatPhoto`: the photo made smaller, a JPEG of its size.
export type UploadBody = { mime: typeof SHRINK_TYPE; bytes: number }

export function uploadBody(blob: ShrunkBlob): UploadBody {
  return { mime: SHRINK_TYPE, bytes: blob.size }
}

// What an upload answers: the photo's ID, and the address and headers of its one PUT.
export type PhotoUpload = { photoId: string; putUrl: string; headers: Record<string, string> }

// What a finish and a check answer.
export type PhotoState = { status: PhotoStatusName; rejection_reason: string | null }

export type PhotoResult<T> = { ok: true; data: T } | { ok: false; answer: PhotoAnswer }

// The three calls of one side for one conversation (`customerPhotoCalls`, `shopPhotoCalls`).
export type PhotoCalls = {
  // A guest's calls: a 401 and a 404 then drop the chat (`photoRefusal`).
  guest: boolean
  create: (body: UploadBody, signal: AbortSignal) => Promise<PhotoResult<PhotoUpload>>
  complete: (photoId: string, signal: AbortSignal) => Promise<PhotoResult<PhotoState>>
  get: (photoId: string, signal: AbortSignal) => Promise<PhotoResult<PhotoState>>
}

// The PUT to storage: the status, or 0 when nothing came back (`putPhoto`). Each report of progress
// is a fraction, or NaN when the browser cannot say how far; both count against a stall.
export type PutPhoto = (
  url: string,
  headers: Readonly<Record<string, string>>,
  blob: ShrunkBlob,
  onProgress: (fraction: number) => void,
  signal: AbortSignal
) => Promise<number>

export type ShrinkOutcome =
  | { ok: true; blob: ShrunkBlob; width: number; height: number }
  | { ok: false; reason: ShrinkFailure }

// What is announced, politely: the binder picks the words.
export type PhotoSay = { kind: 'all_ready' } | { kind: 'removed' } | { kind: 'ready'; n: number }

export type PhotoDriverIo<F> = {
  shrink: (file: F) => Promise<ShrinkOutcome>
  put: PutPhoto
  now: () => number
  // Resolves after `ms`, or at once when `signal` is aborted.
  sleep: (ms: number, signal: AbortSignal) => Promise<void>
  newKey: () => string
  makeUrl: (blob: ShrunkBlob) => string
  dropUrl: (url: string) => void
  say: (words: PhotoSay) => void
}

// What the window or the page gives the driver, again at each render.
export type PhotoHandlers = {
  calls: (conversationId: string) => PhotoCalls
  // Each with the conversation that the refused call was for, which may be gone by now.
  onSignedOut: (conversationId: string) => void
  onShopInactive: (conversationId: string) => void
  onBlocked: (conversationId: string, by: BlockedBy) => void
  onLost: (conversationId: string) => void
}

export type PhotoSnapshot = {
  photos: PhotosState
  // The object URL of each photo made smaller, by its key.
  previews: ReadonlyMap<string, string>
  // Whether the conversation is known: until then `toHold` is what the launcher held.
  known: boolean
  // What the launcher keeps if the window closes now: the ready photos, data only.
  toHold: readonly HeldPhoto[]
  // The seconds a 429 still holds the photos' calls.
  retryIn: number
  // How many choices were refused for room, so that a second one is said again.
  roomTurn: number
  // Whether the clock is needed: a photo on its way, held, or waiting for a queue that runs.
  ticking: boolean
}

export type PhotoDriver<F> = {
  subscribe: (listener: () => void) => () => void
  snapshot: () => PhotoSnapshot
  bind: (handlers: PhotoHandlers) => void
  start: () => void
  stop: () => void
  setConversation: (conversationId: string | null) => void
  choose: (files: readonly F[]) => void
  remove: (key: string) => void
  retry: (key: string) => void
  markUnavailable: (indexes: readonly number[]) => void
  sent: (photoIds: readonly string[]) => void
  tick: () => void
}

// How often a PUT is looked at for a stall; the stall itself is `PUT_STALL_MS` (A-76).
export const STALL_CHECK_MS = 5000

// How long the clock may go unlooked at before the page is taken to have slept (a locked screen,
// another app): more than three intervals of a check, while a tick comes every second.
export const ASLEEP_AFTER_MS = 3 * POLL_EVERY_MS

// ---- helpers ----------------------------------------------------------------------------------

// Whether a change left every photo as it was: a tick that ended nothing draws nothing again.
function sameState(a: PhotosState, b: PhotosState): boolean {
  return (
    a === b ||
    (a.conversationId === b.conversationId &&
      a.roomRefused === b.roomRefused &&
      a.photos.length === b.photos.length &&
      a.photos.every((photo, index) => photo === b.photos[index]))
  )
}

// The window or the page takes these over, and the same call would be refused again.
const stopsCalls = (meaning: PhotoMeaning) =>
  meaning.kind === 'signed_out' ||
  meaning.kind === 'shop_inactive' ||
  meaning.kind === 'blocked' ||
  meaning.kind === 'drop_chat'

const NO_HANDLERS: PhotoHandlers = {
  calls: () => {
    throw new Error('photo calls are not bound')
  },
  onSignedOut: () => {},
  onShopInactive: () => {},
  onBlocked: () => {},
  onLost: () => {},
}

// ---- the driver -------------------------------------------------------------------------------

export function createPhotoDriver<F>(
  io: PhotoDriverIo<F>,
  held: readonly HeldPhoto[] = []
): PhotoDriver<F> {
  let handlers = NO_HANDLERS
  let bound = false
  let alive = false
  let photos: PhotosState = NO_PHOTOS
  let previews: ReadonlyMap<string, string> = new Map()
  let known = false
  let heldNow = held
  let roomTurn = 0
  // A refusal that the window or the page took over stopped the queue until the person acts.
  let halted = false
  let shrinking = false
  let uploading: { key: string; controller: AbortController } | null = null
  const checks = new Map<string, AbortController>()
  const files = new Map<string, F>()
  // The photos tried again whose outcome is still to be announced.
  const retried = new Set<string>()
  const listeners = new Set<() => void>()
  // The time the page slept, which no photo's clock counts, and when the clock was last looked at.
  let asleep = 0
  let looked = io.now()

  /*
   * The clock of the photos: `io.now()` less the time the page slept. A phone's tab that was away
   * for minutes wakes with every timer overdue, so the plain clock would fail a photo being checked
   * (2 minutes) or stop a PUT (60 seconds without progress) before an answer can arrive. Whoever looks
   * at the clock (a tick, the PUT's watch, a call) sees how long it was since the last look; more
   * than `ASLEEP_AFTER_MS` is sleep, taken off for good. Every time that the state holds
   * (`checkingSince`, `holdUntil`) and every time it is compared with is of this clock.
   */
  function clock(): number {
    const now = io.now()
    if (now - looked > ASLEEP_AFTER_MS) asleep += now - looked
    looked = now
    return now - asleep
  }

  const photoOf = (key: string) => photos.photos.find((photo) => photo.key === key)

  const isTicking = () =>
    photos.photos.some((photo) => {
      const { kind } = photo.status
      return (
        photo.holdUntil !== null ||
        kind === 'preparing' ||
        kind === 'uploading' ||
        kind === 'checking' ||
        (kind === 'waiting' && !halted)
      )
    })

  const view = (): PhotoSnapshot => ({
    photos,
    previews,
    known,
    toHold: known ? readyForHold(photos) : heldNow,
    retryIn: holdLeft(photos, clock()),
    roomTurn,
    ticking: isTicking(),
  })

  let current = view()

  // A new snapshot when anything it shows changed, and the listeners told.
  function publish() {
    const next = view()
    const same =
      next.photos === current.photos &&
      next.previews === current.previews &&
      next.known === current.known &&
      (next.known || next.toHold === current.toHold) &&
      next.retryIn === current.retryIn &&
      next.roomTurn === current.roomTurn &&
      next.ticking === current.ticking
    if (same) return
    current = next
    for (const listener of listeners) listener()
  }

  // The object URLs follow the photos: a photo made smaller gets one, and one that left loses its own.
  function previewsFor(after: PhotosState): ReadonlyMap<string, string> {
    const keys = new Set(after.photos.map((photo) => photo.key))
    const next = new Map<string, string>()
    for (const [key, url] of previews) {
      if (keys.has(key)) next.set(key, url)
      else io.dropUrl(url)
    }
    for (const photo of after.photos) {
      if (photo.blob !== null && !next.has(photo.key)) next.set(photo.key, io.makeUrl(photo.blob))
    }
    return next
  }

  function announceAfter(before: PhotosState, after: PhotosState) {
    const allReady = allReadyNow(before, after)
    if (allReady) io.say({ kind: 'all_ready' })
    for (const key of [...retried]) {
      const index = after.photos.findIndex((photo) => photo.key === key)
      const kind = index === -1 ? null : after.photos[index].status.kind
      if (kind === null || kind === 'failed') {
        // Gone, or its line says why, `role="alert"`.
        retried.delete(key)
      } else if (kind === 'ready') {
        retried.delete(key)
        if (!allReady) io.say({ kind: 'ready', n: index + 1 })
      }
    }
  }

  function apply(event: PhotoEvent) {
    if (!alive) return
    const before = photos
    const after = photosAfter(before, event)
    if (!sameState(before, after)) {
      photos = after
      previews = previewsFor(after)
      announceAfter(before, after)
    }
    publish()
  }

  function abortAll() {
    uploading?.controller.abort()
    uploading = null
    for (const controller of checks.values()) controller.abort()
    checks.clear()
    files.clear()
    retried.clear()
  }

  // A refusal of a photo's call: the photo's part goes to the machine, the window's to its handler.
  function refuse(
    key: string,
    call: PhotoCall,
    answer: PhotoAnswer,
    calls: PhotoCalls,
    conversationId: string
  ): PhotoMeaning {
    const meaning = photoRefusal({ call, answer, guest: calls.guest })
    if (stopsCalls(meaning)) halted = true
    apply({ type: 'refused_call', key, call, answer, guest: calls.guest, now: clock() })
    if (meaning.kind === 'signed_out') handlers.onSignedOut(conversationId)
    else if (meaning.kind === 'shop_inactive') handlers.onShopInactive(conversationId)
    else if (meaning.kind === 'blocked') handlers.onBlocked(conversationId, meaning.by)
    else if (meaning.kind === 'drop_chat') handlers.onLost(conversationId)
    return meaning
  }

  // Until a 429 no longer holds this photo's next call.
  async function untilFree(key: string, signal: AbortSignal) {
    for (;;) {
      const until = photoOf(key)?.holdUntil ?? null
      const left = until === null ? 0 : until - clock()
      if (left <= 0 || signal.aborted) return
      await io.sleep(left, signal)
    }
  }

  function progress(key: string, fraction: number) {
    const status = photoOf(key)?.status
    // Whole percent only: a PUT reports far more often than the bar can show.
    if (status?.kind === 'uploading' && Math.round(fraction * 100) === status.progress) return
    apply({ type: 'progress', key, fraction })
  }

  // The PUT, stopped when it makes no progress for `PUT_STALL_MS`; 0 when nothing came back.
  async function putWatched(
    key: string,
    target: PhotoUpload,
    blob: ShrunkBlob,
    signal: AbortSignal
  ): Promise<number> {
    const stop = new AbortController()
    const quit = () => stop.abort()
    signal.addEventListener('abort', quit, { once: true })
    let last = clock()
    let over = false
    const watch = async () => {
      while (!over && !stop.signal.aborted) {
        await io.sleep(STALL_CHECK_MS, stop.signal)
        if (!over && clock() - last >= PUT_STALL_MS) stop.abort()
      }
    }
    void watch()
    try {
      return await io.put(
        target.putUrl,
        target.headers,
        blob,
        (fraction) => {
          last = clock()
          if (Number.isFinite(fraction)) progress(key, fraction)
        },
        stop.signal
      )
    } catch {
      // An address or a header that the browser refused: nothing went up.
      return 0
    } finally {
      over = true
      signal.removeEventListener('abort', quit)
      // Ends the watch's sleep; the PUT is over by now.
      stop.abort()
    }
  }

  // One photo's turn: its address, its PUT and its finish.
  async function upload(
    key: string,
    calls: PhotoCalls,
    conversationId: string,
    signal: AbortSignal
  ) {
    apply({ type: 'started', key })
    const photo = photoOf(key)
    if (photo?.status.kind !== 'uploading' || photo.blob === null || signal.aborted) return
    // The photo made smaller, from the state: the only body a PUT ever sends.
    const blob = photo.blob
    try {
      const created = await calls.create(uploadBody(blob), signal)
      if (signal.aborted) return
      if (!created.ok) {
        refuse(key, 'create', created.answer, calls, conversationId)
        return
      }
      const { photoId } = created.data
      apply({ type: 'created', key, photoId })
      const status = await putWatched(key, created.data, blob, signal)
      if (signal.aborted) return
      if (status < 200 || status >= 300) {
        // A storage 403 sends the photo back to its turn once, for a new address (`photosAfter`).
        apply({ type: 'put_failed', key, status })
        return
      }
      apply({ type: 'put_done', key })
      for (;;) {
        await untilFree(key, signal)
        if (signal.aborted) return
        const done = await calls.complete(photoId, signal)
        if (signal.aborted) return
        if (done.ok) {
          const { status: state, rejection_reason: reason } = done.data
          apply({ type: 'completed', key, status: state, rejection_reason: reason, now: clock() })
          return
        }
        // A 429 holds the finish until `Retry-After`; anything else ends this photo's turn.
        if (refuse(key, 'complete', done.answer, calls, conversationId).kind !== 'wait') return
      }
    } catch {
      // A call that threw instead of answering: the photo did not go up, and the queue goes on.
      if (!signal.aborted) apply({ type: 'put_failed', key, status: 0 })
    }
  }

  // A photo being checked, every 2 seconds; the clock fails it after 2 minutes.
  async function check(
    key: string,
    calls: PhotoCalls,
    conversationId: string,
    signal: AbortSignal
  ) {
    for (;;) {
      await io.sleep(POLL_EVERY_MS, signal)
      await untilFree(key, signal)
      if (signal.aborted) return
      const photo = photoOf(key)
      if (photo?.status.kind !== 'checking' || photo.photoId === null) return
      const asked = photo.photoId
      let read: PhotoResult<PhotoState>
      try {
        read = await calls.get(asked, signal)
      } catch {
        read = { ok: false, answer: 'offline' }
      }
      if (signal.aborted) return
      // An answer about an earlier upload of this photo, tried again since, says nothing of this one.
      if (photoOf(key)?.photoId !== asked) continue
      if (read.ok) {
        const { status, rejection_reason: reason } = read.data
        apply({ type: 'polled', key, status, rejection_reason: reason })
      } else if (stopsCalls(refuse(key, 'get', read.answer, calls, conversationId))) {
        return
      }
    }
  }

  // Starts what may start: the next upload, unless a refusal stopped the queue, and a check for
  // each photo being checked.
  function pump() {
    if (!alive || !bound) return
    const id = photos.conversationId
    if (id === null) return
    if (uploading === null && !halted) {
      const key = nextUp(photos, clock())
      if (key !== null) {
        const controller = new AbortController()
        uploading = { key, controller }
        void upload(key, handlers.calls(id), id, controller.signal).finally(() => {
          if (uploading?.controller === controller) uploading = null
          pump()
        })
      }
    }
    for (const photo of photos.photos) {
      if (photo.status.kind !== 'checking' || checks.has(photo.key)) continue
      const controller = new AbortController()
      const key = photo.key
      checks.set(key, controller)
      void check(key, handlers.calls(id), id, controller.signal).finally(() => {
        if (checks.get(key) === controller) checks.delete(key)
      })
    }
  }

  // The chosen files, made smaller one at a time in the order chosen.
  async function shrinkAll() {
    if (shrinking) return
    shrinking = true
    try {
      for (;;) {
        if (!alive) return
        const next = photos.photos.find(
          (photo) => photo.status.kind === 'preparing' && files.has(photo.key)
        )
        if (next === undefined) return
        const file = files.get(next.key)
        files.delete(next.key)
        if (file === undefined) continue
        let result: ShrinkOutcome
        try {
          result = await io.shrink(file)
        } catch {
          // A decode or a canvas that threw is a photo this browser cannot open.
          result = { ok: false, reason: 'cannot_open' }
        }
        if (result.ok) {
          const { blob, width, height } = result
          apply({ type: 'shrunk', key: next.key, blob, width, height })
        } else {
          apply({ type: 'refused', key: next.key, reason: result.reason })
        }
        pump()
      }
    } finally {
      shrinking = false
    }
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    snapshot: () => current,
    bind(next) {
      handlers = next
      bound = true
    },
    start() {
      alive = true
      publish()
      pump()
    },
    // Every call, PUT and check stops and every object URL goes. What the launcher keeps stays
    // offered, so a component mounted again (React's development check) gets its ready photos back.
    stop() {
      alive = false
      abortAll()
      for (const url of previews.values()) io.dropUrl(url)
      heldNow = known ? readyForHold(photos) : heldNow
      photos = NO_PHOTOS
      previews = new Map()
      known = false
      halted = false
      publish()
    },
    setConversation(conversationId) {
      if (!alive) return
      const offer = known ? [] : heldNow
      // Offered once; let go of here, so no blob is kept that was sent or removed since.
      heldNow = []
      known = true
      if (photos.conversationId !== conversationId) {
        abortAll()
        halted = false
      }
      const after = photosAfter(photos, {
        type: 'conversation_changed',
        conversationId,
        held: offer,
      })
      if (!sameState(photos, after)) {
        photos = after
        previews = previewsFor(after)
      }
      publish()
      pump()
    },
    choose(list) {
      if (!alive || list.length === 0 || photos.conversationId === null) return
      halted = false
      const keys = list.map(() => io.newKey())
      apply({ type: 'chosen', keys })
      // The photos beyond the room are not added, and their files are let go of at once.
      const added = new Set(photos.photos.map((photo) => photo.key))
      keys.forEach((key, index) => {
        if (added.has(key)) files.set(key, list[index])
      })
      if (keys.some((key) => !added.has(key))) {
        roomTurn += 1
        publish()
      }
      void shrinkAll()
    },
    remove(key) {
      if (!alive || photoOf(key) === undefined) return
      if (uploading?.key === key) uploading.controller.abort()
      checks.get(key)?.abort()
      files.delete(key)
      retried.delete(key)
      halted = false
      apply({ type: 'remove', key })
      io.say({ kind: 'removed' })
      pump()
    },
    retry(key) {
      const before = photos
      apply({ type: 'retry', key })
      if (photos !== before) {
        retried.add(key)
        // The old check of this photo, whose read may still be out (it failed as too slow), stops
        // here, so that its entry does not keep the new upload from being asked about until that
        // read returns.
        checks.get(key)?.abort()
        checks.delete(key)
        // The person acts: the queue runs again, and the clock with it.
        halted = false
        publish()
      }
      pump()
    },
    markUnavailable(indexes) {
      apply({ type: 'send_refused', indexes })
    },
    sent(photoIds) {
      apply({ type: 'sent', photoIds })
    },
    tick() {
      apply({ type: 'poll_tick', now: clock() })
      pump()
    },
  }
}
