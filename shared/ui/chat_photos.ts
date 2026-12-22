import { CHAT_PHOTO_LIMITS, PHOTO_UPLOAD } from '../constants/limits.js'
import { blockedBy, type BlockedBy } from './chat_block.js'
import { messageLength } from './chat_thread.js'
import type { GuestStep, HeldPhoto, Refusal } from './guest_chat.js'
import type { ShrinkFailure, ShrunkBlob } from './photo_shrink.js'
import { retryWaitSeconds, secondsUntil } from './retry_wait.js'

/*
 * The photos of a message in the composer, the part that needs no browser (docs/08 §3.1 "Photos in
 * chat", §4.3 `Composer`, `PhotoAttachments`, §9.1; docs/09 §13.12 rules 11 and 15; docs/06 §13.8
 * "Photos"; chat part C5; T-UI-078): each photo's states and moves from the choice to the send,
 * where the attach button shows, when Send may go, what each refusal of a photo's call means, the
 * poll's times and the one announcement. The photo driver (`shared/ui/photo_driver.ts`) performs what
 * these say: it shrinks, calls, puts and polls, and tells the machine what came back; `useChatPhotos`
 * (`inertia/hooks/use_chat_photos.ts`) only binds the driver to React and the browser.
 *
 * Nothing here reads the page, the network or the clock: the times come in as arguments, and the
 * address a photo goes up to is never in the state (it serves its one PUT and is dropped, docs/09
 * rule 15). An event for a photo that is gone, or is not in the state that event belongs to (a late
 * answer to a call that was aborted), changes nothing.
 */

// ---- the times (docs/08 §3.1 "Uploads, one at a time" [Assumption A-74]) ----------------------

// A photo that is being checked is asked about this often, and for this long, as `ImageUploader` does.
export const POLL_EVERY_MS = 2000
export const POLL_FOR_MS = 120_000

// A PUT that makes no progress for this long is stopped as failed (A-76: `PHOTO_UPLOAD` of the limits).
export const PUT_STALL_MS = PHOTO_UPLOAD.putStallMs

// The third answer of a server error while one photo is checked fails it (as `ImageUploader`).
export const POLL_SERVER_ERRORS = 3

// ---- a photo and its states --------------------------------------------------------------------

/*
 * Why a photo was not added, as the table of docs/08 §3.1 has it. Of these `not_photo`, `cannot_open`,
 * `too_large` and `rejected` offer no "Try again", since the same photo fails again; the others do
 * (`canRetry`):
 * - `no_connection`: no network or no answer in time, a PUT that stalled, a second address that
 *   expired, an upload the server did not find (409 `upload_missing`);
 * - `busy`: 503 on the upload or its finish (chat is paused, or the store cannot sign);
 * - `too_slow`: still being checked after `POLL_FOR_MS`;
 * - `unavailable`: a send named it in a 422 `photo_unavailable`, or its check says `deleted`;
 * - `upload_failed`: the default, any refusal that no other row names, the PUT's and the third
 *   server error of its checks included;
 * - `rejected`: the server's check refused it, with its own `rejection_reason` in `text`, or null.
 */
export type PhotoReason =
  | 'not_photo'
  | 'cannot_open'
  | 'too_large'
  | 'rejected'
  | 'no_connection'
  | 'busy'
  | 'too_slow'
  | 'unavailable'
  | 'upload_failed'

const RETRY_REASONS: ReadonlySet<PhotoReason> = new Set([
  'no_connection',
  'busy',
  'too_slow',
  'unavailable',
  'upload_failed',
])

/*
 * Where a photo is: `preparing` (chosen, being made smaller), `waiting` (made smaller, for its
 * turn), `uploading` (its turn has come: the call for its address, the PUT with `progress` in whole
 * percent, and the finish), `checking` (the worker has it), `ready` (it can be sent), or `failed`.
 * A `failed` photo that was refused by the server's check says why in `text`.
 */
export type PhotoStatus =
  | { kind: 'preparing' }
  | { kind: 'waiting' }
  | { kind: 'uploading'; progress: number }
  | { kind: 'checking' }
  | { kind: 'ready' }
  | { kind: 'failed'; reason: PhotoReason; text: string | null }

