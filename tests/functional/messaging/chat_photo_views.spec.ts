import { randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import type { Group } from '@japa/runner/core'
import { MessageBuilder } from '@adonisjs/core/helpers'
import router from '@adonisjs/core/services/router'
import db from '@adonisjs/lucid/services/db'
import User from '#models/user'
import { ProviderUnavailableError } from '#exceptions/provider_errors'
import { SESSION_KEYS, startSession } from '#controllers/support/session'
import { adoptGuestConversations } from '#modules/messaging/actions/adopt_guest_conversations'
import { chatTokenHash, newChatToken } from '#modules/messaging/queries'
import { CHAT_PHOTO_SIZES, type ChatPhotoSize } from '#modules/media/queries'
import { clientNetwork, rateLimiter, rateLimitKey } from '#modules/platform/rate_limits'
import { resetChatEnabledCache } from '#modules/platform/settings'
import { testBrowser } from '#tests/support/browser'
import {
  callWith,
  chatCookies,
  chatGuest,
  chatVisitor,
  forgetChatGuests,
  guestChat,
  pointsOf,
} from '#tests/support/chat_guests'
import {
  copyKeyOf,
  etagOf,
  forgetViews,
  loseCopy,
  openPicture,
  photoMessage,
  problemOf,
  sentPhoto,
  snapshot,
  unsentPhoto,
  viewedBy,
  type Chat,
  type SentPhoto,
  type Side,
  type Viewed,
} from '#tests/support/chat_photo_views'
import { call, customer, forgetMade, setSetting, visitor } from '#tests/support/checkout'
import { signIn, statusOf } from '#tests/support/courier_http'
import { randomIPv4, type Guest } from '#tests/support/identity'
import { captureLogs, writtenAs } from '#tests/support/logs'
import { useJobBoss } from '#tests/support/jobs'
import { fakeObjectStorage, type MemoryObjectStorage } from '#tests/support/object_storage'
import { accountChat, insertUser } from '#tests/support/schema_rows'
import { addMember, createOwnerShop, setShopStatus } from '#tests/support/shops'
import { readyAsset } from '#tests/support/storefront_products'

/*
 * Who opens a photo in a chat (docs/06 §13.8 "Photos", "Opening one", "What an opened photo
 * carries"; 03 §7.5 "Shown", §12.5; 07 §4.4 to §4.6, TM-16; openapi `viewChatPhoto` and
 * `viewShopChatPhoto`; chat part C5, proposed). A photo has no rule of its own: it opens for
 * whoever its conversation opens for at that moment, on every request, whatever the browser
 * holds, and for nobody else. Each case here is asked with the photo's exact address and again with
 * its `ETag`, for both sizes, and a refusal is never a 304.
 *
 * - T-SEC-049, who opens: the signed-in customer, the guest browser that started the chat, one
 *   that has verified the email, one with a valid link, and a shop member with
 *   `shop.messages.reply` (the owner, a manager, an order fulfiller), a photo of either side; the
 *   shop `suspended` in both modes and chat off included. The bytes are the private copy's,
 *   `image/webp`; a 304 asks no storage; a view writes nothing, leaves the guest's `last_seen_at`
 *   and the seller's `seller_seen_at` alone and sets, renews or clears no `dn_chat` cookie (the
 *   session's own cookie rides every answer, as it does on any route).
 * - T-SEC-049, who does not (404 with the body of an unknown ID, nothing read, nothing written):
 *   another account,
 *   another guest browser, another shop's owner under their own slug and under the chat's, the
 *   browser that started the chat after another one took it over, every guest browser once the
 *   chat moved into an account, a browser whose link has run out, the photo under another
 *   conversation (the reader's own too), a photo not sent yet (for its side too), one removed by
 *   hand, a product image's ID and an unknown one. The take-over is made by a real `sendMessage` of
 *   the browser that has verified the email, and the move into an account by the real
 *   `adoptGuestConversations`, not by an `UPDATE`.
 * - T-SEC-049, the caller and the order of the checks: 401 for no `dn_chat` cookie, a made-up one, a
 *   malformed one and one after `closeGuestChats`, with no `dn_chat` cookie set, renewed or cleared;
 *   the limit before the 401; the 401 before the query (400), the query before the lookup (400 for a
 *   photo the caller may see and for one they may not); 403 for a `catalog_editor` and a `viewer`
 *   before any lookup, for a `closed` shop and for a suspended account; a `{size}` that is not
 *   `thumb` or `full` is 404.
 * - T-SEC-049, the tag: a weak tag and a list that holds it get 304, `*` and another tag get 200;
 *   a copy that is gone is 404 without the tag and 304 with it; a store that does not answer is
 *   503, and a 304 asks it nothing.
 * - T-SEC-049, the limit: a signed-in reader, a known guest browser and a member take a point of
 *   `chat_photo_view` a view (a 304 and a refusal too) and none of `api_user`, `chat_guest` or
 *   `chat_guest_ip`; a browser that is not known takes `chat_guest_ip`; the 601st view in a minute is
 *   429, ahead of every other check. Every refusal, in each of these groups, is asked between two
 *   snapshots of the tables a view could write (`snapshot()`), which must be equal.
 * - T-SEC-049, no key: no answer, header or log line holds an object key or a storage address.
 * - T-API-014: 200 and 304 carry `private, no-cache` and the `ETag`; a refusal of the two views is
 *   exactly the problem handler's `no-store` (06 §5.1) and every other answer of the API
 *   `private, no-store`; the files of `app/` and `start/` that set `Cache-Control` are exactly the
 *   ones listed in the last test, so a new setter fails it.
 *
 * The limiter store commits on its own connection, so each test deletes the keys it made
 * (`forgetMade`, `forgetChatGuests`, `forgetViews`; docs/10 §3.3).
 */

const CHATS = '/api/v1/conversations'

type OpenOptions = {
  // Sent as `If-None-Match`.
  etag?: string
  // The conversation of the path: the reader's own unless told.
  conversationId?: string
  // The shop's slug of a member's path: the reader's own unless told.
  slug?: string
  // Appended to the address, such as `?v=1`.
  query?: string
}

type Reader = {
  name: string
  side: Side
  shopId: string
  slug: string
  // A conversation that the reader reaches.
  chat: Chat
  // Another conversation of the same shop that the reader reaches.
  another: () => Promise<Chat>
  // The address of a picture, as a message names it.
  address: (photoId: string, size: string, conversationId?: string, slug?: string) => string
  open: (photoId: string, size: string, options?: OpenOptions) => Promise<Viewed>
  // The key of the reader's point of `chat_photo_view`: a user's ID, or a browser's token hash in hex.
  limitKey: string
  // The client that sends, and the chat cookie it holds: null for none, undefined for a signed-in one.
  client: Guest
  token: string | null | undefined
}

const customerAddress = (photoId: string, size: string, conversationId: string) =>
  `/api/v1/conversations/${conversationId}/photos/${photoId}/${size}`

const shopAddress = (slug: string, photoId: string, size: string, conversationId: string) =>
  `/api/v1/seller/shops/${slug}/conversations/${conversationId}/photos/${photoId}/${size}`

type Shop = { shopId: string; slug: string; ownerId: string }

function customerReader(
  name: string,
  shop: Shop,
  client: Guest,
  token: string | null | undefined,
  chat: Chat,
  another: () => Promise<Chat>,
  limitKey: string
): Reader {
  viewedBy(limitKey)
  const address = (photoId: string, size: string, conversationId = chat.id) =>
    customerAddress(photoId, size, conversationId)
  return {
    name,
    side: 'customer',
    shopId: shop.shopId,
    slug: shop.slug,
    chat,
    another,
    address,
    open: (photoId, size, options = {}) =>
      openPicture(
        client,
        `${address(photoId, size, options.conversationId)}${options.query ?? ''}`,
        {
          token,
          etag: options.etag,
        }
      ),
    limitKey,
    client,
    token,
  }
}

// A signed-in customer with a conversation of their own.
async function accountReader(): Promise<Reader> {
  const shop = await createOwnerShop()
  const { user, client } = await customer()
  const make = () => accountChatOf(shop.shopId, user.id)
  return customerReader(
    'a signed-in customer',
    shop,
    client,
    undefined,
    await make(),
    make,
    user.id
  )
}

// A guest browser that started its chat.
async function guestReader(): Promise<Reader> {
  const shop = await createOwnerShop()
  const guest = await chatGuest()
  const make = async (): Promise<Chat> => {
    const chat = await guestChat(shop.shopId, { started_visitor_id: guest.id })
    return { id: chat.id, shopId: shop.shopId }
  }
  return customerReader(
    'the guest browser that started the chat',
    shop,
    guest.client,
    guest.token,
    await make(),
    make,
    guest.hash.toString('hex')
  )
}

// A guest browser that has verified the email a chat started by another browser is under.
async function verifiedReader(): Promise<Reader> {
  const shop = await createOwnerShop()
  const email = `verified-${randomUUID()}@example.com`
  const guest = await chatGuest({ verified_email: email, verified_at: db.raw('now()') })
  const make = async () => {
    const starter = await chatVisitor()
    const chat = await guestChat(shop.shopId, {
      started_visitor_id: starter.id,
      guest_email: email,
    })
    return { id: chat.id, shopId: shop.shopId }
  }
  return customerReader(
    'a guest browser that has verified the chat’s email',
    shop,
    guest.client,
    guest.token,
    await make(),
    make,
    guest.hash.toString('hex')
  )
}

// The link of an email opened a chat that another browser started, in a browser that has no email proved.
async function openLink(visitorId: string, shopId: string, expiresAt = `now() + interval '1 day'`) {
  const starter = await chatVisitor()
  const chat = await guestChat(shopId, { started_visitor_id: starter.id })
  await db.table('chat_visitor_openings').insert({
    visitor_id: visitorId,
    conversation_id: chat.id,
    expires_at: db.raw(expiresAt),
  })
  return { id: chat.id, shopId }
}

async function linkReader(): Promise<Reader> {
  const shop = await createOwnerShop()
  const guest = await chatGuest()
  const make = () => openLink(guest.id, shop.shopId)
  return customerReader(
    'a guest browser with a valid link',
    shop,
    guest.client,
    guest.token,
    await make(),
    make,
    guest.hash.toString('hex')
  )
}

type Role = 'owner' | 'manager' | 'order_fulfiller' | 'catalog_editor' | 'viewer'

// A member of a shop, who answers its chats when the role holds `shop.messages.reply`.
async function memberReader(role: Role): Promise<Reader> {
  const shop = await createOwnerShop()
  const userId = role === 'owner' ? shop.ownerId : await addMember(shop.shopId, role)
  const client: Guest = { browser: await signIn(userId), ip: randomIPv4() }
  const make = async () => accountChatOf(shop.shopId, await insertUser())
  const chat = await make()
  viewedBy(userId)
  const address = (photoId: string, size: string, conversationId = chat.id, slug = shop.slug) =>
    shopAddress(slug, photoId, size, conversationId)
  return {
    name: `a ${role} of the shop`,
    side: 'shop',
    shopId: shop.shopId,
    slug: shop.slug,
    chat,
    another: make,
    address,
    open: (photoId, size, options = {}) =>
      openPicture(
        client,
        `${address(photoId, size, options.conversationId, options.slug)}${options.query ?? ''}`,
        { etag: options.etag }
      ),
    limitKey: userId,
    client,
    token: undefined,
  }
}

type Maker = { name: string; make: () => Promise<Reader> }

const CUSTOMER_READERS: Maker[] = [
  { name: 'a signed-in customer', make: accountReader },
  { name: 'the guest browser that started the chat', make: guestReader },
  { name: 'a guest browser that has verified the chat’s email', make: verifiedReader },
  { name: 'a guest browser with a valid link', make: linkReader },
]
const MEMBER_READERS: Maker[] = (['owner', 'manager', 'order_fulfiller'] as const).map((role) => ({
  name: `a ${role} of the shop`,
  make: () => memberReader(role),
}))
const READERS: Maker[] = [...CUSTOMER_READERS, ...MEMBER_READERS]

// A conversation of the account `userId` with the shop.
async function accountChatOf(shopId: string, userId: string): Promise<Chat> {
  const chat = await accountChat(shopId, userId)
  return { id: chat.id, shopId }
}

type World = { storage: MemoryObjectStorage }

// The fake object store, chat on, and the limiter keys deleted after each test.
function useWorld(group: Group): World {
  const world = {} as World
  // A send queues the check of a reply email.
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
    resetChatEnabledCache()
    const made = fakeObjectStorage()
    world.storage = made.fake
    return () => made.restore()
  })
  group.each.teardown(async () => {
    await forgetMade()
    await forgetChatGuests()
    await forgetViews()
  })
  return world
}

