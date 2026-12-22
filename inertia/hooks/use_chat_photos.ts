import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { BlockedBy } from '@shared/ui/chat_block'
import {
  POLL_EVERY_MS,
  sendGate,
  sendPhotoIds,
  unavailableIndexes,
  type Photo,
  type SendGate,
} from '@shared/ui/chat_photos'
import type { HeldPhoto } from '@shared/ui/guest_chat'
import {
  createPhotoDriver,
  type PhotoCalls,
  type PhotoDriver,
  type PhotoSay,
} from '@shared/ui/photo_driver'
import { announce } from '~/lib/announce'
import { t } from '~/lib/chat_text'
import { putPhoto } from '~/lib/chat_photo_calls'
import { shrinkPhoto } from '~/lib/shrink_photo'

/*
 * A message's photos before it is sent, for the chat window and the seller's thread alike (docs/08
 * §3.1 "Photos in chat", §4.3 `PhotoAttachments`; docs/09 §13.12 rules 13 and 15; chat part C5;
 * T-UI-078). The photo driver (`shared/ui/photo_driver.ts`) chooses, shrinks, uploads, checks and
 * drops them; this hook only binds it to React and the browser: `shrinkPhoto`, `putPhoto`, the clock,
 * `setTimeout`, object URLs and `announce`, a clock that ticks while the driver asks for it, the
 * driver's start and stop with the component, and the conversation. `useChatConversation` (with
 * `useChatSend` for its sends) and `useInboxThread` wire it: they give it the side's calls, the open conversation and what the
 * launcher held, take its photo IDs into a send, and tell it of a send that worked and of a 422 on
 * `photo_ids` (`refusedBy`).
 *
 * The refusals that the window or the page takes over reach `onSignedOut`, `onShopInactive`,
 * `onBlocked` and `onLost` with the conversation the refused call was for, so the window can ignore
 * one for a chat that is no longer open (`stillOpen`).
 *
 * `conversationId` is the conversation the photos belong to, null for none, and undefined while the
 * window does not know it yet (its first read): then nothing changes, and the photos that the
 * launcher held stay held (`toHold`). The first conversation it learns gets them back, when they are
 * its own; any other, or none, drops them (docs/08 §3.1 "When the window closes").
 */

// The clock: within `POLL_EVERY_MS`, and once a second so the wait of a 429 counts down in seconds.
const TICK_MS = Math.min(1000, POLL_EVERY_MS)

export type PhotoTile = { photo: Photo; preview: string | null; n: number }

// A refused send as the hooks hold it: a problem, or no answer.
type RefusedSend =
  | { problem: { code: string; errors?: readonly { field: string | null; code: string }[] } }
  | { offline: true }

function say(words: PhotoSay) {
  if (words.kind === 'all_ready') announce(t('chat.photos.all_ready'))
  else if (words.kind === 'removed') announce(t('chat.photos.removed'))
  else announce(t('chat.photos.state', { state: 'ready', n: words.n }))
}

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

function makeDriver(held: readonly HeldPhoto[]): PhotoDriver<File> {
  return createPhotoDriver<File>(
    {
      shrink: shrinkPhoto,
      put: putPhoto,
      now: () => Date.now(),
      sleep,
      newKey: () => crypto.randomUUID(),
      makeUrl: (blob) => URL.createObjectURL(blob),
      dropUrl: (url) => URL.revokeObjectURL(url),
      say,
    },
    held
  )
}

export function useChatPhotos(input: {
  // The side's calls for a conversation (`customerPhotoCalls`, `shopPhotoCalls`).
  calls: (conversationId: string) => PhotoCalls
  conversationId: string | null | undefined
  // What the launcher held when the window opened (the window's only).
  held?: readonly HeldPhoto[]
  onSignedOut: (conversationId: string) => void
  onShopInactive: (conversationId: string) => void
  // A side has blocked the chat (403 `CHAT_BLOCKED`), with the side that the refusal names.
  onBlocked: (conversationId: string, by: BlockedBy) => void
  // A guest's chat is not open in this browser any more (the window's only).
  onLost?: (conversationId: string) => void
}) {
  const { calls, conversationId, onSignedOut, onShopInactive, onBlocked, onLost } = input
  const [driver] = useState(() => makeDriver(input.held ?? []))
  const snapshot = useSyncExternalStore(driver.subscribe, driver.snapshot, driver.snapshot)

  // The handlers of this render, for the calls and refusals that come after it.
  useEffect(() => {
    driver.bind({
      calls,
      onSignedOut,
      onShopInactive,
      onBlocked,
      onLost: (id) => onLost?.(id),
    })
  })

  useEffect(() => {
    driver.start()
    return () => driver.stop()
  }, [driver])

  // The conversation the photos belong to: another one, or none, drops them and stops their calls.
  useEffect(() => {
    if (conversationId !== undefined) driver.setConversation(conversationId)
  }, [conversationId, driver])

  // The clock, while the driver has something it waits for.
  useEffect(() => {
    if (!snapshot.ticking) return
    const timer = window.setInterval(() => driver.tick(), TICK_MS)
    return () => window.clearInterval(timer)
  }, [snapshot.ticking, driver])

  const tiles = useMemo<readonly PhotoTile[]>(
    () =>
      snapshot.photos.photos.map((photo, index) => ({
        photo,
        preview: snapshot.previews.get(photo.key) ?? null,
        n: index + 1,
      })),
    [snapshot.photos, snapshot.previews]
  )
  const photoIds = useMemo(() => sendPhotoIds(snapshot.photos), [snapshot.photos])

  return {
    tiles,
    roomRefused: snapshot.photos.roomRefused,
    // Grows with each choice refused for room, so that the room line is said again.
    roomTurn: snapshot.roomTurn,
    // The seconds that a 429 still holds the photos' calls: `RateLimitNotice` under the strip.
    retryIn: snapshot.retryIn,
    choose: (list: FileList | null) => {
      if (list !== null) driver.choose(Array.from(list))
    },
    remove: driver.remove,
    retry: driver.retry,
    // What the photos leave of Send, for the text in the field and a send that runs.
    gate: (text: string, sending: boolean): SendGate =>
      sendGate({ text, photos: snapshot.photos, sending }),
    // The `photo_ids` of a send, in the strip's order; empty for none.
    photoIds,
    /*
     * Whether a send of `sentIds` was refused for its photos (422 `photo_unavailable`, docs/08 §3.1
     * "Send"): the photos it names are marked, the text is kept, and nothing else is said, since
     * their lines and Send's line say it. Any other refusal is the caller's.
     */
    refusedBy: (sentIds: readonly string[], outcome: RefusedSend): boolean => {
      if (sentIds.length === 0 || !('problem' in outcome)) return false
      const indexes = unavailableIndexes(outcome.problem)
      if (indexes.length === 0) return false
      driver.markUnavailable(indexes)
      return true
    },
    // A send that worked took these photos: they leave the strip.
    sent: driver.sent,
    // What the launcher keeps: the ready photos once the conversation is known, else what it held.
    toHold: snapshot.toHold,
  }
}

export type ChatPhotos = ReturnType<typeof useChatPhotos>
