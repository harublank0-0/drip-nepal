import { randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { test } from '@japa/runner'
import type { Group } from '@japa/runner/core'
import db from '@adonisjs/lucid/services/db'
import transmit from '@adonisjs/transmit/services/main'
import sharp from 'sharp'
import { ProviderUnavailableError } from '#exceptions/provider_errors'
import { chatCopyKey, chatUploadKey } from '#modules/media/domain/media_keys'
import { processUpload } from '#modules/media/jobs/process_upload'
import { chatTokenHash, newChatToken } from '#modules/messaging/queries'
import { clientNetwork, rateLimiter, rateLimitKey } from '#modules/platform/rate_limits'
import {
  callWith,
  chatCookies,
  chatGuest,
  chatVisitor,
  cookieValue,
  forgetChatGuests,
  guestChat,
  pointsOf,
  verifiedVisitor,
  withChatCookie,
} from '#tests/support/chat_guests'
import { call, customer, forgetMade, setSetting, visitor } from '#tests/support/checkout'
import { send, signIn, statusOf } from '#tests/support/courier_http'
import { forgetKeys } from '#tests/support/identity'
import { queued, useJobBoss } from '#tests/support/jobs'
import { activeShop } from '#tests/support/listings'
import { fakeObjectStorage, type MemoryObjectStorage } from '#tests/support/object_storage'
import {
  accountChat,
  conversationPhotoValues,
  insertChatImage,
  insertUser,
} from '#tests/support/schema_rows'
import { addMember, createOwnerShop, setShopStatus } from '#tests/support/shops'
import { readyAsset } from '#tests/support/storefront_products'

/*
 * The upload of a chat photo over HTTP (docs/06 §13.8 "Photos" and its "Order of checks on an
 * upload"; 04a §7.13, §14.10; 07 §4.4, §4.6, TM-15, TM-16; 01 AC-FR-SHOP-015-3; chat part C5,
 * proposed): `createChatPhoto`, `getChatPhoto` and `completeChatPhoto` for the customer's side (an
 * account, a guest, a guest through an emailed link) and `createShopChatPhoto`, `getShopChatPhoto`
 * and `completeShopChatPhoto` for a member of the shop. The two finishes at once are
 * tests/concurrency/messaging/chat_photos.spec.ts, the photos in messages are chat part C5's later
 * parts.
 *
 * The four callers share the tests that say "the same for each": a `Caller` is one of them with a
 * conversation it reaches, and the tests send exactly what a browser would, to the fake object
 * store of tests/support/object_storage.ts, with the real worker for the end of the way.
 *
 * - T-SHOP-021, the whole way for each caller: create (201, the presigned PUT of 10 minutes that
 *   binds the type and targets `chat-uploads/`, `Location` naming the state read, the two rows and
 *   the 24 hours of `delete_after`), the state `pending_upload`, a finish before the PUT (409
 *   `upload_missing`, nothing changed), the PUT, the finish (202 `processing` and one job), the
 *   worker, and the state `ready`; a guest's two writes renew the `dn_chat` cookie and the read does
 *   not; the conversation's row, the signals and the audit rows are as they were. A file that is
 *   empty, too big or of another type is `rejected` at once (200) and deleted; a `HEAD` that fails
 *   is 503. The three types and 10 MB are the most.
 * - T-SHOP-021, the refusals in the order of 06 §13.8, each with nothing written: the switch (503
 *   "Chat is paused.", no `Retry-After`, before the query, the body and the conversation), the query
 *   (400), the body (422, with every member the operation does not take, T-SEC-003), the
 *   conversation in the caller's scope (404, the body of an unknown ID, no point of `chat_photo`),
 *   the shop `active` (403 `SHOP_NOT_ACTIVE` without its status, before the limits), the two limits
 *   (429), a store that cannot sign (503, the point stays taken). The finish checks the switch before
 *   it looks the photo up (ruling P7), asks nothing of the shop's status, and the state read asks
 *   neither.
 * - T-SHOP-021, the limits: one upload more in an hour than a side may start is 429 while the other
 *   side of the chat still may; one more of a guest browser over two chats; two browsers of one chat
 *   share the chat's count; the shop takes no point of `media_upload`.
 * - T-SHOP-021 with T-SEC-001, T-SEC-006 and T-SEC-046, scope: another conversation's photo, the
 *   other side's, a chat the caller does not reach, a product image's ID and an unknown one are one
 *   404 on the finish and on the state read, and change nothing. An upload takes no chat over
 *   (ruling P5), also for a guest that reaches one through a verified email or a link.
 * - T-SEC-046, the caller: neither a user nor a known browser is 401 before the switch and sets no
 *   cookie; a known browser takes a point of `chat_guest` a call, a stranger one of `chat_guest_ip`;
 *   a signed-in user takes `api_user` and no guest point.
 * - T-SHOP-021 for the shop: `shop.messages.reply` (403 `FORBIDDEN` for a catalog editor and a
 *   viewer, before everything else), `messages_reply` for the writes and `messages_view` for the
 *   state read, the switch after them, and the member's ID in no answer.
 *
 * The limiter store commits on its own connection, so each test deletes the keys it made
 * (`forgetMade`, `forgetChatGuests`, and the `chat_photo` keys of its conversations; docs/10 §3.3).
 */

type Reply = Awaited<ReturnType<typeof send>>
type Side = 'customer' | 'shop'
type Chat = { id: string; shopId: string }
type Paths = {
  create: string
  state: (photoId: string) => string
  finish: (photoId: string) => string
}

// One of the four callers, with a conversation it reaches and how it calls.
type Caller = {
  side: Side
  shopId: string
  conversationId: string
  // The user stored as the uploader: the signed-in customer or the member; null for a guest.
  uploader: string | null
  // The `dn_chat` token of a guest.
  token: string | null
  paths: (conversationId: string) => Paths
  request: (method: string, path: string, body?: unknown) => Promise<Reply>
  // Another conversation that the caller reaches.
  second: () => Promise<Chat>
}

type Maker = { name: string; make: () => Promise<Caller> }

// The conversations of the tests, whose `chat_photo` keys the teardown deletes.
const chatsMade: string[] = []

async function forgetPhotoLimits() {
  for (const id of chatsMade.splice(0)) {
    await forgetKeys('chat_photo', id, 'customer')
    await forgetKeys('chat_photo', id, 'shop')
  }
}

const customerPaths = (conversationId: string): Paths => ({
  create: `/api/v1/conversations/${conversationId}/photos`,
  state: (photoId) => `/api/v1/conversations/${conversationId}/photos/${photoId}`,
  finish: (photoId) => `/api/v1/conversations/${conversationId}/photos/${photoId}/complete`,
})

const shopPaths =
  (slug: string) =>
  (conversationId: string): Paths => {
    const base = `/api/v1/seller/shops/${slug}/conversations/${conversationId}/photos`
    return {
      create: base,
      state: (photoId) => `${base}/${photoId}`,
      finish: (photoId) => `${base}/${photoId}/complete`,
    }
  }

// A conversation of a new account with `shopId`, in the cleanup list.
async function accountChatOf(shopId: string): Promise<Chat> {
  const chat = await accountChat(shopId, await insertUser())
  chatsMade.push(chat.id)
  return { id: chat.id, shopId }
}

// A guest's conversation started by another browser, which `visitorId` reaches through an email's link.
async function openedChat(visitorId: string, shopId: string): Promise<Chat> {
  const starter = await chatVisitor()
  const chat = await guestChat(shopId, { started_visitor_id: starter.id })
  chatsMade.push(chat.id)
  await db.table('chat_visitor_openings').insert({
    visitor_id: visitorId,
    conversation_id: chat.id,
    expires_at: db.raw(`now() + interval '1 day'`),
  })
  return { id: chat.id, shopId }
}

// A signed-in customer with a conversation of their own.
async function accountCaller(): Promise<Caller> {
  const shop = await activeShop()
  const { user, client } = await customer()
  const chat = await accountChat(shop.id, user.id)
  chatsMade.push(chat.id)
  return {
    side: 'customer',
    shopId: shop.id,
    conversationId: chat.id,
    uploader: user.id,
    token: null,
    paths: customerPaths,
    request: (method, path, body) => call(client, method, path, body),
    second: async () => {
      const other = await activeShop()
      const next = await accountChat(other.id, user.id)
      chatsMade.push(next.id)
      return { id: next.id, shopId: other.id }
    },
  }
}

// A guest browser with a conversation that it started.
async function guestCaller(): Promise<Caller> {
  const shop = await activeShop()
  const g = await chatGuest()
  const chat = await guestChat(shop.id, { started_visitor_id: g.id })
  chatsMade.push(chat.id)
  return {
    side: 'customer',
    shopId: shop.id,
    conversationId: chat.id,
    uploader: null,
    token: g.token,
    paths: customerPaths,
    request: (method, path, body) => callWith(g.client, g.token, method, path, body),
    second: async () => {
      const other = await activeShop()
      const next = await guestChat(other.id, { started_visitor_id: g.id })
      chatsMade.push(next.id)
      return { id: next.id, shopId: other.id }
    },
  }
}

// A guest browser that reaches, through the link of an email, a conversation another browser started.
async function linkCaller(): Promise<Caller> {
  const shop = await activeShop()
  const g = await chatGuest()
  const chat = await openedChat(g.id, shop.id)
  return {
    side: 'customer',
    shopId: shop.id,
    conversationId: chat.id,
    uploader: null,
    token: g.token,
    paths: customerPaths,
    request: (method, path, body) => callWith(g.client, g.token, method, path, body),
    second: async () => openedChat(g.id, await activeShopId()),
  }
}

// A manager of a shop, who answers its conversation.
async function memberCaller(): Promise<Caller> {
  const made = await createOwnerShop()
  const userId = await addMember(made.shopId, 'manager')
  const browser = await signIn(userId)
  const chat = await accountChatOf(made.shopId)
  return {
    side: 'shop',
    shopId: made.shopId,
    conversationId: chat.id,
    uploader: userId,
    token: null,
    paths: shopPaths(made.slug),
    request: (method, path, body) => send(browser, method, path, body),
    second: () => accountChatOf(made.shopId),
  }
}

const CALLERS: Maker[] = [
  { name: 'an account', make: accountCaller },
  { name: 'a guest', make: guestCaller },
  { name: 'a guest through an emailed link', make: linkCaller },
  { name: 'a shop member', make: memberCaller },
]
const CUSTOMERS = CALLERS.slice(0, 3)

const photoBody = (values: Record<string, unknown> = {}) => ({
  mime: 'image/jpeg',
  bytes: 2048,
  ...values,
})

const create = (
  caller: Caller,
  body: unknown = photoBody(),
  conversationId = caller.conversationId,
  query = ''
) => caller.request('POST', `${caller.paths(conversationId).create}${query}`, body)

const stateOf = (
  caller: Caller,
  photoId: string,
  conversationId = caller.conversationId,
  query = ''
) => caller.request('GET', `${caller.paths(conversationId).state(photoId)}${query}`)

const finish = (
  caller: Caller,
  photoId: string,
  body: unknown = {},
  conversationId = caller.conversationId,
  query = ''
) => caller.request('POST', `${caller.paths(conversationId).finish(photoId)}${query}`, body)

// The three operations of a caller on one photo, as `[label, method, path, body]`.
function threeOperations(paths: Paths, photoId: string) {
  return [
    ['create', 'POST', paths.create, photoBody()],
    ['state', 'GET', paths.state(photoId), undefined],
    ['finish', 'POST', paths.finish(photoId), {}],
  ] as const
}

type Signal = { channel: string; payload: unknown }

// The chat signals Transmit broadcasts from now on; call `stop` in a `finally`.
function listen() {
  const seen: Signal[] = []
  const stop = transmit.on('broadcast', (message) => {
    if (message.channel.startsWith('chat/')) seen.push(message)
  })
  return { seen, stop }
}

// The [field, code] pairs of a problem's `errors`.
const fields = (body: { errors?: { field: string | null; code: string }[] }) =>
  (body.errors ?? []).map((item) => [item.field, item.code])

// A problem body without its `request_id`, which differs per request.
const withoutRequestId = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([member]) => member !== 'request_id'))

