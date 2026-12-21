import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  NO_PHOTOS,
  POLL_EVERY_MS,
  allReadyNow,
  holdLeft,
  nextUp,
  photoRefusal,
  photosAfter,
  readyForHold,
  sendGate,
  sendPhotoIds,
  type Photo,
  type PhotoAnswer,
  type PhotoCall,
  type PhotoEvent,
  type PhotoMeaning,
  type PhotosState,
  type SendGate,
} from '@shared/ui/chat_photos'
import type { HeldPhoto } from '@shared/ui/guest_chat'
import { announce } from '~/lib/announce'
import { t } from '~/lib/chat_text'
import { putPhoto, uploadBody, type PhotoCalls } from '~/lib/chat_photo_calls'
import { shrinkPhoto } from '~/lib/shrink_photo'

/*
 * A message's photos before it is sent, for the chat window and the seller's thread alike (docs/08
 * §3.1 "Photos in chat", §4.3 `PhotoAttachments`; docs/09 §13.12 rules 13 and 15; chat part C5;
 * T-UI-078). It chooses, shrinks, uploads, checks and drops them; `useChatConversation` and
 * `useInboxThread` only wire it: they give it the side's calls, the open conversation and what the
 * launcher held, take its photo IDs into a send, and tell it of a send that worked, of a 422 on
 * `photo_ids` and of a chat that is gone. What each event does to the photos is the pure state
 * machine `photosAfter` (`shared/ui/chat_photos.ts`); this hook performs what it says.
 *
 * - Each chosen file is made smaller (`shrinkPhoto`), one at a time in the order chosen; the file
 *   goes to `shrinkPhoto` and nowhere else. Then each photo goes up, one at a time in that order
 *   (`nextUp`): the call for its address, the PUT (`putPhoto`, with the photo made smaller, never a
 *   file) and the finish. A photo being checked is asked about every 2 seconds while the next one
 *   goes up. A clock ticks while a photo is on its way or a 429 holds one, so the holds end and a
 *   check that took 2 minutes fails (`poll_tick`), and `retryIn` counts the wait down.
 * - The calls go through `apiCall`, never the window's `useApiMutation`. What a refusal means is
 *   `photoRefusal`: a 401 or a 404 to a guest drops the chat (`onLost`), a 401 to anybody else is
 *   `onSignedOut`, and 403 `SHOP_NOT_ACTIVE` is `onShopInactive`; every other one is the photo's.
 * - Remove aborts that photo's PUT and its checks. A conversation that changes, or is dropped, and
 *   a hook that unmounts abort every call, PUT and check, and drop the photos; a late answer to an
 *   aborted call changes nothing.
 * - Each photo made smaller has an object URL for its tile, made here and revoked when the photo is
 *   removed or sent, when its conversation changes, and when the hook unmounts. The presigned address
 *   of an upload lives in one call's local variable for its one PUT; nothing chosen is written to
 *   the browser's storage.
 * - Announced politely: "Photos ready to send." when the last photo on its way becomes ready, once;
 *   "Photo removed" after a Remove; and, after "Try photo {n} again", "Photo {n}, ready to send" when
 *   it was not the last on its way (a failure says its own line, `role="alert"`). Never progress.
 *
 * `conversationId` is the conversation the photos belong to, null for none, and undefined while
 * the window does not know it yet (its first read): then nothing changes, and the photos that the
 * launcher held stay held (`toHold`). The first conversation it learns gets them back, when they are
 * its own; any other, or none, drops them (docs/08 §3.1 "When the window closes").
 */

// The clock: within `POLL_EVERY_MS`, and once a second so the wait of a 429 counts down in seconds.
const TICK_MS = Math.min(1000, POLL_EVERY_MS)

export type PhotoTile = { photo: Photo; preview: string | null; n: number }

type Box = { photos: PhotosState; previews: ReadonlyMap<string, string>; known: boolean }

const EMPTY: Box = { photos: NO_PHOTOS, previews: new Map(), known: false }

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

const onItsWay = (photo: Photo) => photo.status.kind !== 'ready' && photo.status.kind !== 'failed'

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    let timer = 0
    const done = () => {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    timer = window.setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}