// Every header, as one text, to look for what must not be in any.
function headerText(viewed: Viewed) {
  const lines: string[] = []
  viewed.headers.forEach((value, name) => lines.push(`${name}: ${value}`))
  return lines.join('\n')
}

// What a store key looks like, and what the fake store's address looks like: neither may leave the server.
function assertNoKey(
  assert: Assert,
  text: string,
  photo: { shopId: string; id: string },
  label = ''
) {
  for (const needle of [
    `chat/${photo.shopId}`,
    'chat-uploads',
    `${photo.shopId}/${photo.id}`,
    'storage.test',
    'X-Amz',
  ]) {
    assert.notInclude(text, needle, `${label}: ${needle}`)
  }
}

// 200: the private copy's bytes and the headers of 06 §13.8 "What an opened photo carries".
function assertPicture(
  assert: Assert,
  viewed: Viewed,
  photo: SentPhoto,
  size: ChatPhotoSize,
  label = ''
) {
  assert.equal(viewed.status, 200, `${label}: ${viewed.body.toString('utf8').slice(0, 200)}`)
  assert.isTrue(viewed.body.equals(photo.bytes[size]), `${label}: the bytes are the ${size} copy's`)
  assert.equal(viewed.body.subarray(0, 4).toString('latin1'), 'RIFF', `${label}: a WebP`)
  assert.equal(viewed.body.subarray(8, 12).toString('latin1'), 'WEBP', `${label}: a WebP`)
  assert.equal(viewed.headers.get('content-type'), 'image/webp', label)
  assert.equal(viewed.headers.get('content-length'), String(photo.bytes[size].length), label)
  assert.equal(viewed.headers.get('content-disposition'), 'inline', label)
  assert.equal(viewed.headers.get('cache-control'), 'private, no-cache', label)
  assert.equal(viewed.headers.get('etag'), etagOf(photo.id, size), label)
  assert.equal(viewed.headers.get('x-content-type-options'), 'nosniff', label)
  assert.lengthOf(chatCookies({ headers: viewed.headers }), 0, `${label}: no chat cookie`)
  assertNoKey(assert, headerText(viewed), photo, label)
}

// 304: no body, the same two headers, and nothing that says what the picture is.
function assertNotModified(
  assert: Assert,
  viewed: Viewed,
  photo: SentPhoto,
  size: ChatPhotoSize,
  label = ''
) {
  assert.equal(viewed.status, 304, `${label}: ${viewed.body.toString('utf8').slice(0, 200)}`)
  assert.lengthOf(viewed.body, 0, label)
  assert.equal(viewed.headers.get('cache-control'), 'private, no-cache', label)
  assert.equal(viewed.headers.get('etag'), etagOf(photo.id, size), label)
  assert.isNull(viewed.headers.get('content-type'), label)
  assert.isNull(viewed.headers.get('content-disposition'), label)
  assert.lengthOf(chatCookies({ headers: viewed.headers }), 0, `${label}: no chat cookie`)
}

