import type { CallContext } from '#modules/platform/ports/call_context'

/*
 * The `ObjectStorage` port (docs/03 §11.1, §11.5; ADR-0013), used by the
 * media module and the catalog's sitemap. Two buckets (03 §3.5): `private`
 * holds originals, reached only through presigned URLs and the worker, the
 * copies of chat photos (chat part C5) and the sitemap files, which the web
 * process reads; `public` holds the
 * derived WebP images served from the media domain. The adapter is bound in
 * the container (providers/ports_provider.ts), so tests swap in the
 * in-memory fake of tests/support/object_storage.ts without a code branch.
 * Every method refuses to run inside a transaction (T-ARCH-003). An
 * abstract class, because the container needs a runtime token.
 *
 * R1-S part 2d-i built the calls `createMediaUpload` and
 * `completeMediaUpload` need; part 2d-ii adds the worker's bounded,
 * conditional `read` and its `put` (`media.process_upload`, 03 §7.5). Chat
 * part C5 lets the condition be `null`, for an object that only we write.
 */
export type StorageBucket = 'private' | 'public'

export type PresignedUpload = {
  url: string
  // The headers the browser must send with its PUT; the signature binds them.
  headers: Record<string, string>
  // When the URL stops working: the signing time plus the lifetime.
  expiresAt: Date
}

export type StoredObject = {
  bytes: number
  // As stored with the object; null when the store kept none.
  contentType: string | null
  // As the store returns it, quotes included, so a later `If-Match` can send it back.
  etag: string
}

/*
 * What a bounded read found (07 TM-15): the bytes, of exactly the object
 * whose ETag was given when one was; or that there is no object, that it has
 * another ETag than the one given (412: it changed after it was checked), or
 * that it is larger than the limit, by its `Content-Length` or by the bytes
 * actually sent, in which case the read stopped at the limit plus one byte.
 */
export type ReadObject =
  | { outcome: 'read'; body: Buffer; contentType: string | null; etag: string }
  | { outcome: 'missing' }
  | { outcome: 'changed' }
  | { outcome: 'too_large' }

export abstract class ObjectStorage {
  /*
   * A URL the browser PUTs one object to, valid `expiresInSeconds`, with its
   * `Content-Type` bound into the signature. Signing is local, not a
   * network call (03 §7.5).
   */
  abstract presignUpload(
    bucket: StorageBucket,
    key: string,
    options: { contentType: string; expiresInSeconds: number },
    ctx: CallContext
  ): Promise<PresignedUpload>

  // The object's size, type and ETag, or null when there is no object at `key`.
  abstract head(bucket: StorageBucket, key: string, ctx: CallContext): Promise<StoredObject | null>

  // Deletes the object at `key`; deleting a missing object is not an error.
  abstract delete(bucket: StorageBucket, key: string, ctx: CallContext): Promise<void>

  /*
   * Reads the object at `key` into memory, never more than `maxBytes`. With an
   * `ifMatch` ETag, only if the object's ETag is still that (the worker's read,
   * 03 §7.5): give it for every object a browser can write. `null` is "no
   * condition", written out so that it is never left off by accident: the
   * object is read whatever its ETag, for a key that only we write (a chat
   * photo's copy).
   */
  abstract read(
    bucket: StorageBucket,
    key: string,
    options: { ifMatch: string | null; maxBytes: number },
    ctx: CallContext
  ): Promise<ReadObject>

  // Writes `body` to `key` with its type and, for public objects, its cache policy.
  abstract put(
    bucket: StorageBucket,
    key: string,
    body: Buffer,
    options: { contentType: string; cacheControl?: string },
    ctx: CallContext
  ): Promise<void>
}
