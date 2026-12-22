import { randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import type { Group } from '@japa/runner/core'
import db from '@adonisjs/lucid/services/db'
import { hmacKeys } from '#config/crypto'
import { signChatLink } from '#modules/messaging/domain/chat_link'
import { startConversation } from '#modules/messaging/actions/start_conversation'
import { chatTokenHash, newChatToken } from '#modules/messaging/queries'
import {
  clientNetwork,
  rateLimitKey,
  rateLimiter,
  type RateLimitName,
} from '#modules/platform/rate_limits'
import { contact, setsBlock, START, startBody } from '#tests/support/chat_blocks'
import {
  callWith,
  chatCookies,
  chatGuest,
  forgetChatCodes,
  forgetChatGuests,
  guestChat,
  limitKeyOf,
  pointsOf,
} from '#tests/support/chat_guests'
import {
  accountScene,
  chatOf,
  messagesOf,
  chatPhoto,
  guestScene,
  listen,
  memberOf,
  memberScene,
  sendBody,
  shopParty,
  snapshot,
  type Reply,
  type Scene,
} from '#tests/support/chat_photo_sends'
import { call, customer, forgetMade, setSetting, visitor } from '#tests/support/checkout'
import { forgetKeys } from '#tests/support/identity'
import { useJobBoss } from '#tests/support/jobs'
import { activeShop, listed, type Shop } from '#tests/support/listings'
import { chatSwitchedOn } from '#tests/support/live'
import { fakeObjectStorage, type MemoryObjectStorage } from '#tests/support/object_storage'
import { accountChat } from '#tests/support/schema_rows'
import { createOwnerShop } from '#tests/support/shops'

/*
 * T-SEC-051, the limits on chat's messages and on the new conversations of an account (docs/06
 * §9.1, §13.8 "Order of checks on a write", "Order of checks on a start", "Limits on messages"; 00
 * A-72, A-77; chat part C6), over HTTP. A window is brought to its last point by writing the
 * limiter store's row (`atPoint`), never by sending hundreds of messages, and what was counted is
 * read back from the store (`pointsOf`). The races of an account's starts are
 * tests/concurrency/messaging/chat_limits.spec.ts.
 *
 * - the 21st message of a minute and the one past a day's figure are 429 `RATE_LIMITED` with
 *   `Retry-After` and write nothing, for an account, a guest and a member; a message that the
 *   minute refuses takes no point of the day;
 * - attempts count: a retry, photos alone, a blocked chat and a chat that is not the caller's take
 *   a point, a refused body takes none;
 * - each member has a bucket, one person as customer and as member has two, a guest's first start
 *   counts before its browser has a row, and a new cookie is a new bucket;
 * - an account's 11th new conversation in an hour is 429 with nothing written, a reuse or a retry
 *   takes no point of that limit, and a start that fails gives its point back;
 * - a guest's messages in one conversation have a limit of their own, which every browser that
 *   reaches it shares and no account takes;
 * - `requestChatCode` follows `chat_codes_per_network_hour`.
 *
 * The limiter store commits on its own connection, so each test deletes the keys it made.
 */

const CUSTOMER_NAMES = ['chat_message', 'chat_message_day'] as const
const SHOP_NAMES = ['chat_message_shop', 'chat_message_shop_day'] as const

// The IDs and token hashes whose keys the test made.
const counted: string[] = []

type Bucket = { minute: RateLimitName; day: RateLimitName; id: string }

// The two limits of a user ID or of a guest token's hex, on the customer's side or the shop's.
function bucket(side: 'customer' | 'shop', id: string): Bucket {
  counted.push(id)
  const [minute, day] = side === 'customer' ? CUSTOMER_NAMES : SHOP_NAMES
  return { minute, day, id }
}

// The bucket of the scene's sender: the user's ID, or for a guest the hex of its token's hash.
async function senderBucket(scene: Scene) {
  if (scene.sender.userId) return bucket(scene.sender.side, scene.sender.userId)
  const row = await db
    .from('chat_visitors')
    .where('id', scene.visitorId as string)
    .firstOrFail()
  const hex = (row.token_hash as Buffer).toString('hex')
  return bucket('customer', hex)
}

// Writes the store's row: `consumed` points taken of a window that has just begun.
async function atPoint(name: RateLimitName, id: string, consumed: number, duration: string) {
  await rateLimiter(name).set(rateLimitKey(name, id), consumed, duration)
}

async function taken({ minute, day, id }: Bucket) {
  return [await pointsOf(minute, id), await pointsOf(day, id)]
}

// A 429 of a limit, and nothing but it: no cookie, and a `Retry-After` in seconds, which it answers.
function assertLimited(assert: Assert, answer: Reply) {
  assert.equal(answer.status, 429, answer.text)
  assert.equal(answer.body.code, 'RATE_LIMITED')
  assert.lengthOf(chatCookies(answer), 0)
  const retryAfter = Number(answer.headers.get('retry-after'))
  assert.isAtLeast(retryAfter, 1)
  return retryAfter
}

// Runs a call that must be refused: nothing in the shops moves, no check is queued, no signal goes.
async function refusedByLimit(
  assert: Assert,
  shopIds: string[],
  storage: MemoryObjectStorage,
  request: () => Promise<Reply>
) {
  await nextTurn()
  const before = await snapshot(shopIds, storage)
  const { seen, stop } = listen()
  try {
    const retryAfter = assertLimited(assert, await request())
    await nextTurn()
    assert.lengthOf(seen, 0)
    assert.deepEqual(await snapshot(shopIds, storage), before)
    return retryAfter
  } finally {
    stop()
  }
}

type World = { storage: MemoryObjectStorage }

function useWorld(group: Group): World {
  const world = {} as World
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.setup(() => {
    const made = fakeObjectStorage()
    world.storage = made.fake
    return () => made.restore()
  })
  group.each.teardown(async () => {
    for (const id of counted.splice(0)) {
      for (const name of [...CUSTOMER_NAMES, ...SHOP_NAMES, 'chat_start_user'] as const) {
        await forgetKeys(name, id)
      }
    }
    await forgetMade()
    await forgetChatGuests()
  })
  return world
}

const SENDERS = [
  { name: 'an account', make: accountScene, day: 300 },
  { name: 'a guest', make: guestScene, day: 300 },
  { name: 'a shop member', make: memberScene, day: 2000 },
]

test.group('T-SEC-051 the limits on messages', (group) => {
  const w = useWorld(group)

  test(
    'T-SEC-051 {name}: the 21st message of a minute is 429 with Retry-After, writes nothing and takes no point of the day'
  )
    .with(SENDERS)
    .run(async ({ assert }, { make }) => {
      const scene = await make()
      const { sender } = scene
      const limits = await senderBucket(scene)
      await atPoint(limits.minute, limits.id, 19, '1 minute')

      const twentieth = await sender.request('POST', sender.messages, sendBody())
      assert.equal(twentieth.status, 201, twentieth.text)
      const retryAfter = await refusedByLimit(assert, [scene.shopId], w.storage, () =>
        sender.request('POST', sender.messages, sendBody())
      )

      assert.isAtMost(retryAfter, 60)
      assert.deepEqual(await taken(limits), [21, 1])
    })

  test('T-SEC-051 {name}: the message past {day} in 24 hours is 429 and writes nothing')
    .with(SENDERS)
    .run(async ({ assert }, { make, day }) => {
      const scene = await make()
      const { sender } = scene
      const limits = await senderBucket(scene)
      await atPoint(limits.day, limits.id, day - 1, '24 hours')

      const last = await sender.request('POST', sender.messages, sendBody())
      assert.equal(last.status, 201, last.text)
      const retryAfter = await refusedByLimit(assert, [scene.shopId], w.storage, () =>
        sender.request('POST', sender.messages, sendBody())
      )

      // The day's window, not the minute's.
      assert.isAbove(retryAfter, 60)
    })

  test(
    'T-SEC-051 {name}: a send, its retry, photos alone, a blocked chat and a chat that is not the caller’s take a point each'
  )
    .with(SENDERS)
    .run(async ({ assert }, { make }) => {
      const scene = await make()
      const { sender, reader } = scene
      const limits = await senderBucket(scene)
      const photo = await chatPhoto(chatOf(scene), sender.side)
      const body = sendBody()

      const sent = await sender.request('POST', sender.messages, body)
      assert.equal(sent.status, 201, sent.text)
      const retried = await sender.request('POST', sender.messages, body)
      assert.equal(retried.status, 200, retried.text)
      assert.deepEqual(await taken(limits), [2, 2])

      const photos = await sender.request(
        'POST',
        sender.messages,
        sendBody({ body: undefined, photo_ids: [photo] })
      )
      assert.equal(photos.status, 201, photos.text)
      assert.deepEqual(await taken(limits), [3, 3])

      await setsBlock(reader, scene.conversationId)
      const blocked = await sender.request('POST', sender.messages, sendBody())
      assert.equal(blocked.status, 403, blocked.text)
      assert.equal(blocked.body.code, 'CHAT_BLOCKED')
      assert.deepEqual(await taken(limits), [4, 4])

      const unknown = await sender.request('POST', sender.messagesIn(randomUUID()), sendBody())
      assert.equal(unknown.status, 404, unknown.text)
      assert.deepEqual(await taken(limits), [5, 5])
    })

  test('T-SEC-051 {name}: a body that is refused takes no point')
    .with(SENDERS)
    .run(async ({ assert }, { make }) => {
      const scene = await make()
      const { sender } = scene
      const limits = await senderBucket(scene)
      const twice = randomUUID()

      for (const overrides of [
        { body: '' },
        { body: 'a'.repeat(2001) },
        { photo_ids: [twice, twice] },
        { side: 'shop' },
      ]) {
        const answer = await sender.request('POST', sender.messages, sendBody(overrides))
        assert.equal(answer.status, 422, answer.text)
      }

      assert.deepEqual(await taken(limits), [null, null])
    })

  test('T-SEC-051 {name}: at the minute’s limit a chat that does not exist is 429, not 404')
    .with(SENDERS)
    .run(async ({ assert }, { make }) => {
      const scene = await make()
      const { sender } = scene
      const limits = await senderBucket(scene)
      await atPoint(limits.minute, limits.id, 20, '1 minute')

      assertLimited(
        assert,
        await sender.request('POST', sender.messagesIn(randomUUID()), sendBody())
      )
    })

  test('T-SEC-051 two members of one shop have a bucket each', async ({ assert }) => {
    const scene = await memberScene()
    const { sender } = scene
    const first = await senderBucket(scene)
    const other = await memberOf({ shopId: scene.shopId })
    const colleague = shopParty(other.request, scene.shopSlug, scene.conversationId, other.userId)
    const second = bucket('shop', other.userId)
    await atPoint(first.minute, first.id, 20, '1 minute')

    await refusedByLimit(assert, [scene.shopId], w.storage, () =>
      sender.request('POST', sender.messages, sendBody())
    )
    const answer = await colleague.request('POST', colleague.messages, sendBody())

    assert.equal(answer.status, 201, answer.text)
    assert.deepEqual(await taken(second), [1, 1])
  })

  test('T-SEC-051 one person who is a customer in one chat and a member in another has a count for each', async ({
    assert,
  }) => {
    const scene = await memberScene()
    const { sender } = scene
    const userId = sender.userId as string
    const elsewhere = await activeShop()
    const own = await accountChat(elsewhere.id, userId)
    const asMember = bucket('shop', userId)
    const asCustomer = bucket('customer', userId)
    await atPoint(asCustomer.minute, userId, 20, '1 minute')

    await refusedByLimit(assert, [elsewhere.id], w.storage, () =>
      sender.request('POST', `${START}/${own.id}/messages`, sendBody())
    )
    const answer = await sender.request('POST', sender.messages, sendBody())

    assert.equal(answer.status, 201, answer.text)
    assert.deepEqual(await taken(asMember), [1, 1])
    assert.deepEqual(await taken(asCustomer), [21, null])
  })
})

// An account and its bucket, and the shops it writes to.
async function accountWith(shops: number) {
  const { user, client } = await customer()
  const made: Shop[] = []
  for (let index = 0; index < shops; index++) made.push(await activeShop())
  const limits = bucket('customer', user.id)
  return { user, client, shops: made, limits }
}

const guestStart = (shop: Shop) =>
  startBody(shop.slug, { guest: contact(`guest-${randomUUID()}@example.com`) })

const visitorsOf = (token: string) =>
  db.from('chat_visitors').where('token_hash', chatTokenHash(token) as Buffer)

test.group('T-SEC-051 the limits and a start', (group) => {
  const w = useWorld(group)

  test('T-SEC-051 a guest’s first start counts on the cookie’s token before the browser has a row, and past the minute it writes nothing, no row included', async ({
    assert,
  }) => {
    const client = await visitor()
    const shop = await activeShop()
    const token = newChatToken()
    const limits = bucket('customer', limitKeyOf(token))
    await atPoint(limits.minute, limits.id, 20, '1 minute')

    await refusedByLimit(assert, [shop.id], w.storage, () =>
      callWith(client, token, 'POST', START, guestStart(shop))
    )
    assert.lengthOf(await visitorsOf(token), 0)
    // The message limits come before the start limits.
    assert.isNull(await pointsOf('chat_start_guest', limits.id))
    assert.isNull(await pointsOf('chat_start_guest_ip', clientNetwork(client.ip)))

    await forgetKeys('chat_message', limits.id)
    const started = await callWith(client, token, 'POST', START, guestStart(shop))
    assert.equal(started.status, 201, started.text)
    assert.deepEqual(await taken(limits), [1, 1])
  })

  test('T-SEC-051 a guest who gets a new cookie has a new bucket', async ({ assert }) => {
    const known = await chatGuest()
    const shop = await activeShop()
    const old = bucket('customer', limitKeyOf(known.token))
    await atPoint(old.minute, old.id, 20, '1 minute')
    await refusedByLimit(assert, [shop.id], w.storage, () =>
      callWith(known.client, known.token, 'POST', START, guestStart(shop))
    )

    const token = newChatToken()
    const fresh = bucket('customer', limitKeyOf(token))
    const answer = await callWith(known.client, token, 'POST', START, guestStart(shop))

    assert.equal(answer.status, 201, answer.text)
    assert.deepEqual(await taken(fresh), [1, 1])
  })

  test('T-SEC-051 a start takes a message point, a refused body or item takes none', async ({
    assert,
  }) => {
    const { client, shops, limits } = await accountWith(1)
    for (const overrides of [{ body: '' }, { entry_point: 'product' }]) {
      const refused = await call(client, 'POST', START, startBody(shops[0].slug, overrides))
      assert.equal(refused.status, 422, refused.text)
    }
    assert.deepEqual(await taken(limits), [null, null])

    await atPoint(limits.minute, limits.id, 19, '1 minute')
    const started = await call(client, 'POST', START, startBody(shops[0].slug))
    assert.equal(started.status, 201, started.text)
    await refusedByLimit(assert, [shops[0].id], w.storage, () =>
      call(client, 'POST', START, startBody(shops[0].slug))
    )
    assert.deepEqual(await taken(limits), [21, 1])
  })

  test('T-SEC-051 an account’s 11th new conversation in an hour is 429 with nothing written, while its chats go on; a reuse and a retry take no point of that limit', async ({
    assert,
  }) => {
    const { user, client, shops } = await accountWith(3)
    const [first, tenth, eleventh] = shops
    const body = startBody(first.slug)

    const started = await call(client, 'POST', START, body)
    assert.equal(started.status, 201, started.text)
    const retried = await call(client, 'POST', START, body)
    assert.equal(retried.status, 200, retried.text)
    const reused = await call(client, 'POST', START, startBody(first.slug))
    assert.equal(reused.status, 200, reused.text)
    assert.equal(await pointsOf('chat_start_user', user.id), 1)

    await atPoint('chat_start_user', user.id, 9, '1 hour')
    const last = await call(client, 'POST', START, startBody(tenth.slug))
    assert.equal(last.status, 201, last.text)
    await refusedByLimit(assert, [eleventh.id], w.storage, () =>
      call(client, 'POST', START, startBody(eleventh.slug))
    )
    // The refused attempt is given back.
    assert.equal(await pointsOf('chat_start_user', user.id), 10)

    const conversationId = started.body.data.conversation_id
    const sent = await call(client, 'POST', `${START}/${conversationId}/messages`, sendBody())
    assert.equal(sent.status, 201, sent.text)
    const again = await call(client, 'POST', START, startBody(first.slug))
    assert.equal(again.status, 200, again.text)
    const repeated = await call(client, 'POST', START, body)
    assert.equal(repeated.status, 200, repeated.text)
    assert.equal(await pointsOf('chat_start_user', user.id), 10)
  })

  test('T-SEC-051 an account’s start that fails after its point was taken gives it back', async ({
    assert,
  }) => {
    // The validator keeps a text of more than 2,000 characters out of the action; called directly,
    // the action meets the column's CHECK inside its transaction (04a §14.5).
    const { user, shops } = await accountWith(1)

    await assert.rejects(() =>
      startConversation({
        customer: { kind: 'user', userId: user.id },
        guest: null,
        guestOrderNumbers: [],
        origin: null,
        shopSlug: shops[0].slug,
        entryPoint: 'cart',
        item: null,
        clientMessageId: randomUUID(),
        body: 'a'.repeat(2001),
      })
    )

    assert.equal(await pointsOf('chat_start_user', user.id), 0)
    assert.lengthOf(await db.from('conversations').where('shop_id', shops[0].id), 0)
  })
})

const inSixDays = () => new Date(Date.now() + 6 * 24 * 60 * 60 * 1000)

// A browser nobody has seen, which has pressed the link in an email about the chat.
async function openedByLink(conversationId: string) {
  const client = await visitor()
  const token = newChatToken()
  const limits = bucket('customer', limitKeyOf(token))
  const link = signChatLink(hmacKeys.chatLink.release(), conversationId, inSixDays())
  const opened = await callWith(client, token, 'POST', `${START}/open`, { token: link })
  if (opened.status !== 200) throw new Error(`openChatLink answered ${opened.status}`)
  const row = await visitorsOf(token).firstOrFail()
  return { client, token, limits, visitorId: row.id as string }
}

// A shop, a browser that started a chat with it, and the calls of that browser.
async function startedChat() {
  const shop = await activeShop()
  const starter = await chatGuest()
  const email = `guest-${randomUUID()}@example.com`
  const chat = await guestChat(shop.id, { started_visitor_id: starter.id, guest_email: email })
  const limits = bucket('customer', limitKeyOf(starter.token))
  return { shop, starter, email, chat, limits }
}

type Browser = Pick<Awaited<ReturnType<typeof openedByLink>>, 'client' | 'token'>

const sendIn = ({ client, token }: Browser, conversationId: string) =>
  callWith(client, token, 'POST', `${START}/${conversationId}/messages`, sendBody())

const chatPoints = (conversationId: string) => pointsOf('chat_message_chat', conversationId)

test.group('T-SEC-051 the limit on the messages of one guest chat', (group) => {
  const w = useWorld(group)

  test('T-SEC-051 past 300 in a chat, a new browser through the emailed link and one with the verified email are 429 with nothing written, while the shop answers and the browser writes elsewhere', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const manager = await memberOf(shop)
    const starter = await chatGuest()
    const email = `guest-${randomUUID()}@example.com`
    const chat = await guestChat(shop.shopId, {
      started_visitor_id: starter.id,
      guest_email: email,
    })
    bucket('customer', limitKeyOf(starter.token))
    bucket('shop', manager.userId)
    await atPoint('chat_message_chat', chat.id, 299, '24 hours')
    const last = await sendIn(starter, chat.id)
    assert.equal(last.status, 201, last.text)

    const linked = await openedByLink(chat.id)
    const verified = await chatGuest({ verified_email: email, verified_at: db.raw('now()') })
    bucket('customer', limitKeyOf(verified.token))
    for (const browser of [linked, verified]) {
      const retryAfter = await refusedByLimit(assert, [shop.shopId], w.storage, () =>
        sendIn(browser, chat.id)
      )
      assert.isAbove(retryAfter, 60)
    }

    const member = shopParty(manager.request, shop.slug, chat.id, manager.userId)
    const answered = await member.request('POST', member.messages, sendBody())
    assert.equal(answered.status, 201, answered.text)
    const elsewhere = await activeShop()
    const own = await guestChat(elsewhere.id, { started_visitor_id: linked.visitorId })
    const written = await sendIn(linked, own.id)
    assert.equal(written.status, 201, written.text)
  })

  test('T-SEC-051 past 300 in a chat, a start that would reuse it is 429 with no card, message or claimed photo, while a guest without a chat with the shop still starts one', async ({
    assert,
  }) => {
    const { shop, starter, chat } = await startedChat()
    const product = await listed(shop, { title: 'Dhaka topi' })
    const photo = await chatPhoto({ id: chat.id, shopId: shop.id }, 'customer')
    const reuse = (guest: ReturnType<typeof contact> | null) =>
      callWith(
        starter.client,
        starter.token,
        'POST',
        START,
        startBody(shop.slug, {
          guest,
          entry_point: 'product',
          item: { type: 'product', product_public_id: product.publicId },
          photo_ids: [photo],
        })
      )
    await atPoint('chat_message_chat', chat.id, 300, '24 hours')
    const before = await messagesOf(chat.id)

    // With and without `guest`, which a reused chat needs not.
    for (const guest of [contact(`guest-${randomUUID()}@example.com`), null]) {
      await refusedByLimit(assert, [shop.id], w.storage, () => reuse(guest))
    }
    assert.lengthOf(await messagesOf(chat.id), before.length)

    const client = await visitor()
    const token = newChatToken()
    bucket('customer', limitKeyOf(token))
    const started = await callWith(client, token, 'POST', START, guestStart(shop))
    assert.equal(started.status, 201, started.text)
    assert.isNull(await chatPoints(started.body.data.conversation_id))
  })

  test('T-SEC-051 two browsers that reach one chat share its count, and a retry takes a point of it too', async ({
    assert,
  }) => {
    const { starter, chat } = await startedChat()
    const linked = await openedByLink(chat.id)

    for (const browser of [starter, linked]) {
      const sent = await sendIn(browser, chat.id)
      assert.equal(sent.status, 201, sent.text)
    }

    assert.equal(await chatPoints(chat.id), 2)

    // The link's browser holds the chat since it wrote there.
    const body = sendBody()
    const again = () =>
      callWith(linked.client, linked.token, 'POST', `${START}/${chat.id}/messages`, body)
    const first = await again()
    assert.equal(first.status, 201, first.text)
    const retried = await again()
    assert.equal(retried.status, 200, retried.text)
    assert.equal(await chatPoints(chat.id), 4)
  })

  test('T-SEC-051 a guest’s start takes the point of the newest of its chats with the shop, the one it goes into', async ({
    assert,
  }) => {
    const { shop, starter, chat } = await startedChat()
    // Made after the other, so that its ID is the later one and only the time tells them apart.
    const anHourAgo = new Date(Date.now() - 60 * 60 * 1000)
    const older = await guestChat(shop.id, {
      started_visitor_id: starter.id,
      last_message_at: anHourAgo,
      last_customer_message_at: anHourAgo,
    })

    const answer = await callWith(starter.client, starter.token, 'POST', START, guestStart(shop))
    assert.equal(answer.status, 200, answer.text)
    assert.equal(answer.body.data.conversation_id, chat.id)
    assert.equal(await chatPoints(chat.id), 1)
    assert.isNull(await chatPoints(older.id))
  })

  test('T-SEC-051 a guest’s send to a chat that is not its own is 404 and leaves that chat’s count alone', async ({
    assert,
  }) => {
    const { chat } = await startedChat()
    const stranger = await chatGuest()
    bucket('customer', limitKeyOf(stranger.token))

    const answer = await sendIn(stranger, chat.id)

    assert.equal(answer.status, 404, answer.text)
    assert.isNull(await chatPoints(chat.id))
  })

  test('T-SEC-051 an account’s send, and its start that reuses the chat, leave no count for the chat', async ({
    assert,
  }) => {
    const scene = await accountScene()
    const { sender } = scene
    bucket('customer', sender.userId as string)

    const sent = await sender.request('POST', sender.messages, sendBody())
    assert.equal(sent.status, 201, sent.text)
    const reused = await sender.request('POST', START, startBody(scene.shopSlug))
    assert.equal(reused.status, 200, reused.text)

    assert.isNull(await chatPoints(scene.conversationId))
  })

  test('T-SEC-051 a guest’s start that reuses a chat takes a message point and one of the chat, and its retry takes a message point only', async ({
    assert,
  }) => {
    const { shop, starter, chat, limits } = await startedChat()
    const body = guestStart(shop)
    const send = () => callWith(starter.client, starter.token, 'POST', START, body)

    const reused = await send()
    assert.equal(reused.status, 200, reused.text)
    assert.deepEqual(await taken(limits), [1, 1])
    assert.equal(await chatPoints(chat.id), 1)

    const retried = await send()
    assert.equal(retried.status, 200, retried.text)
    assert.deepEqual(await taken(limits), [2, 2])
    assert.equal(await chatPoints(chat.id), 1)
  })
})