export type Photo = {
  // The tile's own key, drawn when it was chosen; a photo kept by the launcher has its server ID.
  key: string
  status: PhotoStatus
  // The server's ID, from the call for its address; null before it, and again once it is tried again.
  photoId: string | null
  // The photo made smaller, kept so that "Try again" goes up again without asking for the file.
  blob: ShrunkBlob | null
  width: number
  height: number
  // When it began to be checked, and the server errors of its checks so far.
  checkingSince: number | null
  pollErrors: number
  // The new addresses it used: a storage 403 to the PUT allows one.
  renewals: number
  // Until when a 429 holds its next call (epoch milliseconds); null when nothing does.
  holdUntil: number | null
}

export type PhotosState = {
  // The conversation the photos belong to: they are of no other one, and none can be added to none.
  conversationId: string | null
  photos: readonly Photo[]
  // The last choice held more files than there was room for: the room line shows.
  roomRefused: boolean
}

export const NO_PHOTOS: PhotosState = { conversationId: null, photos: [], roomRefused: false }

// How many more photos the message has room for.
export function roomLeft(state: Pick<PhotosState, 'photos'>): number {
  return Math.max(0, CHAT_PHOTO_LIMITS.perMessage - state.photos.length)
}

const onItsWay = (photo: Photo) =>
  ['preparing', 'waiting', 'uploading', 'checking'].includes(photo.status.kind)

// Whether "Try photo {n} again" is offered: the reason allows it and the photo made smaller is kept.
export function canRetry(photo: Photo): boolean {
  return (
    photo.status.kind === 'failed' && RETRY_REASONS.has(photo.status.reason) && photo.blob !== null
  )
}

/*
 * The word of a tile's hidden state, a `select` value of the catalog's `photos.state`: a photo
 * that waits for its turn is as much "getting it ready" as one being made smaller.
 */
export function stateWord(
  photo: Photo
): 'preparing' | 'uploading' | 'checking' | 'ready' | 'failed' {
  const { kind } = photo.status
  switch (kind) {
    case 'preparing':
    case 'waiting':
      return 'preparing'
    default:
      return kind
  }
}

// ---- what a refusal of a photo's call means (docs/08 §3.1) ----

/*
 * The three calls of a photo's upload that the API answers: the one for its address (`create`),
 * the finish (`complete`) and the check (`get`). The PUT to storage answers a status, which
 * `put_failed` takes.
 */
export type PhotoCall = 'create' | 'complete' | 'get'

// A problem as far as these rules read it; `Problem` of `shared/api/problem.ts` fits.
export type PhotoProblem = Refusal & { retry_after_seconds?: unknown }

// A problem, or `offline`: the network or a timeout, as `apiCall` says it.
export type PhotoAnswer = 'offline' | PhotoProblem

/*
 * What a refusal means:
 * - `signed_out`: a 401 to a signed-in caller or to the seller, whose window or page does what a
 *   send's 401 does;
 * - `drop_chat`: a 401 or a 404 to a guest: the chat is not open in this browser any more;
 * - `shop_inactive`: 403 `SHOP_NOT_ACTIVE`, as a send's;
 * - `blocked`: 403 `CHAT_BLOCKED`, as a send's, with the side that it names;
 * - `wait`: a 429 (`chat_photo`, `chat_photo_guest`, or the general limit): this photo's next call
 *   waits `seconds` and the photo is not failed, and it is still attached and not ready;
 * - `failed`: only this photo is not added, for `reason`;
 * - `keep_checking`: 409 `INVALID_STATE_TRANSITION` to the finish, the answer to an earlier one was
 *   lost, so the photo is checked as if it had been answered;
 * - `again`: the check got no answer, or a server error, which asks again at the next tick; the
 *   server errors are counted, `counted`, and the third fails the photo (`POLL_SERVER_ERRORS`).
 * The window or the page acts on `signed_out`, `drop_chat`, `shop_inactive` and `blocked`; the photo
 * itself fails as the default for them (`photosAfter`), so no photo waits for an answer that will not
 * come.
 */