const conversationRow = (id: string) => db.from('conversations').where('id', id).firstOrFail()
const assetRow = (id: string) => db.from('media_assets').where('id', id).firstOrFail()
const photoRow = (id: string) =>
  db.from('conversation_photos').where('media_asset_id', id).firstOrFail()

// One member of a row, read where the test needs it (lint: no member access on an await expression).
async function assetStatus(id: string) {
  const row = await assetRow(id)
  return row.status as string
}
async function originalKeyOf(id: string) {
  const row = await assetRow(id)
  return row.original_key as string
}
async function messageOfPhoto(id: string) {
  const row = await photoRow(id)
  return row.message_id as string | null
}
async function sideOfPhoto(id: string) {
  const row = await photoRow(id)
  return row.side as string
}
// A guest's `last_seen_at` as text, so that the microseconds count; null for a caller with no browser.
async function lastSeenOf(token: string | null) {
  const hash = chatTokenHash(token)
  if (!hash) return null
  const rows = await db
    .from('chat_visitors')
    .where('token_hash', hash)
    .select(db.raw('last_seen_at::text AS seen'))
  return rows[0].seen as string
}
// Makes the guest's `last_seen_at` two days old, as of the test's transaction.
async function ageBrowser(token: string | null) {
  const hash = chatTokenHash(token)
  if (!hash) return
  await db
    .from('chat_visitors')
    .where('token_hash', hash)
    .update({ last_seen_at: db.raw(`now() - interval '2 days'`) })
}
async function activeShopId() {
  const shop = await activeShop()
  return shop.id
}

async function auditCount() {
  const rows = await db.from('audit_logs').count('* as n')
  return Number(rows[0].n)
}

// What a shop's chat photos hold, and how many URLs were signed: what a refusal must leave as it is.
async function written(shopId: string, storage: MemoryObjectStorage) {
  const count = async (table: string) => {
    const rows = await db.from(table).where('shop_id', shopId).count('* as n')
    return Number(rows[0].n)
  }
  return {
    assets: await count('media_assets'),
    photos: await count('conversation_photos'),
    messages: await count('conversation_messages'),
    signed: storage.presigned.length,
  }
}

async function jobsFor(photoId: string) {
  const jobs = await queued<{ media_asset_id: string; request_id: string | null }>(
    'media.process_upload'
  )
  return jobs.filter((job) => job.data.media_asset_id === photoId)
}

const keyOf = (shopId: string, photoId: string) => chatUploadKey(shopId, photoId)

// An upload that `caller` started and, unless `put` is false, whose file the browser has PUT.
async function startedPhoto(caller: Caller, storage: MemoryObjectStorage, put = true) {
  const created = await create(caller)
  if (created.status !== 201) throw new Error(`createChatPhoto answered ${created.status}`)
  const id = created.body.data.photo_id as string
  if (put) storage.upload('private', keyOf(caller.shopId, id), 2048, 'image/jpeg')
  return id
}

// A photo of `chat`'s `side`, written straight into the tables, with its file in the store.
async function storedPhoto(storage: MemoryObjectStorage, chat: Chat, side: Side) {
  const id = randomUUID()
  await insertChatImage(chat.shopId, { id, original_key: keyOf(chat.shopId, id) })
  await db.table('conversation_photos').insert(conversationPhotoValues(chat, id, { side }))
  storage.upload('private', keyOf(chat.shopId, id), 2048, 'image/jpeg')
  return id
}

// A JPEG that the worker can read.
const jpeg = () =>
  sharp({ create: { width: 800, height: 600, channels: 3, background: '#4a7' } })
    .jpeg()
    .toBuffer()

type World = { storage: MemoryObjectStorage; image: Buffer }

// A job queue, a fake object store, the chat switched on, a picture, and the keys deleted after each test.
function useWorld(group: Group): World {
  const world = {} as World
  group.setup(async () => {
    await useJobBoss()
    world.image = await jpeg()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
    const made = fakeObjectStorage()
    world.storage = made.fake
    return () => made.restore()
  })
  group.each.teardown(async () => {
    await forgetMade()
    await forgetChatGuests()
    await forgetPhotoLimits()
  })
  return world
}