test.group('T-SEC-051 the figure of requestChatCode', (group) => {
  const emails: string[] = []
  group.setup(async () => {
    await useJobBoss()
    // A limiter first built inside a test would keep that test's transaction (tests/bootstrap.ts).
    rateLimiter('chat_code_ip', { requests: 1 })
    rateLimiter('chat_code_ip', { requests: 5 })
  })
  group.each.setup(chatSwitchedOn)
  group.each.teardown(async () => {
    await forgetChatCodes(...emails.splice(0))
    await forgetMade()
    await forgetChatGuests()
  })

  test('T-SEC-051 chat_codes_per_network_hour lowered in the middle of a window refuses at once', async ({
    assert,
  }) => {
    const guest = await chatGuest()
    const ask = () => {
      const email = `guest-${randomUUID()}@example.com`
      emails.push(email)
      return callWith(guest.client, guest.token, 'POST', `${START}/code`, { email })
    }
    await setSetting('chat_codes_per_network_hour', 5)
    for (const answer of [await ask(), await ask()]) assert.equal(answer.status, 202, answer.text)

    await setSetting('chat_codes_per_network_hour', 1)

    assertLimited(assert, await ask())
  })

  test('T-SEC-051 requestChatCode follows chat_codes_per_network_hour when it changes', async ({
    assert,
  }) => {
    const guest = await chatGuest()
    const ask = () => {
      const email = `guest-${randomUUID()}@example.com`
      emails.push(email)
      return callWith(guest.client, guest.token, 'POST', `${START}/code`, { email })
    }
    await setSetting('chat_codes_per_network_hour', 1)

    const first = await ask()
    assert.equal(first.status, 202, first.text)
    assertLimited(assert, await ask())

    await setSetting('chat_codes_per_network_hour', 5)
    const raised = await ask()
    assert.equal(raised.status, 202, raised.text)
    assert.equal(await pointsOf('chat_code_ip', clientNetwork(guest.client.ip)), 3)
  })
})