export type PhotoMeaning =
  | { kind: 'signed_out' }
  | { kind: 'drop_chat' }
  | { kind: 'shop_inactive' }
  | { kind: 'blocked'; by: BlockedBy }
  | { kind: 'wait'; seconds: number }
  | { kind: 'failed'; reason: 'upload_failed' | 'no_connection' | 'busy' | 'too_large' }
  | { kind: 'keep_checking' }
  | { kind: 'again'; counted: boolean }

const isServerError = (problem: PhotoProblem) =>
  (problem.status ?? 0) >= 500 || problem.code === 'PROVIDER_UNAVAILABLE'

/*
 * The meaning of a refusal to `call`, for a guest or for anybody else (a signed-in customer, the
 * seller). A 503 never turns the window to "Chat is paused": the API answers `PROVIDER_UNAVAILABLE`
 * both for a paused chat and for a store that cannot sign, and its `detail` is no contract, so it
 * fails that photo as `busy`, and a send says "Chat is paused" when it is. No network, no answer in
 * time, and an upload the server did not find (409 `upload_missing`) are `no_connection`. Any
 * refusal not named here is the default, `upload_failed`: a 400, a 404 to a signed-in caller or the
 * shop, a 422 on another member than `mime` or `bytes`, a 403 `ACCOUNT_SUSPENDED`, any other 5xx. A
 * person may try all of these again.
 */
export function photoRefusal(input: {
  call: PhotoCall
  answer: PhotoAnswer
  guest: boolean
}): PhotoMeaning {
  const { call, answer, guest } = input
  if (answer === 'offline') {
    return call === 'get'
      ? { kind: 'again', counted: false }
      : { kind: 'failed', reason: 'no_connection' }
  }
  if (answer.status === 413 || answer.code === 'PAYLOAD_TOO_LARGE') {
    return { kind: 'failed', reason: 'too_large' }
  }
  const by = blockedBy(answer)
  if (by !== null) return { kind: 'blocked', by }
  switch (answer.code) {
    case 'UNAUTHENTICATED':
      return guest ? { kind: 'drop_chat' } : { kind: 'signed_out' }
    case 'NOT_FOUND':
      return guest ? { kind: 'drop_chat' } : { kind: 'failed', reason: 'upload_failed' }
    case 'SHOP_NOT_ACTIVE':
      return { kind: 'shop_inactive' }
    case 'RATE_LIMITED':
      return { kind: 'wait', seconds: retryWaitSeconds(answer.retry_after_seconds) }
    case 'INVALID_STATE_TRANSITION':
      if (call === 'complete') return { kind: 'keep_checking' }
      break
    case 'CONFLICT':
      // No file at the upload key yet: the PUT did not arrive, which is a line that did not carry it.
      if (call === 'complete' && (answer.errors ?? []).some((i) => i.code === 'upload_missing')) {
        return { kind: 'failed', reason: 'no_connection' }
      }
      break
    case 'VALIDATION_FAILED': {
      const items = answer.errors ?? []
      if (call === 'create' && items.some((i) => i.field === 'mime' || i.field === 'bytes')) {
        return { kind: 'failed', reason: 'too_large' }
      }
      break
    }
  }
  if (call === 'get' && isServerError(answer)) return { kind: 'again', counted: true }
  if (answer.code === 'PROVIDER_UNAVAILABLE') return { kind: 'failed', reason: 'busy' }
  return { kind: 'failed', reason: 'upload_failed' }
}

/*
 * The places in the message that a 422 `photo_unavailable` names, in the order the answer gives
 * them, which is request order: the items `photo_ids.<index>` (docs/06 §13.8 "Photos"). A start that
 * would make a new chat names every index. Empty for any other refusal, which says "Not sent. Try
 * again" and marks nothing.
 */
export function unavailableIndexes(problem: {
  code: string
  errors?: readonly { field: string | null; code: string }[]
}): number[] {
  if (problem.code !== 'VALIDATION_FAILED') return []
  const indexes: number[] = []
  for (const item of problem.errors ?? []) {
    if (item.code !== 'photo_unavailable' || item.field === null) continue
    const match = /^photo_ids\.(\d+)$/.exec(item.field)
    if (match === null) continue
    const index = Number(match[1])
    if (!indexes.includes(index)) indexes.push(index)
  }
  return indexes
}