export function useChatPhotos(input: {
  // The side's calls for a conversation (`customerPhotoCalls`, `shopPhotoCalls`).
  calls: (conversationId: string) => PhotoCalls
  conversationId: string | null | undefined
  // What the launcher held when the window opened (the window's only).
  held?: readonly HeldPhoto[]
  onSignedOut: () => void
  onShopInactive: () => void
  // A guest's chat is not open in this browser any more (the window's only).
  onLost?: () => void
}) {
  const { conversationId } = input
  const [heldAtOpen] = useState<readonly HeldPhoto[]>(() => input.held ?? [])
  const [box, setBox] = useState<Box>(EMPTY)
  const [retryIn, setRetryIn] = useState(0)

  // What the driver reads between renders: the photos as they are now, and what runs for them.
  const current = useRef<Box>(EMPTY)
  const mounted = useRef(false)
  const files = useRef(new Map<string, File>())
  const shrinking = useRef(false)
  const uploading = useRef<{ key: string; controller: AbortController } | null>(null)
  const checks = useRef(new Map<string, AbortController>())
  // The photos tried again whose outcome is still to be announced.
  const retried = useRef(new Set<string>())
  const latest = useRef(input)
  useEffect(() => {
    latest.current = input
  })

  const commit = useCallback((next: Box) => {
    current.current = next
    setBox(next)
  }, [])

  // Every call, PUT and check stops; what they answer later changes nothing.
  const stopAll = useCallback(() => {
    uploading.current?.controller.abort()
    uploading.current = null
    for (const controller of checks.current.values()) controller.abort()
    checks.current.clear()
    files.current.clear()
    retried.current.clear()
  }, [])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      stopAll()
      for (const url of current.current.previews.values()) URL.revokeObjectURL(url)
      // A component mounted again (React's development check) starts from nothing, held photos included.
      current.current = EMPTY
    }
  }, [stopAll])

  // The tiles' object URLs follow the photos: a photo made smaller gets one, and one that left loses its own.
  function previewsFor(photos: PhotosState, before: ReadonlyMap<string, string>) {
    const keys = new Set(photos.photos.map((photo) => photo.key))
    const next = new Map<string, string>()
    for (const [key, url] of before) {
      if (keys.has(key)) next.set(key, url)
      else URL.revokeObjectURL(url)
    }
    for (const photo of photos.photos) {
      if (photo.blob !== null && !next.has(photo.key)) {
        next.set(photo.key, URL.createObjectURL(photo.blob))
      }
    }
    return next
  }

  function announceAfter(before: PhotosState, after: PhotosState) {
    const allReady = allReadyNow(before, after)
    if (allReady) announce(t('chat.photos.all_ready'))
    for (const key of [...retried.current]) {
      const index = after.photos.findIndex((photo) => photo.key === key)
      const kind = index === -1 ? null : after.photos[index].status.kind
      if (kind === null || kind === 'failed') {
        // Gone, or its line says why, `role="alert"`.
        retried.current.delete(key)
      } else if (kind === 'ready') {
        retried.current.delete(key)
        if (!allReady) announce(t('chat.photos.state', { state: 'ready', n: index + 1 }))
      }
    }
  }

  function apply(event: PhotoEvent) {
    if (!mounted.current) return
    const before = current.current
    const photos = photosAfter(before.photos, event)
    if (!sameState(before.photos, photos)) {
      commit({ ...before, photos, previews: previewsFor(photos, before.previews) })
      announceAfter(before.photos, photos)
    }
    setRetryIn(holdLeft(current.current.photos, Date.now()))
  }

  const photoOf = (key: string) => current.current.photos.photos.find((photo) => photo.key === key)

  // A refusal of a photo's call: the photo's part goes to the machine, the window's to the window.
  function refuse(key: string, call: PhotoCall, answer: PhotoAnswer, guest: boolean): PhotoMeaning {
    apply({ type: 'refused_call', key, call, answer, guest, now: Date.now() })
    const meaning = photoRefusal({ call, answer, guest })
    const handlers = latest.current
    if (meaning.kind === 'signed_out') handlers.onSignedOut()
    else if (meaning.kind === 'shop_inactive') handlers.onShopInactive()
    else if (meaning.kind === 'drop_chat') handlers.onLost?.()
    return meaning
  }

  // The window or the page takes these over; the photo's calls stop.
  const stopsCalls = (meaning: PhotoMeaning) =>
    meaning.kind === 'signed_out' ||
    meaning.kind === 'shop_inactive' ||
    meaning.kind === 'drop_chat'

  // Until a 429 no longer holds this photo's next call.
  async function untilFree(key: string, signal: AbortSignal) {
    for (;;) {
      const until = photoOf(key)?.holdUntil ?? null
      const left = until === null ? 0 : until - Date.now()
      if (left <= 0 || signal.aborted) return
      await sleep(left, signal)
    }
  }

  function progress(key: string, fraction: number) {
    const status = photoOf(key)?.status
    // Whole percent only: a PUT reports far more often than the bar can show.
    if (status?.kind === 'uploading' && Math.round(fraction * 100) === status.progress) return
    apply({ type: 'progress', key, fraction })
  }

  // One photo's turn: its address, its PUT and its finish.
  async function upload(key: string, calls: PhotoCalls, signal: AbortSignal) {
    apply({ type: 'started', key })
    const photo = photoOf(key)
    if (photo?.status.kind !== 'uploading' || photo.blob === null || signal.aborted) return
    // The photo made smaller, from the state: the only body a PUT ever sends.
    const blob = photo.blob
    const created = await calls.create(uploadBody(blob), signal)
    if (signal.aborted) return
    if (!created.ok) {
      refuse(key, 'create', created.answer, calls.guest)
      return
    }
    const { photoId, putUrl, headers } = created.data
    apply({ type: 'created', key, photoId })
    const status = await putPhoto(
      putUrl,
      headers,
      blob,
      (fraction) => progress(key, fraction),
      signal
    )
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
        apply({ type: 'completed', key, status: state, rejection_reason: reason, now: Date.now() })
        return
      }
      // A 429 holds the finish until `Retry-After`; anything else ends this photo's turn.
      if (refuse(key, 'complete', done.answer, calls.guest).kind !== 'wait') return
    }
  }

  // A photo being checked, every 2 seconds; the clock fails it after 2 minutes.
  async function check(key: string, calls: PhotoCalls, signal: AbortSignal) {
    for (;;) {
      await sleep(POLL_EVERY_MS, signal)
      await untilFree(key, signal)
      if (signal.aborted) return
      const photo = photoOf(key)
      if (photo?.status.kind !== 'checking' || photo.photoId === null) return
      const read = await calls.get(photo.photoId, signal)
      if (signal.aborted) return
      if (read.ok) {
        const { status, rejection_reason: reason } = read.data
        apply({ type: 'polled', key, status, rejection_reason: reason })
      } else if (stopsCalls(refuse(key, 'get', read.answer, calls.guest))) {
        return
      }
    }
  }

  // Starts what may start: the next upload, and a check for each photo being checked.
  function pump() {
    if (!mounted.current) return
    const { photos } = current.current
    const id = photos.conversationId
    if (id === null) return
    const calls = latest.current.calls
    if (uploading.current === null) {
      const key = nextUp(photos, Date.now())
      if (key !== null) {
        const controller = new AbortController()
        uploading.current = { key, controller }
        void upload(key, calls(id), controller.signal).finally(() => {
          if (uploading.current?.controller === controller) uploading.current = null
          pump()
        })
      }
    }
    for (const photo of current.current.photos.photos) {
      if (photo.status.kind !== 'checking' || checks.current.has(photo.key)) continue
      const controller = new AbortController()
      const key = photo.key
      checks.current.set(key, controller)
      void check(key, calls(id), controller.signal).finally(() => {
        if (checks.current.get(key) === controller) checks.current.delete(key)
      })
    }
  }

  // The chosen files, made smaller one at a time in the order chosen.
  async function shrinkAll() {
    if (shrinking.current) return
    shrinking.current = true
    try {
      for (;;) {
        if (!mounted.current) return
        const next = current.current.photos.photos.find(
          (photo) => photo.status.kind === 'preparing' && files.current.has(photo.key)
        )
        if (next === undefined) return
        const file = files.current.get(next.key)
        files.current.delete(next.key)
        if (file === undefined) continue
        const result = await shrinkPhoto(file)
        if (result.ok) {
          const { blob, width, height } = result
          apply({ type: 'shrunk', key: next.key, blob, width, height })
        } else {
          apply({ type: 'refused', key: next.key, reason: result.reason })
        }
        pump()
      }
    } finally {
      shrinking.current = false
    }
  }

  // The conversation the photos belong to: another one, or none, drops them and stops their calls.
  useEffect(() => {
    if (conversationId === undefined) return
    let stale = false
    // From a callback, so that nothing is set while the effect itself runs.
    void Promise.resolve().then(() => {
      if (stale || !mounted.current) return
      const before = current.current
      const held = before.known ? [] : heldAtOpen
      if (before.photos.conversationId !== conversationId) stopAll()
      const photos = photosAfter(before.photos, {
        type: 'conversation_changed',
        conversationId,
        held,
      })
      commit({ photos, previews: previewsFor(photos, before.previews), known: true })
      setRetryIn(holdLeft(photos, Date.now()))
      pump()
    })
    return () => {
      stale = true
    }
    // The driver reads everything else through refs; only another conversation starts this again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, heldAtOpen, commit, stopAll])

  // The clock, while a photo is on its way or a 429 holds one.
  const ticking = box.photos.photos.some((photo) => onItsWay(photo) || photo.holdUntil !== null)
  useEffect(() => {
    if (!ticking) return
    const timer = window.setInterval(() => {
      apply({ type: 'poll_tick', now: Date.now() })
      pump()
    }, TICK_MS)
    return () => window.clearInterval(timer)
    // `apply` and `pump` read the photos through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticking])

  function choose(list: FileList | readonly File[] | null) {
    if (list === null || list.length === 0) return
    const chosen = Array.from(list)
    const keys = chosen.map(() => crypto.randomUUID())
    apply({ type: 'chosen', keys })
    // The photos beyond the room are not added, and their files are let go of at once.
    const added = new Set(current.current.photos.photos.map((photo) => photo.key))
    keys.forEach((key, index) => {
      if (added.has(key)) files.current.set(key, chosen[index])
    })
    void shrinkAll()
  }

  function remove(key: string) {
    if (uploading.current?.key === key) uploading.current.controller.abort()
    checks.current.get(key)?.abort()
    files.current.delete(key)
    retried.current.delete(key)
    apply({ type: 'remove', key })
    announce(t('chat.photos.removed'))
    pump()
  }

  function retry(key: string) {
    const before = current.current.photos
    apply({ type: 'retry', key })
    // Its outcome is announced once (docs/08 §3.1 "Announcements and focus").
    if (current.current.photos !== before) retried.current.add(key)
    pump()
  }

  const tiles = useMemo<readonly PhotoTile[]>(
    () =>
      box.photos.photos.map((photo, index) => ({
        photo,
        preview: box.previews.get(photo.key) ?? null,
        n: index + 1,
      })),
    [box]
  )
  const photoIds = useMemo(() => sendPhotoIds(box.photos), [box.photos])
  // What the launcher keeps: the ready photos once the conversation is known, else what it held.
  const toHold = useMemo<readonly HeldPhoto[]>(
    () => (box.known ? readyForHold(box.photos) : heldAtOpen),
    [box, heldAtOpen]
  )

  return {
    tiles,
    roomRefused: box.photos.roomRefused,
    // The seconds that a 429 still holds the photos' calls: `RateLimitNotice` under the strip.
    retryIn,
    choose,
    remove,
    retry,
    // What the photos leave of Send, for the text in the field and a send that runs.
    gate: (text: string, sending: boolean): SendGate =>
      sendGate({ text, photos: box.photos, sending }),
    // The `photo_ids` of a send, in the strip's order; empty for none.
    photoIds,
    // A send answered 422 `photo_unavailable` on these places of its `photo_ids`.
    markUnavailable: (indexes: readonly number[]) => apply({ type: 'send_refused', indexes }),
    // A send that worked took these photos: they leave the strip.
    sent: (ids: readonly string[]) => apply({ type: 'sent', photoIds: ids }),
    toHold,
  }
}

export type ChatPhotos = ReturnType<typeof useChatPhotos>