/*
 * A refusal is a problem that is never cached, never a 304, with no tag and no `dn_chat` cookie set,
 * renewed or cleared. Its `Cache-Control` is exactly the problem handler's `no-store` (06 §5.1), the
 * one every API refusal has, and never a word of the picture's own.
 */
function assertRefusal(assert: Assert, viewed: Viewed, status: number, code: string, label = '') {
  assert.equal(viewed.status, status, `${label}: ${viewed.body.toString('utf8').slice(0, 200)}`)
  assert.equal(viewed.headers.get('content-type'), 'application/problem+json; charset=utf-8', label)
  const cache = viewed.headers.get('cache-control') ?? ''
  assert.equal(cache, 'no-store', label)
  for (const word of ['no-cache', 'max-age', 'public']) assert.notInclude(cache, word, label)
  assert.isNull(viewed.headers.get('etag'), label)
  assert.lengthOf(chatCookies({ headers: viewed.headers }), 0, `${label}: no chat cookie`)
  assert.equal((JSON.parse(viewed.body.toString('utf8')) as { code: string }).code, code, label)
}

/*
 * Runs `run`, which asks for refusals, between two snapshots of the tables a view could write, and
 * fails when they differ: a refused view, like an opened one, writes nothing. The fixtures of the
 * test are made before, and anything the test itself changes goes outside.
 */
async function writingNothing<T>(assert: Assert, label: string, run: () => Promise<T>): Promise<T> {
  const before = await snapshot()
  const result = await run()
  assert.deepEqual(await snapshot(), before, `${label}: nothing was written`)
  return result
}

// The body of an unknown ID, which every refusal of a photo the caller may not open must equal.
async function unknownBody(assert: Assert, reader: Reader) {
  const unknown = await reader.open(randomUUID(), 'thumb')
  assertRefusal(assert, unknown, 404, 'NOT_FOUND', 'the control')
  return problemOf(unknown)
}

/*
 * The photo is closed to `reader`: both sizes, with the exact address and with the tag, are 404 with
 * the body of an unknown ID, never a 304, with nothing read from the store and nothing written.
 */
async function assertClosed(
  assert: Assert,
  reader: Reader,
  photoId: string,
  world: World,
  label: string,
  options: Omit<OpenOptions, 'etag'> = {}
) {
  const reads = world.storage.reads.length
  await writingNothing(assert, label, async () => {
    const baseline = await unknownBody(assert, reader)
    for (const size of CHAT_PHOTO_SIZES) {
      for (const etag of [undefined, etagOf(photoId, size)]) {
        const text = `${label}, ${size}, ${etag ? 'with the tag' : 'exact'}`
        const viewed = await reader.open(photoId, size, { ...options, etag })
        assertRefusal(assert, viewed, 404, 'NOT_FOUND', text)
        assert.deepEqual(problemOf(viewed), baseline, `${text}: the body of an unknown ID`)
      }
    }
  })
  assert.lengthOf(world.storage.reads, reads, `${label}: nothing was read from the store`)
}

// A seller's own sign-in whose `seller_seen_at` is two hours old, which a view must not move (docs/07 §3.4).
router.get('/__test__/chat-photo-views/sign-in/:id', async (ctx) => {
  const user = await User.findOrFail(ctx.params.id)
  await user.refresh()
  await startSession(ctx, user, user.securityStamp)
  ctx.session.put(SESSION_KEYS.sellerSeenAt, new Date(Date.now() - 2 * 3_600_000).toISOString())
  return { session_id: ctx.session.sessionId }
})

// `seller_seen_at` as the session row holds it.
async function sellerSeenAt(sessionId: string) {
  const row = await db.from('sessions').where('id', sessionId).first()
  const data = new MessageBuilder().verify<Record<string, unknown>>(row.data, row.id)
  return String(data?.seller_seen_at)
}

// A chat and a photo that a reader of another shop has no business with.
async function someoneElsesPhoto(world: World, side: Side = 'customer') {
  const shop = await createOwnerShop()
  const chat = await accountChatOf(shop.shopId, await insertUser())
  return sentPhoto(world.storage, chat, side)
}