// ---- the moves ---------------------------------------------------------------------------------

// What the server says of a photo (`ChatPhotoStateResponse`, 04a §7.13).
export type PhotoStatusName = 'pending_upload' | 'processing' | 'ready' | 'rejected' | 'deleted'

/*
 * What happens to the photos. `chosen` brings the keys of the files chosen, in order; the photos
 * beyond the room are not added, and the room line shows. `shrunk` and `refused` end the making
 * smaller. `started` is the photo's turn, which `nextUp` names; `created` is the answer with its
 * ID; `progress` and `put_done` are the PUT, and `put_failed` brings its status (0 for no answer).
 * `completed` is the answer of the finish and `polled` one of the check; `poll_tick` is the clock,
 * and it ends the holds that have passed. `refused_call` is a refusal of a call (`photoRefusal`),
 * and `send_refused` the places of a 422 `photo_unavailable`. `retry` and `remove` are the person's;
 * `sent` clears the photos a message took, and `conversation_changed` the photos of another
 * conversation, bringing back those that the launcher held for the one it opens.
 */
export type PhotoEvent =
  | { type: 'chosen'; keys: readonly string[] }
  | { type: 'shrunk'; key: string; blob: ShrunkBlob; width: number; height: number }
  | { type: 'refused'; key: string; reason: ShrinkFailure }
  | { type: 'started'; key: string }
  | { type: 'created'; key: string; photoId: string }
  | { type: 'progress'; key: string; fraction: number }
  | { type: 'put_done'; key: string }
  | { type: 'put_failed'; key: string; status: number }
  | {
      type: 'completed'
      key: string
      status: PhotoStatusName
      rejection_reason: string | null
      now: number
    }
  | { type: 'polled'; key: string; status: PhotoStatusName; rejection_reason: string | null }
  | { type: 'poll_tick'; now: number }
  | {
      type: 'refused_call'
      key: string
      call: PhotoCall
      answer: PhotoAnswer
      guest: boolean
      now: number
    }
  | { type: 'send_refused'; indexes: readonly number[] }
  | { type: 'retry'; key: string }
  | { type: 'remove'; key: string }
  | { type: 'sent'; photoIds: readonly string[] }
  | { type: 'conversation_changed'; conversationId: string | null; held?: readonly HeldPhoto[] }

type Kind = PhotoStatus['kind']

// The state each call's answer belongs to.
const CALL_STATE: Record<PhotoCall, Kind> = {
  create: 'uploading',
  complete: 'uploading',
  get: 'checking',
}

function blank(key: string): Photo {
  return {
    key,
    status: { kind: 'preparing' },
    photoId: null,
    blob: null,
    width: 0,
    height: 0,
    checkingSince: null,
    pollErrors: 0,
    renewals: 0,
    holdUntil: null,
  }
}

function failed(photo: Photo, reason: PhotoReason, text: string | null = null): Photo {
  return {
    ...photo,
    status: { kind: 'failed', reason, text },
    checkingSince: null,
    holdUntil: null,
  }
}

// `update` applied to the photo `key`, when it is in one of `kinds`; else the state itself.
function change(
  state: PhotosState,
  key: string,
  kinds: readonly Kind[],
  update: (photo: Photo) => Photo
): PhotosState {
  let found = false
  const photos = state.photos.map((photo) => {
    if (photo.key !== key || !kinds.includes(photo.status.kind)) return photo
    found = true
    return update(photo)
  })
  return found ? { ...state, photos } : state
}

const percentOf = (fraction: number) =>
  Number.isFinite(fraction) ? Math.min(100, Math.max(0, Math.round(fraction * 100))) : 0