test.group('T-SHOP-021 chat photo upload: the whole way', (group) => {
  const w = useWorld(group)

  test(
    'T-SHOP-021 {name}: create, the PUT, complete and get end ready, and nothing else is written'
  )
    .with(CALLERS)
    .run(async ({ assert }, { make }) => {
      const c = await make()
      const guest = c.token !== null
      const before = await conversationRow(c.conversationId)
      const audits = await auditCount()
      const startedAt = Date.now()
      const { seen, stop } = listen()
      // Ages the guest's browser, makes the call, and says whether `last_seen_at` moved: it does, once a
      // day, with a write that succeeds, and with no read and no refused write.
      const movedBy = async (request: () => Promise<Reply>) => {
        await ageBrowser(c.token)
        const stale = await lastSeenOf(c.token)
        const response = await request()
        return { response, moved: (await lastSeenOf(c.token)) !== stale }
      }
      try {
        const { response: created, moved: createMoved } = await movedBy(() =>
          create(c, photoBody({ bytes: w.image.length }))
        )
        assert.equal(created.status, 201, created.text)
        assert.equal(createMoved, guest, 'only a guest has a browser to mark as seen')
        assert.deepEqual(Object.keys(created.body), ['data'])
        assert.deepEqual(Object.keys(created.body.data).sort(), [
          'expires_at',
          'headers',
          'photo_id',
          'upload_url',
        ])
        const photoId = created.body.data.photo_id as string
        const key = `chat-uploads/${c.shopId}/${photoId}`
        assert.equal(created.headers.get('location'), c.paths(c.conversationId).state(photoId))
        assert.deepEqual(w.storage.presigned, [
          { bucket: 'private', key, contentType: 'image/jpeg', expiresInSeconds: 600 },
        ])
        assert.equal(
          created.body.data.upload_url,
          `https://storage.test/private/${key}?X-Amz-Expires=600`
        )
        assert.deepEqual(created.body.data.headers, { 'Content-Type': 'image/jpeg' })
        const expires = Date.parse(created.body.data.expires_at)
        assert.isAtLeast(expires, startedAt + 599_000)
        assert.isAtMost(expires, Date.now() + 600_000)
        // A guest's write renews the cookie with the same token, a signed-in caller's sets none.
        const renewed = chatCookies(created)
        assert.lengthOf(renewed, guest ? 1 : 0)
        if (guest) assert.equal(cookieValue(renewed[0]), c.token)

        const asset = await assetRow(photoId)
        assert.deepInclude(asset, {
          shop_id: c.shopId,
          kind: 'chat_image',
          status: 'pending_upload',
          mime: 'image/jpeg',
          bytes: w.image.length,
          original_key: key,
          uploaded_by: c.uploader,
        })
        assert.equal(
          asset.delete_after.getTime() - asset.created_at.getTime(),
          24 * 3600 * 1000,
          'a day to be sent'
        )
        assert.deepInclude(await photoRow(photoId), {
          conversation_id: c.conversationId,
          shop_id: c.shopId,
          side: c.side,
          message_id: null,
          position: null,
        })
        assert.equal(await pointsOf('chat_photo', c.conversationId, c.side), 1)

        const { response: pending, moved: readMoved } = await movedBy(() => stateOf(c, photoId))
        assert.equal(pending.status, 200, pending.text)
        assert.isFalse(readMoved, 'a read does not mark the browser as seen')
        assert.deepEqual(pending.body, {
          data: { id: photoId, status: 'pending_upload', rejection_reason: null },
        })
        assert.equal(pending.headers.get('cache-control'), 'private, no-store')
        assert.lengthOf(chatCookies(pending), 0, 'a read renews nothing')

        // No file yet: 409, nothing changed, and a refused write renews nothing.
        const { response: early, moved: refusedMoved } = await movedBy(() => finish(c, photoId))
        assert.equal(early.status, 409, early.text)
        assert.isFalse(refusedMoved, 'a refused write does not either')
        assert.equal(early.body.code, 'CONFLICT')
        assert.deepEqual(fields(early.body), [[null, 'upload_missing']])
        assert.lengthOf(chatCookies(early), 0)
        assert.equal(await assetStatus(photoId), 'pending_upload')
        assert.lengthOf(await jobsFor(photoId), 0)

        // The browser's PUT, then the finish.
        w.storage.upload('private', key, w.image, 'image/jpeg')
        const { response: finished, moved: finishMoved } = await movedBy(() => finish(c, photoId))
        assert.equal(finished.status, 202, finished.text)
        assert.equal(finishMoved, guest, 'the finish marks a guest’s browser as seen')
        assert.deepEqual(finished.body, {
          data: { id: photoId, status: 'processing', rejection_reason: null },
        })
        assert.lengthOf(chatCookies(finished), guest ? 1 : 0)
        assert.deepInclude(await assetRow(photoId), {
          status: 'processing',
          upload_bytes: w.image.length,
        })
        const jobs = await jobsFor(photoId)
        assert.lengthOf(jobs, 1)
        assert.equal(jobs[0].data.request_id, finished.headers.get('x-request-id'))
        const processing = await stateOf(c, photoId)
        assert.equal(processing.body.data.status, 'processing')

        // The worker's turn, with the real codec.
        await processUpload({ media_asset_id: photoId, request_id: null, causation_id: null })
        const ready = await stateOf(c, photoId)
        assert.equal(ready.status, 200, ready.text)
        assert.deepEqual(ready.body, {
          data: { id: photoId, status: 'ready', rejection_reason: null },
        })
        assert.equal(await originalKeyOf(photoId), chatCopyKey(c.shopId, photoId, 'full'))

        // A second finish is refused, and the photo is still no part of any message.
        const again = await finish(c, photoId)
        assert.equal(again.status, 409, again.text)
        assert.equal(again.body.code, 'INVALID_STATE_TRANSITION')
        assert.equal(again.body.current_status, 'ready')
        assert.isNull(await messageOfPhoto(photoId))

        // An upload takes nobody's chat over, moves none of its columns, and sends and audits nothing.
        assert.deepEqual(await conversationRow(c.conversationId), before)
        await nextTurn()
        assert.lengthOf(seen, 0)
        assert.equal(await auditCount(), audits)
      } finally {
        stop()
      }
    })

  test('T-SHOP-021 the signature binds each of the three types, and 10 MB is the most')
    .with([{ mime: 'image/jpeg' }, { mime: 'image/png' }, { mime: 'image/webp' }])
    .run(async ({ assert }, { mime }) => {
      const c = await accountCaller()
      const created = await create(c, photoBody({ mime, bytes: 10_485_760 }))
      assert.equal(created.status, 201, created.text)
      const id = created.body.data.photo_id as string
      assert.deepEqual(w.storage.presigned, [
        {
          bucket: 'private',
          key: `chat-uploads/${c.shopId}/${id}`,
          contentType: mime,
          expiresInSeconds: 600,
        },
      ])
      assert.deepEqual(created.body.data.headers, { 'Content-Type': mime })
      assert.deepInclude(await assetRow(id), { mime, bytes: 10_485_760 })
    })

  test(
    'T-SHOP-021 T-MED-008 {name}: a file that is empty, too big or of another type is rejected at once with its reason, and deleted'
  )
    .with(CALLERS)
    .run(async ({ assert }, { make }) => {
      const c = await make()
      const cases: [{ bytes: number; contentType: string }, string][] = [
        [{ bytes: 0, contentType: 'image/jpeg' }, 'The file is empty.'],
        [{ bytes: 10_485_761, contentType: 'image/jpeg' }, 'The file is larger than 10 MB.'],
        [
          { bytes: 2048, contentType: 'image/png' },
          'The file type does not match the type declared.',
        ],
      ]
      for (const [object, reason] of cases) {
        const id = await startedPhoto(c, w.storage, false)
        const key = keyOf(c.shopId, id)
        w.storage.upload('private', key, object.bytes, object.contentType)
        const response = await finish(c, id)
        assert.equal(response.status, 200, `${reason}: ${response.text}`)
        assert.deepEqual(response.body, {
          data: { id, status: 'rejected', rejection_reason: reason },
        })
        assert.deepInclude(await assetRow(id), { status: 'rejected', rejection_reason: reason })
        assert.isFalse(w.storage.has('private', key), `${reason}: the file is deleted`)
        assert.lengthOf(await jobsFor(id), 0, reason)
        const read = await stateOf(c, id)
        assert.deepEqual(read.body, { data: { id, status: 'rejected', rejection_reason: reason } })
        const again = await finish(c, id)
        assert.equal(again.status, 409, again.text)
        assert.equal(again.body.code, 'INVALID_STATE_TRANSITION', reason)
      }
    })

  test(
    'T-SHOP-021 {name}: a HEAD that fails is 503 and changes nothing, and the finish may be tried again'
  )
    .with(CALLERS)
    .run(async ({ assert }, { make }) => {
      const c = await make()
      const id = await startedPhoto(c, w.storage)
      w.storage.failNextOn('head', new ProviderUnavailableError('s3', 'head'))
      const failed = await finish(c, id)
      assert.equal(failed.status, 503, failed.text)
      assert.equal(failed.body.code, 'PROVIDER_UNAVAILABLE')
      assert.lengthOf(chatCookies(failed), 0)
      assert.equal(await assetStatus(id), 'pending_upload')
      assert.lengthOf(await jobsFor(id), 0)
      const retried = await finish(c, id)
      assert.equal(retried.status, 202, retried.text)
      assert.lengthOf(await jobsFor(id), 1)
    })

  test(
    'T-SHOP-021 {name}: a finish takes no member and no query, and may have no body at all [T-SEC-003]'
  )
    .with(CALLERS)
    .run(async ({ assert }, { make }) => {
      const c = await make()
      const id = await startedPhoto(c, w.storage)
      const withMember = await finish(c, id, { upload_etag: '"x"' })
      assert.equal(withMember.status, 422, withMember.text)
      assert.equal(withMember.body.code, 'VALIDATION_FAILED')
      assert.deepEqual(fields(withMember.body), [['upload_etag', 'unknown_field']])
      const withQuery = await finish(c, id, {}, c.conversationId, '?force=1')
      assert.equal(withQuery.status, 400, withQuery.text)
      assert.equal(withQuery.body.code, 'INVALID_QUERY_PARAMETER')
      const readWithQuery = await stateOf(c, id, c.conversationId, '?x=1')
      assert.equal(readWithQuery.status, 400, readWithQuery.text)
      assert.equal(await assetStatus(id), 'pending_upload')
      assert.lengthOf(await jobsFor(id), 0)

      const bare = await c.request('POST', c.paths(c.conversationId).finish(id))
      assert.equal(bare.status, 202, bare.text)
      assert.lengthOf(await jobsFor(id), 1)
    })
})