test.group('T-SEC-049 who opens a photo', (group) => {
  const world = useWorld(group)

  for (const { name, make } of READERS) {
    test(`T-SEC-049 ${name} opens both sizes of a photo of either side, exact and with its tag, and writes nothing`, async ({
      assert,
    }) => {
      const reader = await make()
      const fromCustomer = await sentPhoto(world.storage, reader.chat, 'customer')
      const fromShop = await sentPhoto(world.storage, reader.chat, 'shop')
      const before = await snapshot()

      for (const photo of [fromCustomer, fromShop]) {
        for (const size of CHAT_PHOTO_SIZES) {
          const label = `${photo.side}'s photo, ${size}`
          const reads = world.storage.reads.length
          const opened = await reader.open(photo.id, size)
          assertPicture(assert, opened, photo, size, label)
          assert.lengthOf(world.storage.reads, reads + 1, `${label}: one read`)
          assert.equal(world.storage.reads[reads], copyKeyOf(photo, size), label)

          const cached = await reader.open(photo.id, size, { etag: etagOf(photo.id, size) })
          assertNotModified(assert, cached, photo, size, `${label}, with its tag`)
          assert.lengthOf(world.storage.reads, reads + 1, `${label}: a 304 asks no storage`)
        }
      }
      assert.notDeepEqual(fromCustomer.bytes.thumb, fromCustomer.bytes.full, 'the two sizes differ')
      assert.deepEqual(await snapshot(), before, 'a view writes nothing')
      assert.lengthOf(world.storage.written, 0)
      assert.lengthOf(world.storage.deleted, 0)
      assert.lengthOf(world.storage.presigned, 0)
    })

    test(`T-SEC-049 ${name} opens a photo while chat is off and the shop is suspended, in either mode`, async ({
      assert,
    }) => {
      const reader = await make()
      const photo = await sentPhoto(world.storage, reader.chat, 'customer')
      await setSetting('chat_enabled', false)
      resetChatEnabledCache()
      for (const mode of ['fulfill_existing', 'frozen'] as const) {
        await setShopStatus(reader.shopId, 'suspended', mode)
        for (const size of CHAT_PHOTO_SIZES) {
          assertPicture(assert, await reader.open(photo.id, size), photo, size, `${mode}, ${size}`)
          assertNotModified(
            assert,
            await reader.open(photo.id, size, { etag: etagOf(photo.id, size) }),
            photo,
            size,
            `${mode}, ${size}, with the tag`
          )
        }
      }
    })
  }

  test('T-SEC-049 a photo of the reader’s own other chat opens under that chat and is closed under this one', async ({
    assert,
  }) => {
    for (const { make } of READERS) {
      const reader = await make()
      const second = await reader.another()
      const photo = await sentPhoto(world.storage, second, 'customer')
      const label = reader.name
      assertPicture(
        assert,
        await reader.open(photo.id, 'thumb', { conversationId: second.id }),
        photo,
        'thumb',
        `${label}: under its own chat`
      )
      await assertClosed(assert, reader, photo.id, world, `${label}: under the other chat`)
    }
  })

  test('T-SEC-049 another account is refused a photo of a chat it does not reach', async ({
    assert,
  }) => {
    const owner = await accountReader()
    const photo = await sentPhoto(world.storage, owner.chat, 'customer')
    const other = await accountReader()
    await assertClosed(assert, other, photo.id, world, 'another account', {
      conversationId: owner.chat.id,
    })
    assertPicture(assert, await owner.open(photo.id, 'full'), photo, 'full', 'the account itself')
  })

  test('T-SEC-049 another guest browser is refused a photo of a chat it did not start, nor verified, nor opened by a link', async ({
    assert,
  }) => {
    const owner = await guestReader()
    const photo = await sentPhoto(world.storage, owner.chat, 'shop')
    const other = await guestReader()
    await assertClosed(assert, other, photo.id, world, 'another guest browser', {
      conversationId: owner.chat.id,
    })
    // A browser that has verified some other email, and one whose link opened another chat, are no better off.
    const verified = await verifiedReader()
    await assertClosed(assert, verified, photo.id, world, 'a browser with another email', {
      conversationId: owner.chat.id,
    })
    const linked = await linkReader()
    await assertClosed(assert, linked, photo.id, world, 'a browser with another chat’s link', {
      conversationId: owner.chat.id,
    })
    assertPicture(assert, await owner.open(photo.id, 'thumb'), photo, 'thumb', 'the browser itself')
  })

  test('T-SEC-049 another shop’s owner is refused, under their own slug and under the chat’s', async ({
    assert,
  }) => {
    const customerSide = await accountReader()
    const photo = await sentPhoto(world.storage, customerSide.chat, 'customer')
    const stranger = await memberReader('owner')
    await assertClosed(assert, stranger, photo.id, world, 'under their own slug', {
      conversationId: customerSide.chat.id,
    })
    await assertClosed(assert, stranger, photo.id, world, 'under the chat’s slug', {
      conversationId: customerSide.chat.id,
      slug: customerSide.slug,
    })
    // A member of the chat's shop opens it: the refusal is the scope, not the photo.
    const member = await memberReader('manager')
    const own = await sentPhoto(world.storage, member.chat, 'customer')
    assertPicture(assert, await member.open(own.id, 'thumb'), own, 'thumb', 'a member of its shop')
  })

  test('T-SEC-049 the browser that started a chat is refused once another browser took it over, and the one that took it keeps it', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const email = `taken-${randomUUID()}@example.com`
    const first = await chatGuest()
    const second = await chatGuest({ verified_email: email, verified_at: db.raw('now()') })
    const chat = await guestChat(shop.shopId, { started_visitor_id: first.id, guest_email: email })
    const target = { id: chat.id, shopId: shop.shopId }
    const asFirst = customerReader(
      'the first',
      shop,
      first.client,
      first.token,
      target,
      async () => target,
      first.hash.toString('hex')
    )
    const asSecond = customerReader(
      'the second',
      shop,
      second.client,
      second.token,
      target,
      async () => target,
      second.hash.toString('hex')
    )
    const photo = await sentPhoto(world.storage, target, 'shop')

    assertPicture(
      assert,
      await asFirst.open(photo.id, 'thumb'),
      photo,
      'thumb',
      'before: the starter'
    )
    assertPicture(
      assert,
      await asSecond.open(photo.id, 'thumb'),
      photo,
      'thumb',
      'before: the email'
    )
    // The take-over of docs/07 §4.6, made by the real send: the browser that has proved the email
    // writes in the chat, and the chat becomes its own in the same step.
    const sent = await callWith(
      second.client,
      second.token,
      'POST',
      `${CHATS}/${chat.id}/messages`,
      {
        client_message_id: randomUUID(),
        body: 'Yes, this is my chat.',
      }
    )
    assert.equal(sent.status, 201, sent.text)
    const taken = await db.from('conversations').where('id', chat.id).firstOrFail()
    assert.equal(taken.started_visitor_id, second.id, 'the send took the chat over')

    await assertClosed(assert, asFirst, photo.id, world, 'the browser that started it')
    assertPicture(assert, await asSecond.open(photo.id, 'full'), photo, 'full', 'after: the taker')
  })

  test('T-SEC-049 every guest browser is refused once the chat moved into an account, and the account opens it', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    // The account's verified address is the chats' address, which is what the move looks for.
    const { user, client } = await customer()
    const email = user.email
    const starter = await chatGuest()
    const verified = await chatGuest({ verified_email: email, verified_at: db.raw('now()') })
    const linked = await chatGuest()
    const chat = await guestChat(shop.shopId, {
      started_visitor_id: starter.id,
      guest_email: email,
    })
    await db.table('chat_visitor_openings').insert({
      visitor_id: linked.id,
      conversation_id: chat.id,
      expires_at: db.raw(`now() + interval '1 day'`),
    })
    const target = { id: chat.id, shopId: shop.shopId }
    const guests = [starter, verified, linked].map((guest, index) =>
      customerReader(
        `guest ${index}`,
        shop,
        guest.client,
        guest.token,
        target,
        async () => target,
        guest.hash.toString('hex')
      )
    )
    const account = customerReader(
      'the account',
      shop,
      client,
      undefined,
      target,
      async () => target,
      user.id
    )
    const photo = await sentPhoto(world.storage, target, 'customer')
    for (const guest of guests) {
      assertPicture(
        assert,
        await guest.open(photo.id, 'thumb'),
        photo,
        'thumb',
        `${guest.name} before`
      )
    }

    // The move of chat part C3, made by the real action that a sign-in and a confirmation call.
    assert.deepEqual(await adoptGuestConversations(user.id), { moved: 1 })
    const moved = await db.from('conversations').where('id', chat.id).firstOrFail()
    assert.equal(moved.customer_user_id, user.id)
    assert.isNull(moved.started_visitor_id)
    assert.isNull(moved.guest_email)

    for (const guest of guests) {
      await assertClosed(assert, guest, photo.id, world, `${guest.name} after the move`)
    }
    assertPicture(assert, await account.open(photo.id, 'full'), photo, 'full', 'the account')
  })

  test('T-SEC-049 a browser whose link has run out is refused', async ({ assert }) => {
    const shop = await createOwnerShop()
    const guest = await chatGuest()
    const chat = await openLink(guest.id, shop.shopId)
    const reader = customerReader(
      'linked',
      shop,
      guest.client,
      guest.token,
      chat,
      async () => chat,
      guest.hash.toString('hex')
    )
    const photo = await sentPhoto(world.storage, chat, 'shop')
    assertPicture(
      assert,
      await reader.open(photo.id, 'thumb'),
      photo,
      'thumb',
      'while the link lasts'
    )

    await db
      .from('chat_visitor_openings')
      .where({ visitor_id: guest.id, conversation_id: chat.id })
      .update({ expires_at: db.raw(`now() - interval '1 minute'`) })

    await assertClosed(assert, reader, photo.id, world, 'after the link ran out')
  })

  for (const { name, make } of READERS) {
    test(`T-SEC-049 ${name} is refused a photo of another conversation, a photo that no message holds, one removed by hand, a product image and an unknown ID`, async ({
      assert,
    }) => {
      const reader = await make()
      const label = reader.name

      // A photo of some other shop's chat, asked under the reader's own conversation.
      const foreign = await someoneElsesPhoto(world)
      await assertClosed(assert, reader, foreign.id, world, `${label}: another shop's photo`)

      // Not sent yet: the picture opens for nobody, its sender included, with both copies in the store.
      for (const side of ['customer', 'shop'] as const) {
        const unsent = await unsentPhoto(world.storage, reader.chat, side)
        await assertClosed(
          assert,
          reader,
          unsent.id,
          world,
          `${label}: a photo of the ${side} not sent`
        )
      }

      // Removed by hand: its row is gone, its message stays, the copies may still be in the store.
      const removed = await sentPhoto(world.storage, reader.chat, 'customer')
      assertPicture(
        assert,
        await reader.open(removed.id, 'thumb'),
        removed,
        'thumb',
        `${label}: before`
      )
      await db.from('conversation_photos').where('media_asset_id', removed.id).delete()
      assert.isNotNull(
        await db.from('conversation_messages').where('id', removed.messageId).first()
      )
      await assertClosed(assert, reader, removed.id, world, `${label}: removed by hand`)

      // A product image's ID is no chat photo, and an unknown one is none.
      const product = await readyAsset(reader.shopId, await insertUser(), 800)
      await assertClosed(assert, reader, product, world, `${label}: a product image`)
      await assertClosed(assert, reader, randomUUID(), world, `${label}: an unknown ID`)
    })
  }

  test('T-SEC-049 a message with two photos shows each with its own copies, and a conversation that does not exist is the same 404', async ({
    assert,
  }) => {
    const reader = await accountReader()
    const messageId = await photoMessage(reader.chat, 'customer', 2)
    const first = await sentPhoto(world.storage, reader.chat, 'customer', {
      messageId,
      position: 1,
    })
    const second = await sentPhoto(world.storage, reader.chat, 'customer', {
      messageId,
      position: 2,
    })
    assertPicture(assert, await reader.open(first.id, 'thumb'), first, 'thumb', 'the first')
    assertPicture(assert, await reader.open(second.id, 'full'), second, 'full', 'the second')
    assert.notDeepEqual(first.bytes.thumb, second.bytes.thumb, 'each photo has copies of its own')
    await assertClosed(assert, reader, first.id, world, 'a conversation that does not exist', {
      conversationId: randomUUID(),
    })
  })
})