// What the server's word on a photo makes of it; `now` starts its checking when it was not being checked.
function settled(photo: Photo, status: PhotoStatusName, reason: string | null, now: number): Photo {
  switch (status) {
    case 'ready':
      return { ...photo, status: { kind: 'ready' }, checkingSince: null, holdUntil: null }
    case 'rejected':
      return failed(photo, 'rejected', reason !== null && reason.trim() !== '' ? reason : null)
    case 'deleted':
      return failed(photo, 'unavailable')
    default:
      if (photo.status.kind === 'checking') return { ...photo, holdUntil: null }
      return {
        ...photo,
        status: { kind: 'checking' },
        checkingSince: now,
        pollErrors: 0,
        holdUntil: null,
      }
  }
}

function meant(photo: Photo, call: PhotoCall, meaning: PhotoMeaning, now: number): Photo {
  switch (meaning.kind) {
    case 'failed':
      return failed(photo, meaning.reason)
    case 'wait': {
      // A hold already standing is never shortened, and what it already holds is not counted twice.
      const holdUntil = Math.max(photo.holdUntil ?? 0, now + meaning.seconds * 1000)
      const added = Math.max(0, holdUntil - Math.max(now, photo.holdUntil ?? now))
      // A hold on the call for an address sends the photo back to its place in the queue.
      if (call === 'create') {
        return { ...photo, status: { kind: 'waiting' }, photoId: null, holdUntil }
      }
      // The wait does not count toward a check's 2 minutes: its clock starts that much later.
      const since = photo.checkingSince === null ? null : photo.checkingSince + added
      return { ...photo, holdUntil, checkingSince: since }
    }
    case 'keep_checking':
      return settled(photo, 'processing', null, now)
    case 'again': {
      if (!meaning.counted) return photo
      const pollErrors = photo.pollErrors + 1
      return pollErrors >= POLL_SERVER_ERRORS
        ? failed(photo, 'upload_failed')
        : { ...photo, pollErrors }
    }
    case 'signed_out':
    case 'drop_chat':
    case 'shop_inactive':
    case 'blocked':
      // The window or the page deals with these (a note, the sign-in, the chat dropped), and the photo
      // is not added: a status that no event can leave would hold Send until it was removed, so it
      // fails as the default and can be tried again, or removed, once the note is over.
      return failed(photo, 'upload_failed')
  }
}

// No answer (0: the network, an abort, a stall) and a second expired address (403) are the line; any other status is the default.
const putFailure = (status: number): PhotoReason =>
  status === 0 || status === 403 ? 'no_connection' : 'upload_failed'

// The photos a send names, in the strip's order: those that are ready.
function sendable(state: Pick<PhotosState, 'photos'>): Photo[] {
  return state.photos.filter((photo) => photo.status.kind === 'ready' && photo.photoId !== null)
}

function restored(held: HeldPhoto): Photo {
  return {
    ...blank(held.photoId),
    status: { kind: 'ready' },
    photoId: held.photoId,
    blob: held.blob,
    width: held.width,
    height: held.height,
  }
}

