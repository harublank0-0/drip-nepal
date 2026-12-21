import {
  PUT_STALL_MS,
  type PhotoAnswer,
  type PhotoProblem,
  type PhotoStatusName,
} from '@shared/ui/chat_photos'
import { guestPress, type PressIo } from '@shared/ui/guest_chat'
import { SHRINK_TYPE, type ShrunkBlob } from '@shared/ui/photo_shrink'
import { client } from '~/client'
import { apiCall, type ApiOutcome } from '~/lib/api'

/*
 * The calls of a chat photo's upload (docs/06 §13.8 "Photos"; openapi `createChatPhoto`,
 * `completeChatPhoto`, `getChatPhoto` and the shop's three; docs/09 §13.12 rule 15; chat part C5):
 * the customer's and the shop's, as one shape, and the PUT to storage. `useChatPhotos` calls them;
 * what an answer means is `photoRefusal` of `shared/ui/chat_photos.ts`.
 *
 * - Each goes through the typed client and `apiCall` (docs/09 §13.4) with its own timeout and
 *   `AbortSignal`, never through the window's `useApiMutation`, whose one call at a time would make a
 *   send or a read wait behind an upload.
 * - A guest's upload and finish go through `guestPress` as a `send` (rule 14): the 403 of a page
 *   left open makes one read and the call goes once more. The check is a read and goes as it is.
 * - The upload's body is exactly `{ mime: 'image/jpeg', bytes }`: the photo was drawn again as a
 *   JPEG on the device, and its size is what goes up.
 * - The answers of the upload and the finish are sent by their controllers through `response`, so
 *   the typed client cannot infer them; they are read here member by member, as openapi
 *   `ChatPhotoUploadResponse` and `ChatPhotoStateResponse` have them, and an answer of another shape
 *   counts as a failure of the server.
 *
 * The presigned address an upload answers serves the one PUT that follows it and is kept nowhere:
 * it goes back to the caller of `create`, which hands it to `putPhoto` and drops it (rule 15).
 */
const WRITE_TIMEOUT_MS = 30_000
const READ_TIMEOUT_MS = 15_000
// How often a PUT is looked at for a stall; the stall itself is `PUT_STALL_MS` (A-76).
const STALL_CHECK_MS = 5000

// The body of `createChatPhoto` and `createShopChatPhoto`.
export type UploadBody = { mime: typeof SHRINK_TYPE; bytes: number }

export function uploadBody(blob: ShrunkBlob): UploadBody {
  return { mime: SHRINK_TYPE, bytes: blob.size }
}

// What an upload answers: the photo's ID, and the address and headers of its one PUT.
export type PhotoUpload = { photoId: string; putUrl: string; headers: Record<string, string> }

// What a finish and a check answer.
export type PhotoState = { status: PhotoStatusName; rejection_reason: string | null }

export type PhotoResult<T> = { ok: true; data: T } | { ok: false; answer: PhotoAnswer }

export type PhotoCalls = {
  // A guest's calls: a 401 and a 404 then drop the chat (`photoRefusal`).
  guest: boolean
  create: (body: UploadBody, signal: AbortSignal) => Promise<PhotoResult<PhotoUpload>>
  complete: (photoId: string, signal: AbortSignal) => Promise<PhotoResult<PhotoState>>
  get: (photoId: string, signal: AbortSignal) => Promise<PhotoResult<PhotoState>>
}

// An answer whose shape is not the contract's is the server's failure, as a 500 would be.
const MALFORMED: PhotoProblem = { code: 'INTERNAL', status: 500 }

const STATUSES: readonly PhotoStatusName[] = [
  'pending_upload',
  'processing',
  'ready',
  'rejected',
  'deleted',
]

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

function uploadOf(answer: unknown): PhotoUpload | null {
  const data = isRecord(answer) ? answer.data : null
  if (!isRecord(data) || typeof data.photo_id !== 'string' || typeof data.upload_url !== 'string') {
    return null
  }
  if (!isRecord(data.headers)) return null
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(data.headers)) {
    if (typeof value === 'string') headers[name] = value
  }
  return { photoId: data.photo_id, putUrl: data.upload_url, headers }
}

function stateOf(answer: unknown): PhotoState | null {
  const data = isRecord(answer) ? answer.data : null
  if (!isRecord(data)) return null
  const status = STATUSES.find((name) => name === data.status)
  if (status === undefined) return null
  const reason = typeof data.rejection_reason === 'string' ? data.rejection_reason : null
  return { status, rejection_reason: reason }
}