test.group('T-SEC-049 the caller, and the order of the checks', (group) => {
  const world = useWorld(group)

  test('T-SEC-049 no cookie, a made-up one and a malformed one are 401 with no dn_chat cookie set, renewed or cleared, each taking a point of chat_guest_ip and none of chat_photo_view, and writing nothing', async ({
    assert,
  }) => {
    const owner = await guestReader()
    const photo = await sentPhoto(world.storage, owner.chat, 'customer')
    const nobody = await visitor()
    const network = clientNetwork(nobody.ip)
    const madeUp = newChatToken()
    const madeUpHex = (chatTokenHash(madeUp) as Buffer).toString('hex')
    viewedBy(madeUpHex)
    const path = owner.address(photo.id, 'thumb')

    let points = 0
    await writingNothing(assert, 'the 401', async () => {
      for (const token of [null, madeUp, 'not-a-token', '']) {
        for (const etag of [undefined, etagOf(photo.id, 'thumb')]) {
          const viewed = await openPicture(nobody, path, { token, etag })
          assertRefusal(assert, viewed, 401, 'UNAUTHENTICATED', `${token}: ${etag ?? 'exact'}`)
          points += 1
          assert.equal(await pointsOf('chat_guest_ip', network), points)
        }
      }
    })
    assert.isNull(await pointsOf('chat_photo_view', madeUpHex))
    assert.isNull(await pointsOf('chat_guest', madeUpHex))
    assert.lengthOf(world.storage.reads, 0)
  })

  test('T-SEC-049 after closeGuestChats the old dn_chat cookie is 401 on every address of the photo, exact and with its tag, and takes a point of chat_guest_ip', async ({
    assert,
  }) => {
    const reader = await guestReader()
    const photo = await sentPhoto(world.storage, reader.chat, 'customer')
    assertPicture(assert, await reader.open(photo.id, 'thumb'), photo, 'thumb', 'before')

    const closed = await callWith(
      reader.client,
      reader.token as string,
      'DELETE',
      '/api/v1/conversations/browser'
    )
    assert.equal(closed.status, 204, closed.text)
    const network = clientNetwork(reader.client.ip)
    assert.isNull(await pointsOf('chat_guest_ip', network), 'the close took a point of chat_guest')

    // The close itself deleted the browser's row; what the views do after it is nothing.
    await writingNothing(assert, 'the 401 after the close', async () => {
      for (const size of CHAT_PHOTO_SIZES) {
        for (const etag of [undefined, etagOf(photo.id, size)]) {
          const viewed = await reader.open(photo.id, size, { etag })
          assertRefusal(assert, viewed, 401, 'UNAUTHENTICATED', `${size}: ${etag ?? 'exact'}`)
        }
      }
    })
    assert.equal(await pointsOf('chat_guest_ip', network), 4)
    assert.lengthOf(world.storage.reads, 1, 'only the view before the close read a copy')
  })

  test('T-SEC-049 a signed-in reader takes its own point whatever chat cookie the browser holds, and no spent guest limit refuses it', async ({
    assert,
  }) => {
    const reader = await accountReader()
    const photo = await sentPhoto(world.storage, reader.chat, 'customer')
    const stale = await chatVisitor()
    const staleHex = stale.hash.toString('hex')
    const network = clientNetwork(reader.client.ip)
    await rateLimiter('chat_guest').set(rateLimitKey('chat_guest', staleHex), 300, '1 minute')
    await rateLimiter('chat_guest_ip').set(rateLimitKey('chat_guest_ip', network), 60, '1 minute')

    const path = reader.address(photo.id, 'thumb')
    for (const token of [stale.token, newChatToken(), null]) {
      const viewed = await openPicture(reader.client, path, { token })
      assertPicture(assert, viewed, photo, 'thumb', `cookie ${token}`)
    }
    assert.equal(await pointsOf('chat_photo_view', reader.limitKey), 3)
    assert.isNull(await pointsOf('api_user', reader.limitKey))
    assert.equal(
      await pointsOf('chat_guest', staleHex),
      300,
      'the browser’s own point was not taken'
    )
    assert.equal(await pointsOf('chat_guest_ip', network), 60, 'the network’s was not taken')
  })

  test('T-SEC-049 an unknown browser at its chat_guest_ip limit is 429 before the 401, and a known browser at its chat_photo_view limit is 429 before the query', async ({
    assert,
  }) => {
    const owner = await guestReader()
    const photo = await sentPhoto(world.storage, owner.chat, 'customer')
    const nobody = await visitor()
    const ipKey = rateLimitKey('chat_guest_ip', clientNetwork(nobody.ip))
    await rateLimiter('chat_guest_ip').set(ipKey, 59, '1 minute')
    const path = owner.address(photo.id, 'thumb')
    await writingNothing(assert, 'the 401 and the 429', async () => {
      assertRefusal(
        assert,
        await openPicture(nobody, path, { token: null }),
        401,
        'UNAUTHENTICATED',
        'the 60th'
      )
      for (const token of [null, newChatToken()]) {
        const refused = await openPicture(nobody, `${path}?x=1`, { token })
        assertRefusal(assert, refused, 429, 'RATE_LIMITED', 'past the limit')
        assert.isNotNull(refused.headers.get('retry-after'))
      }

      const key = rateLimitKey('chat_photo_view', owner.limitKey)
      await rateLimiter('chat_photo_view').set(key, 599, '1 minute')
      assertPicture(assert, await owner.open(photo.id, 'thumb'), photo, 'thumb', 'the 600th')
      const refused = await owner.open(photo.id, 'thumb', { query: '?x=1' })
      assertRefusal(assert, refused, 429, 'RATE_LIMITED', 'the 601st, with a query')
      assert.isNotNull(refused.headers.get('retry-after'))
    })
  })

  for (const { name, make } of READERS) {
    test(`T-SEC-049 ${name} takes a point of chat_photo_view a view, a 304 and a refusal included, and none of api_user, chat_guest or chat_guest_ip, and the 601st is 429`, async ({
      assert,
    }) => {
      const reader = await make()
      const photo = await sentPhoto(world.storage, reader.chat, 'customer')
      const network = clientNetwork(reader.client.ip)

      await writingNothing(assert, reader.name, async () => {
        assert.equal(await statusOf(reader.open(photo.id, 'thumb')), 200)
        assert.equal(
          await statusOf(reader.open(photo.id, 'thumb', { etag: etagOf(photo.id, 'thumb') })),
          304
        )
        assert.equal(await statusOf(reader.open(randomUUID(), 'thumb')), 404)
        assert.equal(await pointsOf('chat_photo_view', reader.limitKey), 3)
        assert.isNull(await pointsOf('api_user', reader.limitKey))
        assert.isNull(await pointsOf('chat_guest', reader.limitKey))
        assert.isNull(await pointsOf('chat_guest_ip', network))

        // 599 taken: the 600th passes, as a 304 does, and the 601st is refused, whatever it asks.
        const key = rateLimitKey('chat_photo_view', reader.limitKey)
        await rateLimiter('chat_photo_view').set(key, 599, '1 minute')
        const last = await reader.open(photo.id, 'full', { etag: etagOf(photo.id, 'full') })
        assertNotModified(assert, last, photo, 'full', 'the 600th')
        for (const options of [{}, { etag: etagOf(photo.id, 'full') }, { query: '?x=1' }]) {
          const refused = await reader.open(photo.id, 'full', options)
          assertRefusal(assert, refused, 429, 'RATE_LIMITED', 'the 601st')
          assert.isNotNull(refused.headers.get('retry-after'))
        }
      })
      assert.lengthOf(world.storage.reads, 1, 'only the first view read a copy')
    })
  }

  test('T-SEC-049 a query string is 400 for a photo the caller may see and for one they may not, after the 401 and before the lookup', async ({
    assert,
  }) => {
    for (const { name, make } of READERS) {
      const reader = await make()
      const photo = await sentPhoto(world.storage, reader.chat, 'customer')
      const foreign = await someoneElsesPhoto(world)
      await writingNothing(assert, `${name}: the 400`, async () => {
        for (const query of ['?v=1', '?size=full', '?a=1&a=2', '?cursor=']) {
          const seen = await reader.open(photo.id, 'thumb', {
            query,
            etag: etagOf(photo.id, 'thumb'),
          })
          const unseen = await reader.open(foreign.id, 'thumb', { query })
          const unknown = await reader.open(randomUUID(), 'full', { query })
          for (const viewed of [seen, unseen, unknown]) {
            assertRefusal(assert, viewed, 400, 'INVALID_QUERY_PARAMETER', `${name}: ${query}`)
          }
        }
      })
    }
    assert.lengthOf(world.storage.reads, 0, 'a query reads nothing')

    // Nobody, with a query: the 401 comes first.
    const nobody = await visitor()
    const owner = await guestReader()
    const photo = await sentPhoto(world.storage, owner.chat, 'customer')
    await writingNothing(assert, 'nobody, with a query', async () => {
      const refused = await openPicture(nobody, `${owner.address(photo.id, 'thumb')}?v=1`, {
        token: null,
      })
      assertRefusal(assert, refused, 401, 'UNAUTHENTICATED', 'nobody, with a query')
    })
  })

  test('T-SEC-049 a catalog_editor and a viewer are 403 before any lookup, for a photo, an unknown ID and another shop’s, and take their point', async ({
    assert,
  }) => {
    for (const role of ['catalog_editor', 'viewer'] as const) {
      const reader = await memberReader(role)
      const photo = await sentPhoto(world.storage, reader.chat, 'customer')
      const foreign = await someoneElsesPhoto(world)
      await writingNothing(assert, `${role}: the 403 and the 429`, async () => {
        for (const [label, id, conversationId] of [
          ['its own photo', photo.id, undefined],
          ['another shop’s photo', foreign.id, foreign.conversationId],
          ['an unknown ID', randomUUID(), randomUUID()],
        ] as const) {
          for (const etag of [undefined, etagOf(id, 'thumb')]) {
            const viewed = await reader.open(id, 'thumb', { conversationId, etag })
            assertRefusal(assert, viewed, 403, 'FORBIDDEN', `${role}: ${label}`)
            assert.notInclude(viewed.body.toString('utf8'), id, `${role}: names no ID`)
          }
        }
        assert.equal(await pointsOf('chat_photo_view', reader.limitKey), 6)

        // At the limit the 429 comes before the 403.
        await rateLimiter('chat_photo_view').set(
          rateLimitKey('chat_photo_view', reader.limitKey),
          600,
          '1 minute'
        )
        assertRefusal(
          assert,
          await reader.open(photo.id, 'thumb'),
          429,
          'RATE_LIMITED',
          `${role} at its limit`
        )
      })
    }
    assert.lengthOf(world.storage.reads, 0)
  })

  test('T-SEC-049 a nobody and a stranger to the shop are refused on the shop’s address, a closed shop is 403 SHOP_NOT_ACTIVE, and no refusal reads a copy', async ({
    assert,
  }) => {
    const member = await memberReader('manager')
    const photo = await sentPhoto(world.storage, member.chat, 'customer')
    const path = member.address(photo.id, 'thumb')

    const stranger = await memberReader('owner')
    const account = await accountReader()
    await writingNothing(assert, 'the shop’s refusals', async () => {
      const nobody = await openPicture({ browser: testBrowser(), ip: randomIPv4() }, path)
      assertRefusal(assert, nobody, 401, 'UNAUTHENTICATED', 'no session')

      const viaStranger = await openPicture(stranger.client, path)
      assertRefusal(assert, viaStranger, 404, 'NOT_FOUND', 'a user who is no member')

      // A customer's session is no member's.
      const viaCustomer = await openPicture(account.client, path)
      assertRefusal(assert, viaCustomer, 404, 'NOT_FOUND', 'a customer')
    })

    await setShopStatus(member.shopId, 'closed')
    await writingNothing(assert, 'a closed shop', async () => {
      const closed = await member.open(photo.id, 'thumb')
      assertRefusal(assert, closed, 403, 'SHOP_NOT_ACTIVE', 'a closed shop')
    })
    assert.lengthOf(world.storage.reads, 0)
  })

  test('T-SEC-049 a suspended account is 403 ACCOUNT_SUSPENDED before any point and any lookup, and shows nothing of the photo', async ({
    assert,
  }) => {
    const reader = await accountReader()
    const photo = await sentPhoto(world.storage, reader.chat, 'customer')
    await db.from('users').where('id', reader.limitKey).update({ status: 'suspended' })

    const refused = await writingNothing(assert, 'a suspended account', () =>
      reader.open(photo.id, 'thumb')
    )
    assertRefusal(assert, refused, 403, 'ACCOUNT_SUSPENDED', 'a suspended account')
    assert.notInclude(refused.body.toString('utf8'), photo.id)
    assert.isNull(await pointsOf('chat_photo_view', reader.limitKey))
    assert.lengthOf(world.storage.reads, 0)
  })

  test('T-SEC-049 a size other than thumb and full is 404 for every reader, with nothing read, and a path that is no photo is 404 too', async ({
    assert,
  }) => {
    for (const { make } of READERS) {
      const reader = await make()
      const photo = await sentPhoto(world.storage, reader.chat, 'customer')
      await writingNothing(assert, `${reader.name}: the wrong sizes`, async () => {
        for (const size of [
          'original',
          'medium',
          'THUMB',
          'Full',
          'thumb.webp',
          'thumb%2F',
          '1',
          'full/x',
        ]) {
          const viewed = await reader.open(photo.id, size, { etag: etagOf(photo.id, 'thumb') })
          assertRefusal(assert, viewed, 404, 'NOT_FOUND', `${reader.name}: ${size}`)
        }
      })
      // The two sizes still open, so the refusals were the matcher's.
      assertPicture(assert, await reader.open(photo.id, 'thumb'), photo, 'thumb', reader.name)
    }
  })
})