export function photosAfter(state: PhotosState, event: PhotoEvent): PhotosState {
  switch (event.type) {
    case 'chosen': {
      if (state.conversationId === null || event.keys.length === 0) return state
      const taken = event.keys.slice(0, roomLeft(state))
      return {
        ...state,
        photos: [...state.photos, ...taken.map(blank)],
        roomRefused: taken.length < event.keys.length,
      }
    }
    case 'shrunk':
      return change(state, event.key, ['preparing'], (photo) => ({
        ...photo,
        status: { kind: 'waiting' },
        blob: event.blob,
        width: event.width,
        height: event.height,
      }))
    case 'refused':
      return change(state, event.key, ['preparing'], (photo) => failed(photo, event.reason))
    case 'started':
      return change(state, event.key, ['waiting'], (photo) => ({
        ...photo,
        status: { kind: 'uploading', progress: 0 },
        holdUntil: null,
      }))
    case 'created':
      return change(state, event.key, ['uploading'], (photo) => ({
        ...photo,
        photoId: event.photoId,
        holdUntil: null,
      }))
    case 'progress':
      return change(state, event.key, ['uploading'], (photo) => ({
        ...photo,
        status: { kind: 'uploading', progress: percentOf(event.fraction) },
      }))
    case 'put_done':
      return change(state, event.key, ['uploading'], (photo) => ({
        ...photo,
        status: { kind: 'uploading', progress: 100 },
      }))
    case 'put_failed':
      return change(state, event.key, ['uploading'], (photo) =>
        // Storage's 403 is an address whose 10 minutes ran out on a slow line: one new address, once.
        event.status === 403 && photo.renewals === 0
          ? { ...photo, status: { kind: 'waiting' }, photoId: null, renewals: 1 }
          : failed(photo, putFailure(event.status))
      )
    case 'completed':
      return change(state, event.key, ['uploading'], (photo) =>
        settled(photo, event.status, event.rejection_reason, event.now)
      )
    case 'polled':
      return change(state, event.key, ['checking'], (photo) =>
        settled(photo, event.status, event.rejection_reason, photo.checkingSince ?? 0)
      )
    case 'poll_tick':
      return {
        ...state,
        photos: state.photos.map((photo) => {
          const open =
            photo.holdUntil !== null && event.now >= photo.holdUntil
              ? { ...photo, holdUntil: null }
              : photo
          const slow =
            open.status.kind === 'checking' &&
            open.checkingSince !== null &&
            event.now - open.checkingSince >= POLL_FOR_MS
          return slow ? failed(open, 'too_slow') : open
        }),
      }
    case 'refused_call': {
      const meaning = photoRefusal({ call: event.call, answer: event.answer, guest: event.guest })
      return change(state, event.key, [CALL_STATE[event.call]], (photo) =>
        meant(photo, event.call, meaning, event.now)
      )
    }
    case 'send_refused': {
      const named = new Set(event.indexes.map((index) => sendable(state)[index]?.key))
      return {
        ...state,
        photos: state.photos.map((photo) =>
          named.has(photo.key) ? failed(photo, 'unavailable') : photo
        ),
      }
    }
    case 'retry':
      return change(state, event.key, ['failed'], (photo) =>
        canRetry(photo)
          ? {
              ...photo,
              status: { kind: 'waiting' },
              photoId: null,
              checkingSince: null,
              pollErrors: 0,
              renewals: 0,
              holdUntil: null,
            }
          : photo
      )
    case 'remove':
      return {
        ...state,
        photos: state.photos.filter((photo) => photo.key !== event.key),
        roomRefused: false,
      }
    case 'sent': {
      const taken = new Set(event.photoIds)
      return {
        ...state,
        photos: state.photos.filter((photo) => photo.photoId === null || !taken.has(photo.photoId)),
        roomRefused: false,
      }
    }
    case 'conversation_changed': {
      if (event.conversationId === state.conversationId) return state
      const id = event.conversationId
      const held =
        id === null ? [] : (event.held ?? []).filter((photo) => photo.conversationId === id)
      return {
        conversationId: id,
        photos: held.slice(0, CHAT_PHOTO_LIMITS.perMessage).map(restored),
        roomRefused: false,
      }
    }
  }
}

// ---- one at a time, and a hold ------------------------------------------------------------------

/*
 * The seconds that a 429 still holds the photos' calls, whole and rounded up: the longest hold of
 * any photo, since the limits are the caller's and not a photo's. 0 when none does; `RateLimitNotice`
 * shows it under the strip.
 */
export function holdLeft(state: Pick<PhotosState, 'photos'>, now: number): number {
  const until = Math.max(0, ...state.photos.map((photo) => photo.holdUntil ?? 0))
  return secondsUntil(until, now)
}

/*
 * The photo whose turn it is: the first one in the order chosen that has not had it yet, and only
 * when it is made smaller already, no photo is being uploaded and no 429 holds the calls (docs/08
 * §3.1 "Uploads, one at a time"). A photo still being made smaller keeps the later ones behind it,
 * so they never go up out of order; one that is being checked, failed or ready does not. Null when
 * nobody may start.
 */
export function nextUp(state: Pick<PhotosState, 'photos'>, now: number): string | null {
  if (state.photos.some((photo) => photo.status.kind === 'uploading')) return null
  if (holdLeft(state, now) > 0) return null
  const first = state.photos.find(
    (photo) => photo.status.kind === 'preparing' || photo.status.kind === 'waiting'
  )
  return first !== undefined && first.status.kind === 'waiting' ? first.key : null
}