function resultOf<T>(
  outcome: ApiOutcome<unknown>,
  read: (answer: unknown) => T | null
): PhotoResult<T> {
  if (!outcome.ok) return { ok: false, answer: 'problem' in outcome ? outcome.problem : 'offline' }
  const data = read(outcome.data)
  return data === null ? { ok: false, answer: MALFORMED } : { ok: true, data }
}

// The customer's calls for one conversation; `guestIo` is a guest window's, null for a signed-in one.
export function customerPhotoCalls(conversationId: string, guestIo: PressIo | null): PhotoCalls {
  // A guest's write is a press: one read after a stale page's 403, then once more. The press
  // stops with the photo's own call as well as with the window.
  const pressed = <T>(send: () => Promise<T>, signal: AbortSignal): (() => Promise<T>) => {
    if (guestIo === null) return send
    const io: PressIo = { ...guestIo, stopped: () => signal.aborted || guestIo.stopped() }
    return guestPress({ call: 'send', send, io }).run
  }
  return {
    guest: guestIo !== null,
    create: async (body, signal) =>
      resultOf(
        await apiCall(
          pressed(
            () =>
              client.request('createChatPhoto', {
                params: { conversationId },
                body,
                signal,
                timeout: WRITE_TIMEOUT_MS,
              }),
            signal
          )
        ),
        uploadOf
      ),
    complete: async (photoId, signal) =>
      resultOf(
        await apiCall(
          pressed(
            () =>
              client.request('completeChatPhoto', {
                params: { conversationId, photoId },
                signal,
                timeout: WRITE_TIMEOUT_MS,
              }),
            signal
          )
        ),
        stateOf
      ),
    get: async (photoId, signal) =>
      resultOf(
        await apiCall(() =>
          client.request('getChatPhoto', {
            params: { conversationId, photoId },
            signal,
            timeout: READ_TIMEOUT_MS,
          })
        ),
        stateOf
      ),
  }
}

// The shop's calls for one of its conversations, on the seller's Messages page.
export function shopPhotoCalls(shopSlug: string, conversationId: string): PhotoCalls {
  return {
    guest: false,
    create: async (body, signal) =>
      resultOf(
        await apiCall(() =>
          client.request('createShopChatPhoto', {
            params: { shopSlug, conversationId },
            body,
            signal,
            timeout: WRITE_TIMEOUT_MS,
          })
        ),
        uploadOf
      ),
    complete: async (photoId, signal) =>
      resultOf(
        await apiCall(() =>
          client.request('completeShopChatPhoto', {
            params: { shopSlug, conversationId, photoId },
            signal,
            timeout: WRITE_TIMEOUT_MS,
          })
        ),
        stateOf
      ),
    get: async (photoId, signal) =>
      resultOf(
        await apiCall(() =>
          client.request('getShopChatPhoto', {
            params: { shopSlug, conversationId, photoId },
            signal,
            timeout: READ_TIMEOUT_MS,
          })
        ),
        stateOf
      ),
  }
}

/*
 * The PUT of a photo made smaller to its presigned address, as `ImageUploader`'s `putFile` does it:
 * an `XMLHttpRequest` with exactly the answer's `headers`, its progress, and a stop after
 * `PUT_STALL_MS` without progress. It resolves with storage's status, or 0 when nothing came back:
 * a network failure, a stall, or `signal` aborted (Remove, a chat that changed, a window that
 * closed). The body is a `ShrunkBlob`, which only `shrinkPhoto` makes, so no chosen file and no
 * original ever goes up (docs/09 §13.12 rule 15).
 */
export function putPhoto(
  url: string,
  headers: Readonly<Record<string, string>>,
  blob: ShrunkBlob,
  onProgress: (fraction: number) => void,
  signal: AbortSignal
): Promise<number> {
  return new Promise<number>((resolve) => {
    if (signal.aborted) {
      resolve(0)
      return
    }
    const request = new XMLHttpRequest()
    let lastProgress = Date.now()
    let settled = false
    const stop = () => request.abort()
    const stall = window.setInterval(() => {
      if (Date.now() - lastProgress >= PUT_STALL_MS) request.abort()
    }, STALL_CHECK_MS)
    const settle = (status: number) => {
      if (settled) return
      settled = true
      window.clearInterval(stall)
      signal.removeEventListener('abort', stop)
      resolve(status)
    }
    signal.addEventListener('abort', stop, { once: true })
    request.open('PUT', url)
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value)
    request.upload.onprogress = (event) => {
      lastProgress = Date.now()
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total)
    }
    request.onload = () => settle(request.status)
    request.onerror = () => settle(0)
    request.onabort = () => settle(0)
    request.ontimeout = () => settle(0)
    request.send(blob)
  })
}