test.group('T-SEC-049 the tag, the store, and what a view leaves behind', (group) => {
  const world = useWorld(group)

  test('T-SEC-049 If-None-Match: the tag, a weak tag and a list that holds it are 304; another tag and * are 200', async ({
    assert,
  }) => {
    for (const { make } of READERS) {
      const reader = await make()
      const photo = await sentPhoto(world.storage, reader.chat, 'customer')
      const other = await sentPhoto(world.storage, reader.chat, 'shop')
      const tag = etagOf(photo.id, 'thumb')
      const label = reader.name
      const reads = world.storage.reads.length

      for (const header of [
        tag,
        `W/${tag}`,
        `"x", ${tag}`,
        `${tag}, "x"`,
        `W/"x",W/${tag}`,
        `  ${tag}  `,
        `${etagOf(other.id, 'thumb')}, ${tag}, ${etagOf(other.id, 'full')}`,
      ]) {
        const viewed = await reader.open(photo.id, 'thumb', { etag: header })
        assertNotModified(assert, viewed, photo, 'thumb', `${label}: ${header}`)
      }
      assert.lengthOf(world.storage.reads, reads, `${label}: no 304 asked the store`)

      for (const header of [
        '*',
        '"*"',
        'W/*',
        etagOf(photo.id, 'full'),
        etagOf(other.id, 'thumb'),
        tag.slice(1, -1),
        `"x", "y"`,
        '""',
        '',
      ]) {
        const viewed = await reader.open(photo.id, 'thumb', { etag: header })
        assertPicture(assert, viewed, photo, 'thumb', `${label}: ${JSON.stringify(header)}`)
      }
      // `full` is not `thumb`: the tag of one size is no tag of the other.
      assertPicture(
        assert,
        await reader.open(photo.id, 'full', { etag: tag }),
        photo,
        'full',
        label
      )
    }
  })

  test('T-SEC-049 a copy that is gone from storage is 404 without the tag and 304 with it, which asks no storage', async ({
    assert,
  }) => {
    for (const { make } of READERS) {
      const reader = await make()
      const photo = await sentPhoto(world.storage, reader.chat, 'customer')
      const baseline = await unknownBody(assert, reader)
      assert.isTrue(loseCopy(world.storage, photo, 'thumb'))
      const reads = world.storage.reads.length

      const gone = await reader.open(photo.id, 'thumb')
      assertRefusal(assert, gone, 404, 'NOT_FOUND', `${reader.name}: without the tag`)
      assert.deepEqual(problemOf(gone), baseline, 'the body of an unknown ID')
      assert.lengthOf(world.storage.reads, reads + 1, 'the read was asked')

      const cached = await reader.open(photo.id, 'thumb', { etag: etagOf(photo.id, 'thumb') })
      assertNotModified(assert, cached, photo, 'thumb', `${reader.name}: with the tag`)
      assert.lengthOf(world.storage.reads, reads + 1, 'the 304 asked nothing')

      // The other copy is still there.
      assertPicture(assert, await reader.open(photo.id, 'full'), photo, 'full', reader.name)
    }
  })

  test('T-SEC-049 a store that does not answer is 503 PROVIDER_UNAVAILABLE with Retry-After, never cached, and a 304 asks it nothing', async ({
    assert,
  }) => {
    for (const { make } of READERS) {
      const reader = await make()
      const photo = await sentPhoto(world.storage, reader.chat, 'customer')
      world.storage.failNext(new ProviderUnavailableError('s3', 'read'))

      // The tag is answered first, and leaves the failure armed: a 304 asked the store nothing.
      const cached = await reader.open(photo.id, 'thumb', { etag: etagOf(photo.id, 'thumb') })
      assertNotModified(assert, cached, photo, 'thumb', `${reader.name}: with the tag`)
      const down = await reader.open(photo.id, 'thumb')
      assertRefusal(assert, down, 503, 'PROVIDER_UNAVAILABLE', `${reader.name}: the store is down`)
      assert.equal(down.headers.get('retry-after'), '30')
      assertNoKey(assert, `${headerText(down)}\n${down.body.toString('utf8')}`, photo, 'the 503')

      // The store is back: the same address opens, and nothing changed meanwhile.
      assertPicture(
        assert,
        await reader.open(photo.id, 'thumb'),
        photo,
        'thumb',
        `${reader.name}: back`
      )
    }
  })

  test('T-SEC-049 a view leaves the guest’s last_seen_at, the seller’s seller_seen_at and every row as they were, and renews no chat cookie', async ({
    assert,
  }) => {
    const guest = await guestReader()
    const photo = await sentPhoto(world.storage, guest.chat, 'shop')
    const hash = chatTokenHash(guest.token) as Buffer
    await db
      .from('chat_visitors')
      .where('token_hash', hash)
      .update({ last_seen_at: db.raw(`now() - interval '2 days'`) })
    const seenAt = async () => {
      const rows = await db
        .from('chat_visitors')
        .where('token_hash', hash)
        .select(db.raw('last_seen_at::text AS seen'))
      return rows[0].seen as string
    }
    const seenBefore = await seenAt()
    const before = await snapshot()
    for (const etag of [undefined, etagOf(photo.id, 'full')]) {
      const viewed = await guest.open(photo.id, 'full', { etag })
      assert.include([200, 304], viewed.status)
      // The session's own cookie rides every answer; the chat cookie is a write's to renew.
      assert.lengthOf(chatCookies({ headers: viewed.headers }), 0, 'a view renews no chat cookie')
    }
    assert.equal(await seenAt(), seenBefore, 'last_seen_at')
    assert.deepEqual(await snapshot(), before)

    // A member's view: the session's `seller_seen_at` is two hours old, and stays so.
    const shop = await createOwnerShop()
    const chat = await accountChatOf(shop.shopId, await insertUser())
    const seller = await sentPhoto(world.storage, chat, 'customer')
    const browser = testBrowser()
    const signedIn = await browser.request(`/__test__/chat-photo-views/sign-in/${shop.ownerId}`)
    assert.equal(signedIn.status, 200)
    const { session_id: sessionId } = (await signedIn.json()) as { session_id: string }
    viewedBy(shop.ownerId)
    const start = await sellerSeenAt(sessionId)
    const client: Guest = { browser, ip: randomIPv4() }
    for (const etag of [undefined, etagOf(seller.id, 'thumb')]) {
      const viewed = await openPicture(
        client,
        shopAddress(shop.slug, seller.id, 'thumb', chat.id),
        {
          etag,
        }
      )
      assert.include([200, 304], viewed.status)
    }
    assert.equal(await sellerSeenAt(sessionId), start, 'seller_seen_at')
  })

  test('T-SEC-049 no answer, header or log line holds an object key or a storage address', async ({
    assert,
  }) => {
    const reader = await memberReader('manager')
    const photo = await sentPhoto(world.storage, reader.chat, 'customer')
    const answers: Viewed[] = []
    const lines = await captureLogs(async () => {
      answers.push(await reader.open(photo.id, 'thumb'))
      answers.push(await reader.open(photo.id, 'thumb', { etag: etagOf(photo.id, 'thumb') }))
      answers.push(await reader.open(randomUUID(), 'thumb'))
      answers.push(await reader.open(photo.id, 'full', { query: '?v=1' }))
      world.storage.failNext(new ProviderUnavailableError('s3', 'read'))
      answers.push(await reader.open(photo.id, 'full'))
      loseCopy(world.storage, photo, 'thumb')
      answers.push(await reader.open(photo.id, 'thumb'))
      answers.push(
        await openPicture(
          { browser: testBrowser(), ip: randomIPv4() },
          reader.address(photo.id, 'thumb')
        )
      )
    })
    assert.deepEqual(
      answers.map((viewed) => viewed.status),
      [200, 304, 404, 400, 503, 404, 401]
    )
    for (const viewed of answers.slice(1)) {
      assertNoKey(assert, `${headerText(viewed)}\n${viewed.body.toString('utf8')}`, photo)
    }
    assertNoKey(assert, headerText(answers[0]), photo)
    assertNoKey(assert, writtenAs(lines), photo, 'the log')
    assert.isAbove(lines.length, 0, 'the views were logged')
  })
})