test.group('T-SHOP-021 chat photo upload: the refusals in order', (group) => {
  const w = useWorld(group)

  test(
    'T-SHOP-021 {name}: while chat is paused a create and a finish are 503 "Chat is paused.", before the query, the body, the conversation and the photo, and a read still answers'
  )
    .with(CALLERS)
    .run(async ({ assert }, { make }) => {
      const c = await make()
      const id = await startedPhoto(c, w.storage)
      const before = await written(c.shopId, w.storage)
      await setSetting('chat_enabled', false)

      const attempts: [string, unknown][] = [
        [c.paths(c.conversationId).create, photoBody()],
        [`${c.paths(c.conversationId).create}?x=1`, photoBody()],
        [c.paths(c.conversationId).create, { mime: 'image/gif', bytes: 0 }],
        [c.paths(randomUUID()).create, photoBody()],
        [c.paths(c.conversationId).finish(id), {}],
        [c.paths(c.conversationId).finish(id), { x: 1 }],
        [`${c.paths(c.conversationId).finish(id)}?x=1`, {}],
        [c.paths(c.conversationId).finish(randomUUID()), {}],
        [c.paths(randomUUID()).finish(randomUUID()), {}],
      ]
      for (const [path, body] of attempts) {
        const response = await c.request('POST', path, body)
        assert.equal(response.status, 503, `${path}: ${response.text}`)
        assert.equal(response.body.code, 'PROVIDER_UNAVAILABLE')
        assert.equal(response.body.detail, 'Chat is paused.')
        assert.isNull(response.headers.get('retry-after'))
        assert.notProperty(response.body, 'retry_after_seconds')
        assert.lengthOf(chatCookies(response), 0)
      }
      assert.deepEqual(await written(c.shopId, w.storage), before)
      assert.equal(await assetStatus(id), 'pending_upload')
      assert.lengthOf(await jobsFor(id), 0)

      // The state read asks no switch: it answers 200 for the photo and 404 for an unknown one.
      const read = await stateOf(c, id)
      assert.equal(read.status, 200, read.text)
      assert.equal(read.body.data.status, 'pending_upload')
      const unknown = await stateOf(c, randomUUID())
      assert.equal(unknown.status, 404, unknown.text)
    })

  test(
    'T-SHOP-021 {name}: the query string is asked before the body, the body before the conversation, and each refusal writes nothing'
  )
    .with(CALLERS)
    .run(async ({ assert }, { make }) => {
      const c = await make()
      const before = await written(c.shopId, w.storage)
      const bad = { mime: 'image/gif', bytes: 0 }

      for (const body of [photoBody(), bad]) {
        for (const query of ['?x=1', '?limit=1', '?mime=image/png']) {
          const response = await create(c, body, c.conversationId, query)
          assert.equal(response.status, 400, `${query}: ${response.text}`)
          assert.equal(response.body.code, 'INVALID_QUERY_PARAMETER')
        }
      }

      // The body is bad and the conversation is unknown or another's, yet the body answers first.
      const stranger = await accountChat(await activeShopId(), await insertUser())
      for (const conversationId of [c.conversationId, randomUUID(), stranger.id]) {
        const response = await create(c, bad, conversationId)
        assert.equal(response.status, 422, response.text)
        assert.equal(response.body.code, 'VALIDATION_FAILED')
        assert.sameDeepMembers(fields(response.body), [
          ['mime', 'enum'],
          ['bytes', 'min'],
        ])
      }
      assert.deepEqual(await written(c.shopId, w.storage), before)
      assert.lengthOf(chatCookies(await create(c, bad)), 0, 'a refused write renews nothing')
      assert.isNull(await pointsOf('chat_photo', c.conversationId, c.side), 'no point is taken')
    })

  test(
    'T-SHOP-021 T-SEC-003 {name}: a type or a size out of range and every member the operation does not take are 422 on their field'
  )
    .with(CALLERS)
    .run(async ({ assert }, { make }) => {
      const c = await make()
      const before = await written(c.shopId, w.storage)
      const cases: [unknown, string[][]][] = [
        [photoBody({ mime: 'image/gif' }), [['mime', 'enum']]],
        [photoBody({ mime: 'image/svg+xml' }), [['mime', 'enum']]],
        [photoBody({ mime: 'application/pdf' }), [['mime', 'enum']]],
        [photoBody({ bytes: 0 }), [['bytes', 'min']]],
        [photoBody({ bytes: -5 }), [['bytes', 'min']]],
        [photoBody({ bytes: 10_485_761 }), [['bytes', 'max']]],
        [photoBody({ bytes: '2048' }), [['bytes', 'number']]],
        [{ mime: 'image/jpeg' }, [['bytes', 'required']]],
        [{ bytes: 2048 }, [['mime', 'required']]],
      ]
      for (const [body, expected] of cases) {
        const response = await create(c, body)
        assert.equal(response.status, 422, `${JSON.stringify(body)}: ${response.text}`)
        assert.equal(response.body.code, 'VALIDATION_FAILED')
        assert.deepEqual(fields(response.body), expected, JSON.stringify(body))
      }
      const fractional = await create(c, photoBody({ bytes: 2048.5 }))
      assert.equal(fractional.status, 422, fractional.text)
      const empty = await create(c, {})
      assert.equal(empty.status, 422, empty.text)
      assert.sameDeepMembers(fields(empty.body), [
        ['mime', 'required'],
        ['bytes', 'required'],
      ])

      // None of the columns the server decides is taken from the client.
      const extras = [
        'shop_id',
        'side',
        'conversation_id',
        'media_asset_id',
        'kind',
        'status',
        'uploaded_by',
        'delete_after',
        'message_id',
      ]
      const members = Object.fromEntries(extras.map((name) => [name, randomUUID()]))
      const response = await create(c, { ...photoBody(), ...members })
      assert.equal(response.status, 422, response.text)
      assert.sameDeepMembers(
        fields(response.body),
        extras.map((name) => [name, 'unknown_field'])
      )
      assert.deepEqual(await written(c.shopId, w.storage), before)

      // Exactly 10 MB and 1 byte are allowed.
      for (const bytes of [1, 10_485_760]) {
        const ok = await create(c, photoBody({ bytes }))
        assert.equal(ok.status, 201, `${bytes}: ${ok.text}`)
      }
    })

  test(
    'T-SHOP-021 T-SEC-006 {name}: a conversation that is unknown or not the caller’s is 404 with one body, and takes no point of chat_photo'
  )
    .with(CALLERS)
    .run(async ({ assert }, { make }) => {
      const c = await make()
      const otherShop = await activeShopId()
      const theirs: Chat[] = [await accountChatOf(otherShop)]
      if (c.side === 'customer') {
        // Another customer's, and another guest browser's, in the caller's own shop.
        theirs.push(await accountChatOf(c.shopId))
        const guestsChat = await guestChat(c.shopId)
        chatsMade.push(guestsChat.id)
        theirs.push({ id: guestsChat.id, shopId: c.shopId })
      }
      const before = [
        await written(c.shopId, w.storage),
        ...(await Promise.all(theirs.map((chat) => written(chat.shopId, w.storage)))),
      ]

      const unknown = await create(c, photoBody(), randomUUID())
      assert.equal(unknown.status, 404, unknown.text)
      assert.equal(unknown.body.code, 'NOT_FOUND')
      for (const chat of theirs) {
        const response = await create(c, photoBody(), chat.id)
        assert.equal(response.status, 404, response.text)
        assert.deepEqual(withoutRequestId(response.body), withoutRequestId(unknown.body))
        assert.lengthOf(chatCookies(response), 0)
        assert.isNull(
          await pointsOf('chat_photo', chat.id, c.side),
          'no point of a chat not reached'
        )
      }
      const malformed = await create(c, photoBody(), 'not-a-uuid')
      assert.equal(malformed.status, 404)
      assert.deepEqual(
        [
          await written(c.shopId, w.storage),
          ...(await Promise.all(theirs.map((chat) => written(chat.shopId, w.storage)))),
        ],
        before
      )
    })

  test(
    'T-SHOP-021 {name}: a shop that is not active is 403 without its status, after the body and the conversation and before the limits, and a finish and a read still go'
  )
    .with(CUSTOMERS)
    .run(async ({ assert }, { make }) => {
      const c = await make()
      const id = await startedPhoto(c, w.storage)
      const before = await written(c.shopId, w.storage)
      // A chat whose limit is spent: the 403 comes first, and takes no point.
      const key = rateLimitKey('chat_photo', c.conversationId, 'customer')
      await rateLimiter('chat_photo').set(key, 30, '1 hour')
      await setShopStatus(c.shopId, 'suspended', 'frozen')

      const badBody = await create(c, { mime: 'image/gif', bytes: 0 })
      assert.equal(badBody.status, 422, badBody.text)
      const unknown = await create(c, photoBody(), randomUUID())
      assert.equal(unknown.status, 404, unknown.text)
      for (const status of ['suspended', 'closed'] as const) {
        await setShopStatus(c.shopId, status, 'frozen')
        const refused = await create(c)
        assert.equal(refused.status, 403, `${status}: ${refused.text}`)
        assert.equal(refused.body.code, 'SHOP_NOT_ACTIVE')
        assert.notProperty(refused.body, 'shop_status')
        assert.notProperty(refused.body, 'suspension_mode')
        assert.notInclude(refused.text, 'suspended')
        assert.notInclude(refused.text, 'frozen')
        assert.lengthOf(chatCookies(refused), 0)
      }
      assert.equal(await pointsOf('chat_photo', c.conversationId, 'customer'), 30)
      assert.deepEqual(await written(c.shopId, w.storage), before)

      // The finish asks the switch and not the shop; the send that names the photo asks the shop.
      const finished = await finish(c, id)
      assert.equal(finished.status, 202, finished.text)
      const read = await stateOf(c, id)
      assert.equal(read.status, 200, read.text)
      assert.equal(read.body.data.status, 'processing')
    })

  test(
    'T-SHOP-021 {name}: a store that cannot sign is 503 with nothing written, and the points of chat_photo and chat_photo_guest stay taken'
  )
    .with(CALLERS)
    .run(async ({ assert }, { make }) => {
      const c = await make()
      const before = await written(c.shopId, w.storage)
      w.storage.failNextOn('presignUpload', new ProviderUnavailableError('s3', 'presign_upload'))
      const failed = await create(c)
      assert.equal(failed.status, 503, failed.text)
      assert.equal(failed.body.code, 'PROVIDER_UNAVAILABLE')
      assert.lengthOf(chatCookies(failed), 0)
      assert.deepEqual(await written(c.shopId, w.storage), before)
      assert.equal(await pointsOf('chat_photo', c.conversationId, c.side), 1)
      const guestHash = chatTokenHash(c.token)
      if (guestHash) {
        assert.equal(
          await pointsOf('chat_photo_guest', guestHash.toString('hex')),
          1,
          'and the guest browser’s'
        )
      }

      const retried = await create(c)
      assert.equal(retried.status, 201, retried.text)
      const after = await written(c.shopId, w.storage)
      assert.equal(after.assets, before.assets + 1)
    })
})