// ---- where photos can be added, and when Send may go ----------------------------------------------

/*
 * Whether "Add photos" is there (docs/08 §3.1 "Where photos can be added"): only while the
 * composer shows and its conversation exists. So it is not on a new chat, which has no conversation,
 * nor in a guest's steps, nor after a chat is dropped, nor under a note that takes the composer's
 * place. The seller's thread has a conversation whenever it is open. Absent, not disabled: a
 * disabled button cannot say why and takes no focus.
 */
export function canAttach(input: {
  conversationId: string | null
  step?: GuestStep
  note?: boolean
}): boolean {
  return (
    input.conversationId !== null &&
    (input.step ?? 'question') === 'question' &&
    input.note !== true
  )
}

/*
 * What stands between the person and Send (docs/08 §3.1 "Send"):
 * - `sending`: a send runs, so Send waits, and "Add photos" and every Remove are `aria-disabled`,
 *   so what goes is what shows;
 * - `fix_failed`: a photo was not added, which needs the person: "Remove the photos that weren't
 *   added, or try them again.";
 * - `wait_limit`: a photo waits behind a 429 and is attached and not ready. Ready photos are
 *   never sent without it, so the person waits or removes it;
 * - `wait_upload`: a photo is still on its way: "Wait for the photos to finish uploading.";
 * - `empty`: no text and no photo;
 * - `ok`: the text is not empty or a photo is attached, and every attached photo is ready.
 * The length of the text, which the composer rules apart, is not read here.
 */
export type SendGate = 'ok' | 'empty' | 'wait_upload' | 'wait_limit' | 'fix_failed' | 'sending'

export function sendGate(input: {
  text: string
  photos: Pick<PhotosState, 'photos'>
  sending: boolean
}): SendGate {
  if (input.sending) return 'sending'
  const { photos } = input.photos
  if (photos.some((photo) => photo.status.kind === 'failed')) return 'fix_failed'
  if (photos.some((photo) => photo.holdUntil !== null)) return 'wait_limit'
  if (photos.some((photo) => photo.status.kind !== 'ready')) return 'wait_upload'
  if (photos.length === 0 && messageLength(input.text) === 0) return 'empty'
  return 'ok'
}

/*
 * The `photo_ids` of a message, in the strip's order, for a send that `sendGate` allowed, when
 * every photo is ready. Empty when there are none, and the body then leaves the member out.
 */
export function sendPhotoIds(state: Pick<PhotosState, 'photos'>): string[] {
  return sendable(state).flatMap((photo) => (photo.photoId === null ? [] : [photo.photoId]))
}

// ---- what the launcher keeps, and the announcement -----------------------------------------------

/*
 * The photos to hand to the launcher when the window closes (docs/08 §3.1 "When the window
 * closes"): those that are ready, in order, with the conversation they are of. A photo still on its
 * way stops and is dropped, and the server deletes it after its time.
 */
export function readyForHold(state: PhotosState): HeldPhoto[] {
  const conversationId = state.conversationId
  if (conversationId === null) return []
  return state.photos.flatMap((photo) =>
    photo.status.kind === 'ready' && photo.photoId !== null && photo.blob !== null
      ? [
          {
            conversationId,
            photoId: photo.photoId,
            blob: photo.blob,
            width: photo.width,
            height: photo.height,
          },
        ]
      : []
  )
}

/*
 * Whether "Photos ready to send." is announced (docs/08 §3.1 "Announcements and focus"): the last
 * photo still on its way has just become ready, so that every photo is ready and one of those that
 * was not is among them. It is said once, never per percent; a photo that was removed, one that
 * failed beside a ready one, and a state that did not change say nothing.
 */
export function allReadyNow(before: PhotosState, after: PhotosState): boolean {
  const waiting = before.photos.filter(onItsWay)
  if (waiting.length === 0) return false
  if (after.photos.length === 0 || after.photos.some((photo) => photo.status.kind !== 'ready')) {
    return false
  }
  return waiting.some((photo) => after.photos.some((other) => other.key === photo.key))
}