test.group('T-API-014 the one exception', (group) => {
  const world = useWorld(group)

  test('T-API-014 200 and 304 of the two views carry private, no-cache and the ETag; a refusal of theirs and every other answer carry no-store', async ({
    assert,
  }) => {
    const account = await accountReader()
    const member = await memberReader('manager')
    for (const reader of [account, member]) {
      const photo = await sentPhoto(world.storage, reader.chat, 'customer')
      for (const size of CHAT_PHOTO_SIZES) {
        const ok = await reader.open(photo.id, size)
        assert.equal(ok.headers.get('cache-control'), 'private, no-cache', `${reader.name} 200`)
        assert.equal(ok.headers.get('etag'), etagOf(photo.id, size))
        const same = await reader.open(photo.id, size, { etag: etagOf(photo.id, size) })
        assert.equal(same.headers.get('cache-control'), 'private, no-cache', `${reader.name} 304`)
        assert.equal(same.headers.get('etag'), etagOf(photo.id, size))
      }
      const refused = await writingNothing(
        assert,
        `${reader.name}: the refusals`,
        async () =>
          [
            ['a 404', await reader.open(randomUUID(), 'thumb'), 404],
            ['a 400', await reader.open(photo.id, 'thumb', { query: '?v=1' }), 400],
            ['a bad size', await reader.open(photo.id, 'original'), 404],
          ] as const
      )
      for (const [label, viewed, status] of refused) {
        assert.equal(viewed.status, status, label)
        // The problem handler's own value, 06 §5.1: nothing of the picture's.
        assert.equal(viewed.headers.get('cache-control'), 'no-store', label)
      }
    }

    // The 401 and the 429 of the customer's view.
    await writingNothing(assert, 'the 401 and the 429', async () => {
      const nobody = await visitor()
      const unauthenticated = await openPicture(nobody, account.address(randomUUID(), 'thumb'), {
        token: null,
      })
      assert.equal(unauthenticated.status, 401)
      assert.equal(unauthenticated.headers.get('cache-control'), 'no-store')
      await rateLimiter('chat_photo_view').set(
        rateLimitKey('chat_photo_view', account.limitKey),
        600,
        '1 minute'
      )
      const limited = await account.open(randomUUID(), 'thumb')
      assert.equal(limited.status, 429)
      assert.equal(limited.headers.get('cache-control'), 'no-store')
    })
  })

  test('T-API-014 every other chat answer, a success included, stays private, no-store: the state read of a photo and the two lists', async ({
    assert,
  }) => {
    const account = await accountReader()
    const unsent = await unsentPhoto(world.storage, account.chat, 'customer')
    const state = await call(
      account.client,
      'GET',
      `/api/v1/conversations/${account.chat.id}/photos/${unsent.id}`
    )
    assert.equal(state.status, 200, state.text)
    assert.equal(state.headers.get('cache-control'), 'private, no-store')
    assert.isNull(state.headers.get('etag'))
    const list = await call(account.client, 'GET', '/api/v1/conversations')
    assert.equal(list.status, 200, list.text)
    assert.equal(list.headers.get('cache-control'), 'private, no-store')

    const member = await memberReader('owner')
    const shopList = await call(
      member.client,
      'GET',
      `/api/v1/seller/shops/${member.slug}/conversations`
    )
    assert.equal(shopList.status, 200, shopList.text)
    assert.equal(shopList.headers.get('cache-control'), 'private, no-store')
  })

  test('T-API-014 the files of app/ and start/ that set Cache-Control are exactly these, so a new setter fails here and none is a JSON operation', async ({
    assert,
  }) => {
    // What answers under /api/v1: the security headers middleware gives every answer `private,
    // no-store`, the exception handler every problem `no-store`, and `sendChatPhoto` replaces the
    // first for the 200 and the 304 of the two photo views.
    const API = [
      'app/controllers/support/chat_photo_http.ts',
      'app/exceptions/handler.ts',
      'app/middleware/security_headers_middleware.ts',
    ]
    // Pages, Inertia and HTML, outside /api/v1: `private, no-store` or `no-store` for what holds
    // personal data, `private, max-age` for a redirect to a catalog page's or a store's own address, and the crawler files of the
    // SEO routes.
    const PAGES = [
      'app/controllers/account/identity/account_controller.ts',
      'app/controllers/account/orders/orders_controller.ts',
      'app/controllers/admin/logistics/accounts_controller.ts',
      'app/controllers/admin/platform/settings_controller.ts',
      'app/controllers/auth/identity/mfa_controller.ts',
      'app/controllers/auth/identity/password_reset_controller.ts',
      'app/controllers/auth/identity/registration_controller.ts',
      'app/controllers/seller/catalog/products_controller.ts',
      'app/controllers/seller/inventory/inventory_controller.ts',
      'app/controllers/seller/messaging/messages_controller.ts',
      'app/controllers/seller/orders/delivery_controller.ts',
      'app/controllers/seller/orders/finance_controller.ts',
      'app/controllers/seller/orders/orders_controller.ts',
      'app/controllers/seller/orders/reports_controller.ts',
      'app/controllers/seller/shops/shop_controller.ts',
      'app/controllers/seller/shops/store_preview_controller.ts',
      'app/controllers/storefront/cart/cart_controller.ts',
      'app/controllers/storefront/catalog/product_controller.ts',
      'app/controllers/storefront/checkout/checkout_complete_controller.ts',
      'app/controllers/storefront/checkout/checkout_page_controller.ts',
      'app/controllers/storefront/messaging/chat_links_controller.ts',
      'app/controllers/storefront/messaging/messages_controller.ts',
      'app/controllers/storefront/orders/track_controller.ts',
      'app/controllers/storefront/platform/seo_controller.ts',
      'app/controllers/support/listing_page.ts',
      'app/controllers/support/store_home.ts',
      'app/middleware/store_context_middleware.ts',
    ]
    // The object storage's own cache policy for the public objects it writes: no answer of ours.
    const STORE = [
      'app/modules/media/jobs/process_upload.ts',
      'app/modules/platform/ports/object_storage.ts',
      'app/modules/platform/providers/s3_object_storage.ts',
    ]
    const root = process.cwd()
    const withoutComments = (source: string) =>
      source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
    async function files(directory: string): Promise<string[]> {
      const entries = await readdir(directory, { withFileTypes: true })
      const nested = await Promise.all(
        entries.map((entry) =>
          entry.isDirectory()
            ? files(join(directory, entry.name))
            : Promise.resolve(entry.name.endsWith('.ts') ? [join(directory, entry.name)] : [])
        )
      )
      return nested.flat()
    }
    const setting: string[] = []
    for (const directory of ['app', 'start']) {
      for (const file of await files(join(root, directory))) {
        if (/cache-?control/i.test(withoutComments(await readFile(file, 'utf8')))) {
          setting.push(relative(root, file))
        }
      }
    }
    assert.deepEqual(
      setting.sort(),
      [...API, ...PAGES, ...STORE].sort(),
      'a file that sets Cache-Control joins one of these lists, with its reason, or it does not set it'
    )
    assert.lengthOf(
      setting.filter((file) => file.startsWith('app/controllers/api/')),
      0,
      'no JSON operation sets Cache-Control'
    )
  })
})