test.group('T-SHOP-021 chat photo upload: the limits', (group) => {
  const w = useWorld(group)

  test('T-SHOP-021 one upload more in an hour than a side may start is 429 while the other side of the chat still may, and the shop takes no point of media_upload', async ({
    assert,
  }) => {
    const made = await createOwnerShop()
    const owner = await signIn(made.ownerId)
    const { user, client } = await customer()
    const chat = await accountChat(made.shopId, user.id)
    chatsMade.push(chat.id)
    const asCustomer = (body: unknown = photoBody()) =>
      call(client, 'POST', customerPaths(chat.id).create, body)
    const asShop = (body: unknown = photoBody()) =>
      send(owner, 'POST', shopPaths(made.slug)(chat.id).create, body)
    const sides = async () => {
      const rows = await db
        .from('conversation_photos')
        .where('conversation_id', chat.id)
        .select('side')
      return rows.map((row) => row.side as string).sort()
    }

    // 29 uploads started: the 30th passes, the 31st is refused.
    await rateLimiter('chat_photo').set(
      rateLimitKey('chat_photo', chat.id, 'customer'),
      29,
      '1 hour'
    )
    const last = await asCustomer()
    assert.equal(last.status, 201, last.text)
    const refused = await asCustomer()
    assert.equal(refused.status, 429, refused.text)
    assert.equal(refused.body.code, 'RATE_LIMITED')
    assert.isNotNull(refused.headers.get('retry-after'))
    assert.deepEqual(await sides(), ['customer'], 'the refused upload wrote nothing')
    assert.lengthOf(w.storage.presigned, 1, 'and signed nothing')

    // The shop's side of the same conversation has a count of its own.
    const answer = await asShop()
    assert.equal(answer.status, 201, answer.text)
    await rateLimiter('chat_photo').set(rateLimitKey('chat_photo', chat.id, 'shop'), 29, '1 hour')
    const lastOfShop = await asShop()
    assert.equal(lastOfShop.status, 201, lastOfShop.text)
    const refusedShop = await asShop()
    assert.equal(refusedShop.status, 429, refusedShop.text)
    assert.equal(refusedShop.body.code, 'RATE_LIMITED')
    assert.deepEqual(await sides(), ['customer', 'shop', 'shop'])
    const stillRefused = await asCustomer()
    assert.equal(stillRefused.status, 429, stillRefused.text)

    // The shop's uploads of products have a limit of their own, which a chat does not touch.
    assert.isNull(await pointsOf('media_upload', made.shopId))
  })

  test('T-SHOP-021 one upload more of a guest browser over two chats is 429, the chat’s own point stays taken, and another browser is not refused', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const g = await chatGuest()
    const other = await chatGuest()
    const chatA = await guestChat(shop.id, { started_visitor_id: g.id })
    const chatB = await guestChat(shop.id, { started_visitor_id: g.id })
    const chatC = await guestChat(shop.id, { started_visitor_id: other.id })
    chatsMade.push(chatA.id, chatB.id, chatC.id)
    const upload = (chatId: string, who = g) =>
      callWith(who.client, who.token, 'POST', customerPaths(chatId).create, photoBody())
    const hex = g.hash.toString('hex')

    await rateLimiter('chat_photo_guest').set(rateLimitKey('chat_photo_guest', hex), 29, '1 hour')
    const last = await upload(chatA.id)
    assert.equal(last.status, 201, last.text)
    const refused = await upload(chatB.id)
    assert.equal(refused.status, 429, refused.text)
    assert.equal(refused.body.code, 'RATE_LIMITED')
    assert.isNotNull(refused.headers.get('retry-after'))
    assert.lengthOf(chatCookies(refused), 0)
    assert.equal(
      await pointsOf('chat_photo', chatB.id, 'customer'),
      1,
      'the first point is not given back'
    )
    const afterRefusal = await written(shop.id, w.storage)
    assert.equal(afterRefusal.photos, 1)

    // Another browser of the same network has its own count, over another chat.
    const elsewhere = await upload(chatC.id, other)
    assert.equal(elsewhere.status, 201, elsewhere.text)
    assert.equal(await pointsOf('chat_photo_guest', other.hash.toString('hex')), 1)
  })

  test('T-SHOP-021 two browsers of one chat share the chat’s count of chat_photo, and a refusal there takes no point of the browser’s own', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const starter = await chatGuest()
    const reader = await chatGuest()
    const chat = await guestChat(shop.id, { started_visitor_id: starter.id })
    chatsMade.push(chat.id)
    await db.table('chat_visitor_openings').insert({
      visitor_id: reader.id,
      conversation_id: chat.id,
      expires_at: db.raw(`now() + interval '1 day'`),
    })
    await rateLimiter('chat_photo').set(
      rateLimitKey('chat_photo', chat.id, 'customer'),
      29,
      '1 hour'
    )

    const first = await callWith(
      reader.client,
      reader.token,
      'POST',
      customerPaths(chat.id).create,
      photoBody()
    )
    assert.equal(first.status, 201, first.text)
    const second = await callWith(
      starter.client,
      starter.token,
      'POST',
      customerPaths(chat.id).create,
      photoBody()
    )
    assert.equal(second.status, 429, second.text)
    assert.equal(second.body.code, 'RATE_LIMITED')
    assert.isNotNull(second.headers.get('retry-after'))
    assert.lengthOf(chatCookies(second), 0, 'a refused write renews nothing')
    assert.isNull(await pointsOf('chat_photo_guest', starter.hash.toString('hex')))
    assert.equal(await pointsOf('chat_photo_guest', reader.hash.toString('hex')), 1)
  })
})

