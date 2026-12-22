import type { PhotoProblem, PhotoStatusName } from '@shared/ui/chat_photos'
import { guestPress, type PressIo } from '@shared/ui/guest_chat'
import type {
  PhotoCalls,
  PhotoResult,
  PhotoState,
  PhotoUpload,
  PutPhoto,
} from '@shared/ui/photo_driver'
import { client } from '~/client'
import { apiCall, type ApiOutcome } from '~/lib/api'

/*
 * The calls of a chat photo's upload (docs/06 §13.8 "Photos"; openapi `createChatPhoto`,
 * `completeChatPhoto`, `getChatPhoto` and the shop's three; docs/09 §13.12 rule 15; chat part C5):
 * the customer's and the shop's, as one shape (`PhotoCalls` of `shared/ui/photo_driver.ts`), and the
 * PUT to storage. The photo driver calls them; what an answer means is `photoRefusal` of
 * `shared/ui/chat_photos.ts`.
 *
 * - Each goes through the typed client and `apiCall` (docs/09 §13.4) with its own timeout and
 *   `AbortSignal`, never through the window's `useApiMutation`, whose one call at a time would make a
 *   send or a read wait behind an upload.
 * - A guest's upload and finish go through `guestPress` as a `send` (rule 14): the 403 of a page
 *   left open makes one read and the call goes once more. The check is a read and goes as it is.
 * - The upload's body is the driver's `uploadBody`, exactly `{ mime: 'image/jpeg', bytes }`.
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
    // Known limit: the one read after a stale page's 403 cannot be aborted, so a photo removed
    // during it holds the queue until that read is over (at most its 15 s).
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
 * an `XMLHttpRequest` with exactly the answer's `headers` and its progress. It resolves with
 * storage's status, or 0 when nothing came back: a network failure, an address or a header that the
 * browser refuses, or `signal` aborted (Remove, a chat that changed, a window that closed, or the
 * driver's stop after `PUT_STALL_MS` without progress). The body is a `ShrunkBlob`, which only
 * `shrinkPhoto` makes, so no chosen file and no original ever goes up (docs/09 §13.12 rule 15).
 */
export const putPhoto: PutPhoto = (url, headers, blob, onProgress, signal) =>
  new Promise<number>((resolve) => {
    if (signal.aborted) {
      resolve(0)
      return
    }
    const request = new XMLHttpRequest()
    let settled = false
    const stop = () => request.abort()
    const settle = (status: number) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', stop)
      resolve(status)
    }
    try {
      request.open('PUT', url)
      for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value)
      // Every report is progress, for the stall; NaN when the browser cannot say how far.
      request.upload.onprogress = (event) =>
        onProgress(
          event.lengthComputable && event.total > 0 ? event.loaded / event.total : Number.NaN
        )
      request.onload = () => settle(request.status)
      request.onerror = () => settle(0)
      request.onabort = () => settle(0)
      request.ontimeout = () => settle(0)
      signal.addEventListener('abort', stop, { once: true })
      request.send(blob)
    } catch {
      settle(0)
    }
  })