test.group('T-SHOP-021 chat photo upload: whose photo is whose', (group) => {
  const w = useWorld(group)

  test(
    'T-SHOP-021 {name}: another conversation’s photo, the other side’s, a chat not reached, a product image’s and an unknown ID are one 404 on the finish and on the state, and change nothing [T-SEC-001 T-SEC-006 T-SEC-046]'
  )
    .with(CALLERS)
    .run(async ({ assert }, { make }) => {
      const c = await make()
      const mine = await startedPhoto(c, w.storage)
      const second = await c.second()
      const otherSide: Side = c.side === 'customer' ? 'shop' : 'customer'
      const farShop = await activeShopId()
      const far = await accountChat(farShop, await insertUser())
      chatsMade.push(far.id)

      // [label, the conversation named in the path, the photo asked for]
      const probes: [string, string, string][] = [
        ['an unknown photo', c.conversationId, randomUUID()],
        [
          'the other side’s',
          c.conversationId,
          await storedPhoto(w.storage, { id: c.conversationId, shopId: c.shopId }, otherSide),
        ],
        [
          'another chat’s of this caller',
          c.conversationId,
          await storedPhoto(w.storage, second, c.side),
        ],
        ['its own, asked through another chat', second.id, mine],
        [
          'a chat that is not reached',
          far.id,
          await storedPhoto(w.storage, { id: far.id, shopId: farShop }, c.side),
        ],
        ['its own, asked through a chat not reached', far.id, mine],
        [
          'a product image’s',
          c.conversationId,
          await readyAsset(c.shopId, await insertUser(), 800),
        ],
      ]
      if (c.side === 'customer') {
        const sameShop = await accountChatOf(c.shopId)
        probes.push([
          'another customer’s chat in the same shop',
          sameShop.id,
          await storedPhoto(w.storage, sameShop, 'customer'),
        ])
      }

      const unknown = await stateOf(c, randomUUID())
      assert.equal(unknown.status, 404, unknown.text)
      assert.equal(unknown.body.code, 'NOT_FOUND')
      const unknownFinish = await finish(c, randomUUID())
      assert.deepEqual(withoutRequestId(unknownFinish.body), withoutRequestId(unknown.body))

      // Every photo asked for, and the caller's own, is as it was after the probes.
      const watched = probes.map(([, , photoId]) => photoId)
      const snapshot = () => db.from('media_assets').whereIn('id', watched).orderBy('id')
      const assetsBefore = await snapshot()
      assert.lengthOf(
        assetsBefore,
        new Set(watched).size - 1,
        'every ID but the unknown one is a row'
      )

      for (const [label, conversationId, photoId] of probes) {
        const read = await stateOf(c, photoId, conversationId)
        const finished = await finish(c, photoId, {}, conversationId)
        for (const response of [read, finished]) {
          assert.equal(response.status, 404, `${label}: ${response.text}`)
          assert.equal(response.body.code, 'NOT_FOUND', label)
          assert.deepEqual(withoutRequestId(response.body), withoutRequestId(unknown.body), label)
          assert.lengthOf(chatCookies(response), 0, label)
        }
        assert.lengthOf(await jobsFor(photoId), 0, label)
      }
      assert.deepEqual(await snapshot(), assetsBefore, 'nothing was finished or changed')

      // A value that is not a UUID matches no route.
      assert.equal(await statusOf(stateOf(c, 'not-a-uuid')), 404)
      assert.equal(await statusOf(stateOf(c, mine, 'not-a-uuid')), 404)
      assert.equal(await statusOf(finish(c, 'not-a-uuid')), 404)

      // The caller's own photo still goes the whole way.
      const finished = await finish(c, mine)
      assert.equal(finished.status, 202, finished.text)
      assert.lengthOf(await jobsFor(mine), 1)
    })

  test('T-SHOP-021 the two sides of one conversation never finish or read each other’s photos', async ({
    assert,
  }) => {
    const made = await createOwnerShop()
    const owner = await signIn(made.ownerId)
    const { user, client } = await customer()
    const chat = await accountChat(made.shopId, user.id)
    chatsMade.push(chat.id)
    const customerPhoto = await startedPhotoAs(
      (method, path, body) => call(client, method, path, body),
      customerPaths(chat.id).create,
      made.shopId,
      w.storage
    )
    const shopCreate = shopPaths(made.slug)(chat.id)
    const shopPhoto = await startedPhotoAs(
      (method, path, body) => send(owner, method, path, body),
      shopCreate.create,
      made.shopId,
      w.storage
    )

    const asShop = (method: string, path: string, body?: unknown) => send(owner, method, path, body)
    const asCustomer = (method: string, path: string, body?: unknown) =>
      call(client, method, path, body)
    const attempts: Reply[] = [
      await asShop('GET', shopCreate.state(customerPhoto)),
      await asShop('POST', shopCreate.finish(customerPhoto), {}),
      await asCustomer('GET', customerPaths(chat.id).state(shopPhoto)),
      await asCustomer('POST', customerPaths(chat.id).finish(shopPhoto), {}),
    ]
    for (const attempt of attempts) {
      assert.equal(attempt.status, 404, attempt.text)
      assert.equal(attempt.body.code, 'NOT_FOUND')
    }
    assert.equal(await assetStatus(customerPhoto), 'pending_upload')
    assert.equal(await assetStatus(shopPhoto), 'pending_upload')
    assert.lengthOf(await jobsFor(customerPhoto), 0)
    assert.lengthOf(await jobsFor(shopPhoto), 0)

    // Each finishes its own.
    const own = await asShop('POST', shopCreate.finish(shopPhoto), {})
    assert.equal(own.status, 202, own.text)
    const theirs = await asCustomer('POST', customerPaths(chat.id).finish(customerPhoto), {})
    assert.equal(theirs.status, 202, theirs.text)
  })

  test('T-SHOP-021 T-SEC-046 an upload takes no chat over: a guest with a verified email reaches another browser’s chat, uploads, and the chat stays that browser’s', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const email = `ann-${randomUUID()}@example.com`
    const proved = await verifiedVisitor(email)
    const starter = await chatVisitor()
    const chat = await guestChat(shop.id, { started_visitor_id: starter.id, guest_email: email })
    chatsMade.push(chat.id)
    const client = await visitor()
    const before = await conversationRow(chat.id)

    const created = await callWith(
      client,
      proved.token,
      'POST',
      customerPaths(chat.id).create,
      photoBody()
    )
    assert.equal(created.status, 201, created.text)
    const id = created.body.data.photo_id as string
    w.storage.upload('private', keyOf(shop.id, id), 2048, 'image/jpeg')
    const finished = await callWith(
      client,
      proved.token,
      'POST',
      customerPaths(chat.id).finish(id),
      {}
    )
    assert.equal(finished.status, 202, finished.text)

    const after = await conversationRow(chat.id)
    assert.deepEqual(after, before)
    assert.equal(after.started_visitor_id, starter.id)
    assert.isNull(after.guest_email_proved_at)
    assert.equal(await sideOfPhoto(id), 'customer')
  })

  test('T-SHOP-021 T-SEC-046 a guest never reaches the chat of an account, and a user takes no chat of a guest’s', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const g = await chatGuest()
    const { user, client } = await customer()
    const ofAccount = await accountChat(shop.id, user.id)
    const ofGuest = await guestChat(shop.id, { started_visitor_id: g.id })
    chatsMade.push(ofAccount.id, ofGuest.id)
    const before = await written(shop.id, w.storage)

    const guestAsksAccount = await callWith(
      g.client,
      g.token,
      'POST',
      customerPaths(ofAccount.id).create,
      photoBody()
    )
    assert.equal(guestAsksAccount.status, 404, guestAsksAccount.text)
    const accountAsksGuest = await call(
      client,
      'POST',
      customerPaths(ofGuest.id).create,
      photoBody()
    )
    assert.equal(accountAsksGuest.status, 404, accountAsksGuest.text)
    assert.deepEqual(await written(shop.id, w.storage), before)
  })
})

test.group('T-SEC-046 chat photo operations: the caller comes first', (group) => {
  const w = useWorld(group)

  test('T-SEC-046 without a user or a known browser the three are 401 whatever the switch, set no cookie, write nothing and take a point of chat_guest_ip', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const chat = await guestChat(shop.id)
    chatsMade.push(chat.id)
    const guest = await visitor()
    const before = await written(shop.id, w.storage)
    const tokens = [null, newChatToken(), 'x'.repeat(43), 'short']
    let calls = 0
    for (const chatEnabled of [true, false]) {
      await setSetting('chat_enabled', chatEnabled)
      for (const token of tokens) {
        for (const [label, method, path, body] of threeOperations(
          customerPaths(chat.id),
          randomUUID()
        )) {
          const answer = await callWith(guest, token, method, path, body)
          calls += 1
          assert.equal(answer.status, 401, `${label}: ${answer.text}`)
          assert.equal(answer.body.code, 'UNAUTHENTICATED')
          assert.lengthOf(chatCookies(answer), 0, `${label} sets or clears no cookie`)
        }
      }
    }
    assert.equal(await pointsOf('chat_guest_ip', clientNetwork(guest.ip)), calls)
    assert.deepEqual(await written(shop.id, w.storage), before)
  })

  test('T-SEC-046 a known browser takes a point of chat_guest a call and none of chat_guest_ip, and at its limit all three are 429 before the switch and the conversation, taking no point of chat_photo', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const g = await chatGuest()
    const chat = await guestChat(shop.id, { started_visitor_id: g.id })
    chatsMade.push(chat.id)
    const hex = g.hash.toString('hex')
    const mine = customerPaths(chat.id)

    const created = await callWith(g.client, g.token, 'POST', mine.create, photoBody())
    assert.equal(created.status, 201, created.text)
    const id = created.body.data.photo_id as string
    assert.equal(await statusOf(callWith(g.client, g.token, 'GET', mine.state(id))), 200)
    assert.equal(await statusOf(callWith(g.client, g.token, 'POST', mine.finish(id), {})), 409)
    assert.equal(await pointsOf('chat_guest', hex), 3)
    assert.isNull(await pointsOf('chat_guest_ip', clientNetwork(g.client.ip)))

    await rateLimiter('chat_guest').set(rateLimitKey('chat_guest', hex), 300, '1 minute')
    await setSetting('chat_enabled', false)
    const before = await written(shop.id, w.storage)
    for (const conversationId of [chat.id, randomUUID()]) {
      for (const [label, method, path, body] of threeOperations(
        customerPaths(conversationId),
        id
      )) {
        const answer = await callWith(g.client, g.token, method, path, body)
        assert.equal(answer.status, 429, `${label}: ${answer.text}`)
        assert.equal(answer.body.code, 'RATE_LIMITED')
        assert.isNotNull(answer.headers.get('retry-after'))
        assert.lengthOf(chatCookies(answer), 0)
      }
    }
    assert.equal(
      await pointsOf('chat_photo', chat.id, 'customer'),
      1,
      'only the first upload took one'
    )
    assert.deepEqual(await written(shop.id, w.storage), before)
  })

  test('T-SEC-046 chat_guest_ip answers 429 for a browser that is not known, before the 401', async ({
    assert,
  }) => {
    const guest = await visitor()
    const key = rateLimitKey('chat_guest_ip', clientNetwork(guest.ip))
    await rateLimiter('chat_guest_ip').set(key, 60, '1 minute')
    for (const token of [null, newChatToken()]) {
      for (const [label, method, path, body] of threeOperations(
        customerPaths(randomUUID()),
        randomUUID()
      )) {
        const answer = await callWith(guest, token, method, path, body)
        assert.equal(answer.status, 429, `${label}: ${answer.text}`)
        assert.equal(answer.body.code, 'RATE_LIMITED')
        assert.lengthOf(chatCookies(answer), 0)
      }
    }
  })

  test('T-SEC-046 a signed-in user takes a point of api_user a call and none of the guest limits, whatever cookie the browser holds, and a guest limit spent does not refuse them', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const { user, client } = await customer()
    const mine = await accountChat(shop.id, user.id)
    chatsMade.push(mine.id)
    const stale = await chatVisitor()
    await rateLimiter('chat_guest').set(
      rateLimitKey('chat_guest', stale.hash.toString('hex')),
      300,
      '1 minute'
    )
    const paths = customerPaths(mine.id)

    const created = await callWith(client, stale.token, 'POST', paths.create, photoBody())
    assert.equal(created.status, 201, created.text)
    const id = created.body.data.photo_id as string
    assert.lengthOf(chatCookies(created), 0, 'a signed-in caller has no chat cookie to renew')
    assert.equal(await statusOf(callWith(client, stale.token, 'GET', paths.state(id))), 200)
    assert.equal(await statusOf(callWith(client, null, 'POST', paths.finish(id), {})), 409)
    assert.equal(await pointsOf('api_user', user.id), 3)
    assert.equal(await pointsOf('chat_guest', stale.hash.toString('hex')), 300)
    assert.isNull(await pointsOf('chat_guest_ip', clientNetwork(client.ip)))
  })

  test('T-SEC-013 a guest’s createChatPhoto and completeChatPhoto without X-XSRF-TOKEN are 403 FORBIDDEN and write nothing, and take no point of a limit', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const g = await chatGuest()
    const chat = await guestChat(shop.id, { started_visitor_id: g.id })
    chatsMade.push(chat.id)
    const hex = g.hash.toString('hex')
    const photo = await storedPhoto(w.storage, { id: chat.id, shopId: shop.id }, 'customer')
    const before = {
      counts: await written(shop.id, w.storage),
      asset: await assetRow(photo),
      seen: await lastSeenOf(g.token),
    }
    const unsafe = (path: string, body: unknown) =>
      call(g.client, 'POST', path, body, {
        ...withChatCookie(g.client, g.token),
        'X-XSRF-TOKEN': '',
      })
    const mine = customerPaths(chat.id)

    for (const [label, response] of [
      ['createChatPhoto', await unsafe(mine.create, photoBody())],
      ['completeChatPhoto', await unsafe(mine.finish(photo), {})],
    ] as const) {
      assert.equal(response.status, 403, `${label}: ${response.text}`)
      assert.equal(response.body.code, 'FORBIDDEN', label)
      assert.include(response.body.detail, 'out of date', label)
      assert.lengthOf(chatCookies(response), 0, label)
    }
    assert.deepEqual(await written(shop.id, w.storage), before.counts)
    assert.deepEqual(await assetRow(photo), before.asset)
    assert.lengthOf(await jobsFor(photo), 0)
    assert.lengthOf(w.storage.contexts, 0, 'the store is not asked')
    assert.equal(await lastSeenOf(g.token), before.seen)
    for (const name of ['chat_guest', 'chat_photo_guest'] as const) {
      assert.isNull(await pointsOf(name, hex), name)
    }
    assert.isNull(await pointsOf('chat_photo', chat.id, 'customer'))

    // The same two calls with the token go through, so the refusal above is the token's.
    const created = await callWith(g.client, g.token, 'POST', mine.create, photoBody())
    assert.equal(created.status, 201, created.text)
    const finished = await callWith(g.client, g.token, 'POST', mine.finish(photo), {})
    assert.equal(finished.status, 202, finished.text)
  })

  test(
    'T-SEC-046 getChatPhoto of an account that is {status} by now is 403 ACCOUNT_SUSPENDED, ends the session and shows nothing of the photo'
  )
    .with([{ status: 'suspended' }, { status: 'deactivated' }])
    .run(async ({ assert }, { status }) => {
      const c = await accountCaller()
      const userId = c.uploader as string
      const photo = await storedPhoto(
        w.storage,
        { id: c.conversationId, shopId: c.shopId },
        'customer'
      )
      const sessionsOf = () => db.from('sessions').where('user_id', userId)
      assert.lengthOf(await sessionsOf(), 1, 'the account has a session before')
      await db
        .from('users')
        .where('id', userId)
        .update(
          status === 'deactivated' ? { status, deletion_requested_at: db.raw('now()') } : { status }
        )
      const before = await assetRow(photo)

      const refused = await stateOf(c, photo)
      assert.equal(refused.status, 403, refused.text)
      assert.equal(refused.body.code, 'ACCOUNT_SUSPENDED')
      assert.notInclude(refused.text, photo)
      assert.lengthOf(await sessionsOf(), 0, 'the session ended')
      assert.deepEqual(await assetRow(photo), before)
    })
})

type ShopOperation = 'createShopChatPhoto' | 'completeShopChatPhoto' | 'getShopChatPhoto'
const SHOP_OPERATIONS: ShopOperation[] = [
  'createShopChatPhoto',
  'completeShopChatPhoto',
  'getShopChatPhoto',
]
// The two roles without `shop.messages.reply` (07 §4.3), against each of the three operations.
const WITHOUT_REPLY = ['catalog_editor', 'viewer'].flatMap((role) =>
  SHOP_OPERATIONS.map((operation) => ({ role, operation }))
)
// The roles that hold `shop.messages.reply`, in each suspension mode.
const SUSPENDED_MEMBERS = (['fulfill_existing', 'frozen'] as const).flatMap((mode) =>
  ['owner', 'manager', 'order_fulfiller'].map((role) => ({ mode, role }))
)

test.group('T-SHOP-021 the shop’s three chat photo operations', (group) => {
  const w = useWorld(group)

  // A shop, its owner signed in, and a conversation of the shop with a photo of the shop's side in it.
  async function shopScene() {
    const made = await createOwnerShop()
    const owner = await signIn(made.ownerId)
    const chat = await accountChatOf(made.shopId)
    const paths = shopPaths(made.slug)(chat.id)
    const photo = await storedPhoto(w.storage, chat, 'shop')
    const by = (browser: Awaited<ReturnType<typeof signIn>>) => ({
      create: (body: unknown = photoBody()) => send(browser, 'POST', paths.create, body),
      state: (id = photo) => send(browser, 'GET', paths.state(id)),
      finish: (id = photo, body: unknown = {}) => send(browser, 'POST', paths.finish(id), body),
      // One of the three operations on the scene's photo.
      call: (operation: ShopOperation) => {
        if (operation === 'createShopChatPhoto') {
          return send(browser, 'POST', paths.create, photoBody())
        }
        if (operation === 'completeShopChatPhoto') {
          return send(browser, 'POST', paths.finish(photo), {})
        }
        return send(browser, 'GET', paths.state(photo))
      },
    })
    return { made, owner, chat, paths, photo, by }
  }

  test(
    'T-SHOP-021 the {role} of an active shop uploads a photo, and the member is stored and never answered'
  )
    .with([{ role: 'owner' }, { role: 'manager' }, { role: 'order_fulfiller' }])
    .run(async ({ assert }, { role }) => {
      const s = await shopScene()
      let browser = s.owner
      let userId = s.made.ownerId
      if (role !== 'owner') {
        userId = await addMember(s.made.shopId, role)
        browser = await signIn(userId)
      }
      const member = s.by(browser)
      const created = await member.create()
      assert.equal(created.status, 201, created.text)
      const id = created.body.data.photo_id as ReturnType<typeof randomUUID>
      assert.equal(created.headers.get('location'), s.paths.state(id))
      assert.deepInclude(await assetRow(id), { uploaded_by: userId, kind: 'chat_image' })
      assert.deepInclude(await photoRow(id), { side: 'shop', conversation_id: s.chat.id })
      w.storage.upload('private', keyOf(s.made.shopId, id), 2048, 'image/jpeg')
      const finished = await member.finish(id)
      assert.equal(finished.status, 202, finished.text)
      const read = await member.state(id)
      assert.equal(read.status, 200, read.text)
      for (const response of [created, finished, read]) {
        assert.notInclude(response.text, userId)
      }
      assert.isNull(
        await pointsOf('media_upload', s.made.shopId),
        'no point of the products’ limit'
      )
      assert.equal(await pointsOf('chat_photo', s.chat.id, 'shop'), 1)
    })

  test('T-SHOP-021 a catalog_editor and a viewer get 403 FORBIDDEN on all three, whatever the switch, the query string and the body, and nothing is written [T-SEC-001]', async ({
    assert,
  }) => {
    const s = await shopScene()
    const before = await written(s.made.shopId, w.storage)
    for (const role of ['catalog_editor', 'viewer']) {
      const browser = await signIn(await addMember(s.made.shopId, role))
      const member = s.by(browser)
      for (const chatEnabled of [true, false]) {
        await setSetting('chat_enabled', chatEnabled)
        const attempts: [string, Reply][] = [
          ['create', await member.create()],
          [
            'create with a query',
            await send(browser, 'POST', `${s.paths.create}?x=1`, photoBody()),
          ],
          ['create with a bad body', await member.create({ mime: 'image/gif' })],
          ['create with a member', await member.create({ ...photoBody(), shop_id: randomUUID() })],
          ['state', await member.state()],
          ['state of an unknown photo', await member.state(randomUUID())],
          ['finish', await member.finish()],
          ['finish with a member', await member.finish(s.photo, { x: 1 })],
        ]
        for (const [label, response] of attempts) {
          const where = `${role} ${label} chat ${chatEnabled}`
          assert.equal(response.status, 403, `${where}: ${response.text}`)
          assert.equal(response.body.code, 'FORBIDDEN', where)
        }
      }
    }
    assert.deepEqual(await written(s.made.shopId, w.storage), before)
  })

  test('T-SHOP-021 a suspended shop reads where an upload is and cannot start or finish one, a closed one refuses all three, and a shop in review is open to its owner for the read only', async ({
    assert,
  }) => {
    const s = await shopScene()
    const manager = s.by(await signIn(await addMember(s.made.shopId, 'manager')))
    const owner = s.by(s.owner)
    const before = await written(s.made.shopId, w.storage)

    await setShopStatus(s.made.shopId, 'suspended', 'frozen')
    for (const member of [owner, manager]) {
      const read = await member.state()
      assert.equal(read.status, 200, read.text)
      assert.equal(read.body.data.status, 'pending_upload')
      for (const refused of [await member.create(), await member.finish()]) {
        assert.equal(refused.status, 403, refused.text)
        assert.equal(refused.body.code, 'SHOP_NOT_ACTIVE')
        assert.equal(refused.body.shop_status, 'suspended')
        assert.equal(refused.body.suspension_mode, 'frozen')
      }
    }

    await setShopStatus(s.made.shopId, 'pending_review')
    assert.equal(await statusOf(owner.state()), 200)
    assert.equal(await statusOf(owner.create()), 403)
    const memberRead = await manager.state()
    assert.equal(memberRead.status, 403, memberRead.text)
    assert.equal(memberRead.body.code, 'SHOP_NOT_ACTIVE')

    await setShopStatus(s.made.shopId, 'closed')
    for (const member of [owner, manager]) {
      for (const response of [await member.state(), await member.create(), await member.finish()]) {
        assert.equal(response.status, 403, response.text)
        assert.equal(response.body.code, 'SHOP_NOT_ACTIVE')
        assert.equal(response.body.shop_status, 'closed')
      }
    }
    assert.deepEqual(await written(s.made.shopId, w.storage), before)
  })

  test('T-SHOP-021 while chat is paused the shop’s state read answers and its create and finish are 503 "Chat is paused.", after the permission and the gate and before the body and the photo', async ({
    assert,
  }) => {
    const s = await shopScene()
    const owner = s.by(s.owner)
    const viewer = s.by(await signIn(await addMember(s.made.shopId, 'viewer')))
    const before = await written(s.made.shopId, w.storage)
    await setSetting('chat_enabled', false)

    const read = await owner.state()
    assert.equal(read.status, 200, read.text)
    for (const response of [
      await owner.create(),
      await owner.create({ mime: 'image/gif' }),
      await send(s.owner, 'POST', `${s.paths.create}?x=1`, photoBody()),
      await owner.finish(),
      await owner.finish(randomUUID(), { x: 1 }),
    ]) {
      assert.equal(response.status, 503, response.text)
      assert.equal(response.body.code, 'PROVIDER_UNAVAILABLE')
      assert.equal(response.body.detail, 'Chat is paused.')
      assert.isNull(response.headers.get('retry-after'))
    }
    // The permission comes first, and so does the gate.
    assert.equal(await statusOf(viewer.create()), 403)
    await setShopStatus(s.made.shopId, 'suspended', 'frozen')
    const gated = await owner.create()
    assert.equal(gated.status, 403, gated.text)
    assert.equal(gated.body.code, 'SHOP_NOT_ACTIVE')
    assert.deepEqual(await written(s.made.shopId, w.storage), before)
  })

  test('T-SHOP-021 another shop’s conversation, a stranger and another shop’s member are 404 like an unknown one, and the customer’s photo is no photo of the shop [T-SEC-001]', async ({
    assert,
  }) => {
    const s = await shopScene()
    const theirs = await createOwnerShop()
    const theirChat = await accountChatOf(theirs.shopId)
    const theirPhoto = await storedPhoto(w.storage, theirChat, 'shop')
    const customerPhoto = await storedPhoto(w.storage, s.chat, 'customer')
    const owner = s.by(s.owner)
    const before = [
      await written(s.made.shopId, w.storage),
      await written(theirs.shopId, w.storage),
    ]

    const unknown = await owner.state(randomUUID())
    assert.equal(unknown.status, 404, unknown.text)
    const reach = shopPaths(s.made.slug)(theirChat.id)
    const attempts: Reply[] = [
      await send(s.owner, 'POST', reach.create, photoBody()),
      await send(s.owner, 'GET', reach.state(theirPhoto)),
      await send(s.owner, 'POST', reach.finish(theirPhoto), {}),
      await owner.state(customerPhoto),
      await owner.finish(customerPhoto),
    ]
    for (const attempt of attempts) {
      assert.equal(attempt.status, 404, attempt.text)
      assert.deepEqual(withoutRequestId(attempt.body), withoutRequestId(unknown.body))
    }

    // Somebody who is no member of the shop, and a member of another shop, get the 404 of an unknown shop.
    const stranger = await signIn(await insertUser())
    const theirOwner = await signIn(theirs.ownerId)
    for (const browser of [stranger, theirOwner]) {
      for (const response of [
        await send(browser, 'POST', s.paths.create, photoBody()),
        await send(browser, 'GET', s.paths.state(s.photo)),
        await send(browser, 'POST', s.paths.finish(s.photo), {}),
      ]) {
        assert.equal(response.status, 404, response.text)
        assert.equal(response.body.code, 'NOT_FOUND')
      }
    }
    assert.deepEqual(
      [await written(s.made.shopId, w.storage), await written(theirs.shopId, w.storage)],
      before
    )
    assert.equal(await assetStatus(customerPhoto), 'pending_upload')
    assert.equal(await assetStatus(theirPhoto), 'pending_upload')
  })

  test(
    'T-SHOP-021 a {role} gets 403 FORBIDDEN on {operation}, in an active shop and in a suspended one, and nothing is written'
  )
    .with(WITHOUT_REPLY)
    .run(async ({ assert }, { role, operation }) => {
      const s = await shopScene()
      const member = s.by(await signIn(await addMember(s.made.shopId, role)))
      const before = {
        counts: await written(s.made.shopId, w.storage),
        asset: await assetRow(s.photo),
        photo: await photoRow(s.photo),
      }

      // The permission comes before the gate: the status of the shop changes nothing for this member.
      for (const status of ['active', 'suspended'] as const) {
        if (status === 'suspended') await setShopStatus(s.made.shopId, 'suspended', 'frozen')
        const response = await member.call(operation)
        assert.equal(response.status, 403, `${status}: ${response.text}`)
        assert.equal(response.body.code, 'FORBIDDEN', status)
        assert.notProperty(response.body, 'shop_status', status)
      }

      // Neither a row, nor a job, nor a signature, nor a point of a limit, nor a call of the store.
      assert.deepEqual(await written(s.made.shopId, w.storage), before.counts)
      assert.deepEqual(await assetRow(s.photo), before.asset)
      assert.deepEqual(await photoRow(s.photo), before.photo)
      assert.lengthOf(await jobsFor(s.photo), 0)
      assert.lengthOf(w.storage.contexts, 0, 'the store is not asked')
      assert.isNull(await pointsOf('chat_photo', s.chat.id, 'shop'))
    })

  test(
    'T-SHOP-021 a suspended shop in {mode} mode: the {role} gets 403 SHOP_NOT_ACTIVE with its status and mode on createShopChatPhoto and completeShopChatPhoto, before the body and the photo, and nothing is written'
  )
    .with(SUSPENDED_MEMBERS)
    .run(async ({ assert }, { mode, role }) => {
      const s = await shopScene()
      const browser =
        role === 'owner' ? s.owner : await signIn(await addMember(s.made.shopId, role))
      const member = s.by(browser)
      await setShopStatus(s.made.shopId, 'suspended', mode)
      const before = {
        counts: await written(s.made.shopId, w.storage),
        asset: await assetRow(s.photo),
        photo: await photoRow(s.photo),
      }

      const attempts: [string, Reply][] = [
        ['createShopChatPhoto', await member.create()],
        ['createShopChatPhoto with a bad body', await member.create({ mime: 'image/gif' })],
        ['completeShopChatPhoto', await member.finish()],
        ['completeShopChatPhoto of an unknown photo', await member.finish(randomUUID())],
      ]
      for (const [label, response] of attempts) {
        assert.equal(response.status, 403, `${label}: ${response.text}`)
        assert.equal(response.body.code, 'SHOP_NOT_ACTIVE', label)
        assert.equal(response.body.shop_status, 'suspended', label)
        assert.equal(response.body.suspension_mode, mode, label)
      }

      assert.deepEqual(await written(s.made.shopId, w.storage), before.counts)
      assert.deepEqual(await assetRow(s.photo), before.asset)
      assert.deepEqual(await photoRow(s.photo), before.photo)
      assert.lengthOf(await jobsFor(s.photo), 0)
      assert.lengthOf(w.storage.contexts, 0, 'the store is not asked')
      assert.isNull(await pointsOf('chat_photo', s.chat.id, 'shop'))
    })

  test(
    'T-SHOP-021 a suspended shop in {mode} mode still answers getShopChatPhoto to the {role}, also while chat is paused, and writes nothing'
  )
    .with(SUSPENDED_MEMBERS)
    .run(async ({ assert }, { mode, role }) => {
      const s = await shopScene()
      const browser =
        role === 'owner' ? s.owner : await signIn(await addMember(s.made.shopId, role))
      const member = s.by(browser)
      await setShopStatus(s.made.shopId, 'suspended', mode)
      const before = await written(s.made.shopId, w.storage)

      for (const chatEnabled of [true, false]) {
        await setSetting('chat_enabled', chatEnabled)
        const read = await member.state()
        assert.equal(read.status, 200, `chat ${chatEnabled}: ${read.text}`)
        assert.deepEqual(read.body, {
          data: { id: s.photo, status: 'pending_upload', rejection_reason: null },
        })
        assert.equal(read.headers.get('cache-control'), 'private, no-store')
      }
      // The gate lets the read through; the photo is still looked up in the shop's own conversation.
      const unknown = await member.state(randomUUID())
      assert.equal(unknown.status, 404, unknown.text)
      assert.equal(unknown.body.code, 'NOT_FOUND')
      assert.deepEqual(await written(s.made.shopId, w.storage), before)
      assert.lengthOf(await jobsFor(s.photo), 0)
    })
})

// An upload that a caller started with `request` and whose file the browser has PUT.
async function startedPhotoAs(
  request: (method: string, path: string, body?: unknown) => Promise<Reply>,
  createPath: string,
  shopId: string,
  storage: MemoryObjectStorage
) {
  const created = await request('POST', createPath, photoBody())
  if (created.status !== 201) throw new Error(`the upload answered ${created.status}`)
  const id = created.body.data.photo_id as string
  storage.upload('private', keyOf(shopId, id), 2048, 'image/jpeg')
  return id
}
