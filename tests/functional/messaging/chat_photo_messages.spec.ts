import { randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import type { Group } from '@japa/runner/core'
import db from '@adonisjs/lucid/services/db'
import { DomainError } from '#exceptions/domain_error'
import { InvariantViolation } from '#exceptions/programming_errors'
import { startConversation } from '#modules/messaging/actions/start_conversation'
import { attachPhotos } from '#modules/messaging/internal/message_photos'
import { conversationMessages, newChatToken } from '#modules/messaging/queries'
import { clientNetwork } from '#modules/platform/rate_limits'
import { withTx } from '#modules/platform/tx'
import {
  accountScene,
  assetRow,
  chatOf,
  chatPhoto,
  conversationRow,
  deleteAfterOf,
  fields,
  guestScene,
  linkScene,
  listen,
  memberOf,
  memberScene,
  messageOfPhoto,
  messagesOf,
  photoRow,
  photosOfMessage,
  provedAtOf,
  recordQueries,
  SCENES,
  sendBody,
  senderPhotos,
  sizeOf,
  snapshot,
  startedBy,
  verifiedScene,
  type Chat,
  type Party,
  type Reply,
  type Scene,
  type Side,
} from '#tests/support/chat_photo_sends'
import {
  callWith,
  chatGuest,
  chatVisitor,
  forgetChatGuests,
  guestChat,
  limitKeyOf,
  pointsOf,
} from '#tests/support/chat_guests'
import { call, customer, forgetMade, setSetting, visitor } from '#tests/support/checkout'
import { forgetKeys } from '#tests/support/identity'
import { queued, useJobBoss } from '#tests/support/jobs'
import { activeShop, listed, type Listed } from '#tests/support/listings'
import { fakeObjectStorage, type MemoryObjectStorage } from '#tests/support/object_storage'
import { accountChat, insertUser } from '#tests/support/schema_rows'
import { createOwnerShop, setShopStatus, type OwnerShop } from '#tests/support/shops'
import { readyAsset } from '#tests/support/storefront_products'

/*
 * Photos in the messages of a chat, over HTTP (docs/06 §13.8 "Messages", "Photos", "Order of checks
 * on a write" and "on a start"; 04a §14.5, §14.10; 07 §4.6; 01 AC-FR-SHOP-015-3; chat part C5,
 * proposed): `photo_ids` on `sendMessage`, `sendShopMessage` and `startConversation`, the `photos`
 * and `photo_count` of a message, and `last_message_photo_count` of the two lists. The photos are
 * rows made as the worker leaves them (tests/support/chat_photo_sends.ts); the upload operations are
 * chat_photos.spec.ts, the race of two sends is tests/concurrency/messaging/chat_photo_sends.spec.ts.
 * The four callers of 06 §13.8 are the senders: an account, a guest, a guest through an emailed
 * link and a shop member; a guest with a verified email takes a chat over as the link's guest does.
 *
 * - T-SHOP-021, the send: text with 5 photos is written, attached in the order of `photo_ids` and
 *   answered with the reader's own addresses (no key or storage address, the store never asked,
 *   the signals and the check of a reply email as for a text); photos alone have a null body;
 *   the other side reads the same photos at its own addresses; `photo_ids` that are empty, more
 *   than 5, repeated, not UUIDs or not a list are 422 before the conversation is looked up.
 * - T-SHOP-021, `photo_unavailable`: each cause (a photo that does not exist, of the other side,
 *   of another chat of the same shop, of a chat of another shop, already sent, not uploaded, being
 *   checked, rejected, deleted, past its time, held already, a product image) is 422 on its
 *   `photo_ids.<index>`, every failing index in request order, the same answer whatever the cause,
 *   with the text not written, nothing kept or attached, no signal, and the photo still sendable.
 * - T-SHOP-021, the order of the checks of each write, a retry (the first message with its photos,
 *   also once the shop is not `active`, before any photo is looked at), and a start: one that
 *   reuses the chat sends the photos after the card, one that would create it refuses every
 *   photo before its two limits, with no browser row.
 * - T-SHOP-021 with T-SEC-001, T-SEC-006 and T-SEC-046, a photo only joins a message of its own
 *   chat: another chat of the same caller or of the same shop, a chat of another shop, another
 *   customer's chat and another browser's are all refused, and the owner can still send it. A
 *   refused photo send takes no chat over for a guest who reaches it through a link or a verified
 *   email, and a send that goes through does (07 §4.6). T-SEC-003: the members that are no input.
 * - T-SHOP-124: the compare-and-set that attaches a photo, called as the action calls it.
 *
 * The limiter store commits on its own connection, so each test deletes the keys it made
 * (`forgetMade`, `forgetChatGuests`; docs/10 §3.3).
 */

const START = '/api/v1/conversations'
const UNAVAILABLE_TEXT = "This photo can't be sent any more. Add it again."

type World = { storage: MemoryObjectStorage }

// A job queue, a fake object store, the chat switched on, and the keys deleted after each test.
function useWorld(group: Group): World {
  const world = {} as World
  group.setup(async () => {
    await useJobBoss()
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
  })
  return world
}

const otherSide = (side: Side): Side => (side === 'customer' ? 'shop' : 'customer')

// The [field, code] pairs of the `photo_unavailable` of these indexes, in the order given.
const unavailable = (...indexes: number[]) =>
  indexes.map((index) => [`photo_ids.${index}`, 'photo_unavailable'])

// A problem body without its `request_id`, which differs per request.
const withoutRequestId = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([member]) => member !== 'request_id'))

async function rowCount(table: string) {
  const rows = await db.from(table).count('* as n')
  return Number(rows[0].n)
}

// The five tables a start must leave alone when it is refused.
async function written() {
  return {
    visitors: await rowCount('chat_visitors'),
    conversations: await rowCount('conversations'),
    messages: await rowCount('conversation_messages'),
    photos: await rowCount('conversation_photos'),
    media: await rowCount('media_assets'),
  }
}

// One photo of the stranger's chat of the shop: a photo that is ready and in time, and not the caller's.
async function strangersPhoto(shopId: string) {
  const chat = await accountChat(shopId, await insertUser())
  return chatPhoto({ id: chat.id, shopId }, 'customer')
}

/*
 * The causes of `photo_unavailable` (docs/06 §13.8 "Photos"): each makes a photo that a send of the
 * scene's sender may not name, in a state that a real caller can meet.
 */
type Cause = { name: string; photo: (scene: Scene, assert: Assert) => Promise<string> }

// Another chat that the sender reaches: its account's second chat with the shop, the guest's, or, for the shop, another customer's.
async function sameCallerChat(scene: Scene): Promise<Chat> {
  if (scene.sender.side === 'shop') {
    const chat = await accountChat(scene.shopId, await insertUser())
    return { id: chat.id, shopId: scene.shopId }
  }
  if (scene.sender.userId !== null) {
    const chat = await accountChat(scene.shopId, scene.sender.userId)
    return { id: chat.id, shopId: scene.shopId }
  }
  const chat = await guestChat(scene.shopId, { started_visitor_id: scene.visitorId })
  return { id: chat.id, shopId: scene.shopId }
}

const CAUSES: Cause[] = [
  { name: 'a photo that does not exist', photo: async () => randomUUID() },
  {
    name: 'a photo of the other side of the chat',
    photo: (scene) => chatPhoto(chatOf(scene), otherSide(scene.sender.side)),
  },
  {
    name: 'a photo of another chat that the sender reaches',
    photo: async (scene) => chatPhoto(await sameCallerChat(scene), scene.sender.side),
  },
  {
    name: 'a photo of another customer’s chat of the same shop',
    photo: async (scene) => {
      const chat = await accountChat(scene.shopId, await insertUser())
      return chatPhoto({ id: chat.id, shopId: scene.shopId }, scene.sender.side)
    },
  },
  {
    name: 'a photo of a chat of another shop',
    photo: async (scene) => {
      const shop = await activeShop()
      const chat = await accountChat(shop.id, await insertUser())
      return chatPhoto({ id: chat.id, shopId: shop.id }, scene.sender.side)
    },
  },
  {
    name: 'a photo that an earlier message holds',
    photo: async (scene, assert) => {
      const [id] = await senderPhotos(scene, 1)
      const sent = await scene.sender.request(
        'POST',
        scene.sender.messages,
        sendBody({ photo_ids: [id] })
      )
      assert.equal(sent.status, 201, sent.text)
      return id
    },
  },
  {
    name: 'a photo whose upload has not arrived',
    photo: (scene) => chatPhoto(chatOf(scene), scene.sender.side, { status: 'pending_upload' }),
  },
  {
    name: 'a photo that the worker is still checking',
    photo: (scene) => chatPhoto(chatOf(scene), scene.sender.side, { status: 'processing' }),
  },
  {
    name: 'a photo that the worker rejected',
    photo: (scene) => chatPhoto(chatOf(scene), scene.sender.side, { status: 'rejected' }),
  },
  {
    name: 'a photo that the clean-up deleted',
    photo: (scene) => chatPhoto(chatOf(scene), scene.sender.side, { status: 'deleted' }),
  },
  {
    name: 'a photo past its time',
    photo: (scene) => chatPhoto(chatOf(scene), scene.sender.side, { time: 'late' }),
  },
  {
    name: 'a photo that was kept already and is in no message',
    photo: (scene) => chatPhoto(chatOf(scene), scene.sender.side, { time: 'held' }),
  },
  {
    name: 'a product image',
    photo: async (scene) => readyAsset(scene.shopId, await insertUser(), 320),
  },
]

// The row of a conversation in one party's list.
async function listedRow(assert: Assert, party: Party, conversationId: string) {
  const list = await party.request('GET', party.conversations)
  assert.equal(list.status, 200, list.text)
  return list.body.data.find((item: { id: string }) => item.id === conversationId)
}

// `count` messages of the customer's side written straight into the tables, the newest last, each
// with `photosOf(index)` photos that it holds, in their places. A page of them is what a thread reads.
async function writeThread(scene: Scene, count: number, photosOf: (index: number) => number) {
  const chat = chatOf(scene)
  for (let index = 0; index < count; index++) {
    const photos = photosOf(index)
    const [row] = await db
      .table('conversation_messages')
      .insert({
        conversation_id: chat.id,
        shop_id: chat.shopId,
        author_side: 'customer',
        author_user_id: scene.sender.userId,
        kind: 'message',
        body: `Message ${index}`,
        photo_count: photos,
        client_message_id: randomUUID(),
      })
      .returning('id')
    for (let place = 1; place <= photos; place++) {
      await chatPhoto(chat, 'customer', { message: { id: row.id as string, position: place } })
    }
  }
}

test.group('T-SHOP-021 a message with photos', (group) => {
  const w = useWorld(group)

  test(
    'T-SHOP-021 {name}: text with 5 photos is attached in the order of photo_ids, answered with the reader’s addresses, and no key or store is touched'
  )
    .with(SCENES)
    .run(async ({ assert }, { make }) => {
      const scene = await make()
      const { sender, reader } = scene
      const photos = await senderPhotos(scene, 5)
      // Sent in another order than they were made in: photo_ids is the order they show in.
      const order = [photos[2], photos[0], photos[4], photos[1], photos[3]]
      const before = await snapshot([scene.shopId], w.storage)
      const { seen, stop } = listen()
      try {
        const response = await sender.request(
          'POST',
          sender.messages,
          sendBody({ body: '  Here they are.  ', photo_ids: order })
        )
        assert.equal(response.status, 201, response.text)
        assert.deepEqual(Object.keys(response.body), ['data'])
        const message = response.body.data
        assert.deepEqual(Object.keys(message).slice(0, 8), [
          'id',
          'side',
          'kind',
          'body',
          'item',
          'photo_count',
          'photos',
          'created_at',
        ])
        assert.equal(message.side, sender.side)
        assert.equal(message.kind, 'message')
        assert.equal(message.body, 'Here they are.')
        assert.isNull(message.item)
        assert.equal(message.photo_count, 5)
        assert.deepEqual(
          message.photos,
          order.map((id) => ({
            id,
            ...sizeOf(photos.indexOf(id)),
            thumb_url: sender.address(id, 'thumb'),
            full_url: sender.address(id, 'full'),
          }))
        )
        // No key, bucket, host or shop of the store in the answer (07 TM-16).
        for (const secret of [
          'chat-uploads',
          'original_key',
          'storage.test',
          'X-Amz',
          scene.shopId,
        ]) {
          assert.notInclude(response.text, secret)
        }

        // The message, with its photo count and its author.
        const stored = await db.from('conversation_messages').where('id', message.id).firstOrFail()
        assert.equal(stored.body, 'Here they are.')
        assert.equal(stored.photo_count, 5)
        assert.equal(stored.kind, 'message')
        assert.equal(stored.author_side, sender.side)
        assert.equal(stored.author_user_id, sender.userId)
        assert.equal(stored.conversation_id, scene.conversationId)
        assert.equal(stored.shop_id, scene.shopId)
        assert.equal(message.created_at, stored.created_at.toISOString())

        // The photos: this message, their places in the order of the request, the sender's side.
        const placed = await photosOfMessage(message.id)
        assert.deepEqual(
          placed.map((row) => [row.media_asset_id, row.position]),
          order.map((id, index) => [id, index + 1])
        )
        for (const row of placed) {
          assert.equal(row.conversation_id, scene.conversationId)
          assert.equal(row.shop_id, scene.shopId)
          assert.equal(row.side, sender.side)
        }
        // Kept: no time left, so the clean-up never takes them.
        for (const id of photos) {
          const asset = await assetRow(id)
          assert.isNull(asset.delete_after)
          assert.equal(asset.status, 'ready')
        }

        // The sender's times moved to the message's own `created_at`.
        const times = await db.rawQuery(
          `SELECT c.last_message_at = m.created_at AS last_message,
                  CASE m.author_side WHEN 'customer' THEN c.last_customer_message_at
                       ELSE c.last_shop_message_at END = m.created_at AS last_own,
                  CASE m.author_side WHEN 'customer' THEN c.customer_read_at
                       ELSE c.shop_read_at END = m.created_at AS own_read
             FROM conversations c, conversation_messages m
            WHERE c.id = ? AND m.id = ?`,
          [scene.conversationId, message.id]
        )
        assert.deepEqual(times.rows[0], { last_message: true, last_own: true, own_read: true })

        // One signal on each channel, with IDs and no photo; and one check of a reply email.
        await nextTurn()
        const payload = {
          type: 'message',
          conversation_id: scene.conversationId,
          message_id: message.id,
        }
        assert.sameDeepMembers(seen, [
          { channel: `chat/shops/${scene.shopId}`, payload },
          { channel: `chat/conversations/${scene.conversationId}`, payload },
        ])
        const after = await snapshot([scene.shopId], w.storage)
        assert.equal(after.checks, before.checks + 1)
        const checks = await queued('messaging.message_waiting')
        for (const id of photos) {
          assert.notInclude(JSON.stringify(checks.map((check) => check.data)), id)
        }
        // A send never asks the store: no signature, read, write or delete.
        assert.deepEqual(after.store, before.store)

        // The other side reads the same photos in the same order, at its own addresses.
        const read = await reader.request('GET', reader.messages)
        assert.equal(read.status, 200, read.text)
        const [newest, first] = read.body.data
        assert.equal(newest.id, message.id)
        assert.equal(newest.photo_count, 5)
        assert.deepEqual(
          newest.photos,
          order.map((id) => ({
            id,
            ...sizeOf(photos.indexOf(id)),
            thumb_url: reader.address(id, 'thumb'),
            full_url: reader.address(id, 'full'),
          }))
        )
        // The chat's first message has none, and says so.
        assert.equal(first.photo_count, 0)
        assert.deepEqual(first.photos, [])
        // And the sender's own read gives what the send answered.
        const own = await sender.request('GET', sender.messages)
        assert.deepEqual(own.body.data[0], message)
      } finally {
        stop()
      }
    })

  test(
    'T-SHOP-021 {name}: photos alone are a message with a null body, whether body is left out, null or empty, and they show as the newest message'
  )
    .with(SCENES)
    .run(async ({ assert }, { make }) => {
      const scene = await make()
      const { sender, reader } = scene
      const photos = await senderPhotos(scene, 3)
      const variants: [string, Record<string, unknown>][] = [
        ['left out', { body: undefined }],
        ['null', { body: null }],
        ['empty', { body: '' }],
      ]
      for (const [index, [label, overrides]] of variants.entries()) {
        const response = await sender.request(
          'POST',
          sender.messages,
          sendBody({ ...overrides, photo_ids: [photos[index]] })
        )
        assert.equal(response.status, 201, `${label}: ${response.text}`)
        const message = response.body.data
        assert.isNull(message.body, label)
        assert.equal(message.photo_count, 1, label)
        assert.deepEqual(
          message.photos.map((photo: { id: string }) => photo.id),
          [photos[index]],
          label
        )
        const stored = await db.from('conversation_messages').where('id', message.id).firstOrFail()
        assert.isNull(stored.body, label)
        assert.equal(stored.photo_count, 1, label)
      }
      // The newest message has no text, so the preview is null on both lists, and the count is 1.
      for (const party of [sender, reader]) {
        const list = await party.request('GET', party.conversations)
        assert.equal(list.status, 200, list.text)
        const row = list.body.data.find((item: { id: string }) => item.id === scene.conversationId)
        assert.isNull(row.last_message_preview)
        assert.equal(row.last_message_photo_count, 1)
      }
    })

  test(
    'T-SHOP-021 {name}: photo_ids that are empty, more than 5, repeated, not UUIDs or not a list are 422 on photo_ids, before the conversation is looked up, and nothing is written'
  )
    .with(SCENES)
    .run(async ({ assert }, { make }) => {
      const scene = await make()
      const { sender } = scene
      const [one, two] = await senderPhotos(scene, 2)
      const before = await snapshot([scene.shopId], w.storage)
      // [what is sent, the [field, code] pairs it is refused with; a null code is any]. Vine's
      // array length rules are named `array.minLength` and `array.maxLength`, a dotted name that the
      // problem items turn into `invalid` (app/exceptions/to_problem.ts), so 0 and 6 photos are that.
      const cases: [string, unknown, [string, string | null][]][] = [
        ['an empty list', [], [['photo_ids', 'invalid']]],
        ['six photos', Array.from({ length: 6 }, () => randomUUID()), [['photo_ids', 'invalid']]],
        ['a photo twice', [one, two, one], [['photo_ids', 'distinct']]],
        ['a photo twice in two spellings', [one, one.toUpperCase()], [['photo_ids', 'distinct']]],
        ['a value that is not a UUID', [one, 'not-a-uuid'], [['photo_ids.1', 'uuid']]],
        ['a number', [one, 12], [['photo_ids.1', null]]],
        ['a string', one, [['photo_ids', null]]],
        ['an object', { id: one }, [['photo_ids', null]]],
      ]
      for (const [label, photoIds, expected] of cases) {
        // For the chat and for one that does not exist: the form comes first.
        for (const path of [sender.messages, sender.messagesIn(randomUUID())]) {
          const response = await sender.request('POST', path, sendBody({ photo_ids: photoIds }))
          assert.equal(response.status, 422, `${label}: ${response.text}`)
          assert.equal(response.body.code, 'VALIDATION_FAILED', label)
          const got = fields(response.body)
          assert.deepEqual(
            got.map((pair) => pair[0]),
            expected.map((pair) => pair[0]),
            label
          )
          for (const [index, [, code]] of expected.entries()) {
            if (code !== null) assert.equal(got[index][1], code, label)
          }
        }
      }
      // A text with no photo_ids is welcome as ever, as is `null`, and a photo in upper case.
      const plain = await sender.request('POST', sender.messages, sendBody({ photo_ids: null }))
      assert.equal(plain.status, 201, plain.text)
      assert.deepEqual(plain.body.data.photos, [])
      assert.equal(plain.body.data.photo_count, 0)
      const loud = await sender.request(
        'POST',
        sender.messages,
        sendBody({ photo_ids: [one.toUpperCase()] })
      )
      assert.equal(loud.status, 201, loud.text)
      assert.equal(loud.body.data.photos[0].id, one)

      const after = await snapshot([scene.shopId], w.storage)
      // Nothing but the two good sends: two messages, one photo placed, one kept.
      assert.lengthOf(after.messages, before.messages.length + 2)
      assert.lengthOf(
        after.photos.filter((row: { message_id: string | null }) => row.message_id !== null),
        1
      )
      const untouched = await assetRow(two)
      assert.isNotNull(untouched.delete_after)
    })

  test(
    'T-SHOP-021 {name}: no text and no photo is 422 required on body, and a message with a photo may leave the text out'
  )
    .with(SCENES)
    .run(async ({ assert }, { make }) => {
      const scene = await make()
      const { sender } = scene
      const before = await snapshot([scene.shopId], w.storage)
      for (const overrides of [
        { body: undefined },
        { body: null },
        { body: '   ' },
        { body: undefined, photo_ids: null },
      ]) {
        const response = await sender.request('POST', sender.messages, sendBody(overrides))
        assert.equal(response.status, 422, response.text)
        assert.deepEqual(fields(response.body), [['body', 'required']])
      }
      assert.deepEqual(await snapshot([scene.shopId], w.storage), before)
    })

  test(
    'T-SHOP-021 {name}: each cause of photo_unavailable is 422 on its index with the text not written, nothing kept, taken over or signalled, and the other photo still goes'
  )
    .with([
      { name: 'an account', make: accountScene },
      { name: 'a shop member', make: memberScene },
    ])
    .run(async ({ assert }, { make }) => {
      const scene = await make()
      const { sender } = scene
      const messageLimit = sender.side === 'shop' ? 'chat_message_shop' : 'chat_message'
      for (const cause of CAUSES) {
        const label = `${sender.side}: ${cause.name}`
        // Two sends a cause, more together than one minute allows (T-SEC-051).
        await forgetKeys(messageLimit, sender.userId as string)
        const [good] = await senderPhotos(scene, 1)
        const bad = await cause.photo(scene, assert)
        const before = await snapshot([scene.shopId], w.storage)
        const assets = () => db.from('media_assets').whereIn('id', [good, bad]).orderBy('id')
        const assetsBefore = await assets()
        const { seen, stop } = listen()
        try {
          const response = await sender.request(
            'POST',
            sender.messages,
            sendBody({ photo_ids: [good, bad] })
          )
          assert.equal(response.status, 422, `${label}: ${response.text}`)
          assert.equal(response.body.code, 'VALIDATION_FAILED', label)
          assert.deepEqual(fields(response.body), unavailable(1), label)
          assert.equal(response.body.errors[0].message, UNAVAILABLE_TEXT, label)
          // The text is not written, the good photo is not kept, nothing moved, nothing was signalled.
          assert.deepEqual(await snapshot([scene.shopId], w.storage), before, label)
          assert.deepEqual(await assets(), assetsBefore, label)
          await nextTurn()
          assert.lengthOf(seen, 0, label)
        } finally {
          stop()
        }
        // Nothing of the refusal holds the good photo: it goes in the next message.
        const next = await sender.request('POST', sender.messages, sendBody({ photo_ids: [good] }))
        assert.equal(next.status, 201, `${label}: ${next.text}`)
        assert.equal(next.body.data.photos[0].id, good, label)
      }
    })

  test('T-SHOP-021 T-SEC-006 the answer is the same whatever the cause, so it says nothing about a photo of somebody else’s', async ({
    assert,
  }) => {
    const scene = await accountScene()
    const [good] = await senderPhotos(scene, 1)
    const bodies: [string, Record<string, unknown>][] = []
    for (const cause of CAUSES) {
      const bad = await cause.photo(scene, assert)
      const response = await scene.sender.request(
        'POST',
        scene.sender.messages,
        sendBody({ photo_ids: [good, bad] })
      )
      assert.equal(response.status, 422, `${cause.name}: ${response.text}`)
      bodies.push([cause.name, withoutRequestId(response.body)])
    }
    for (const [name, body] of bodies) assert.deepEqual(body, bodies[0][1], name)
  })

  test(
    'T-SHOP-021 {name}: every failing index is reported, in request order, and the photos that can be sent are not kept'
  )
    .with(SCENES)
    .run(async ({ assert }, { make }) => {
      const scene = await make()
      const { sender } = scene
      const [first, second] = await senderPhotos(scene, 2)
      const wrongSide = await chatPhoto(chatOf(scene), otherSide(sender.side))
      const before = await snapshot([scene.shopId], w.storage)
      const ids = [randomUUID(), first, wrongSide, second, randomUUID()]
      const response = await sender.request('POST', sender.messages, sendBody({ photo_ids: ids }))
      assert.equal(response.status, 422, response.text)
      assert.deepEqual(fields(response.body), unavailable(0, 2, 4))
      for (const item of response.body.errors) assert.equal(item.message, UNAVAILABLE_TEXT)
      assert.deepEqual(await snapshot([scene.shopId], w.storage), before)
    })
})

test.group('T-SHOP-021 the order of the checks of a send', (group) => {
  const w = useWorld(group)

  test('T-SHOP-021 sendMessage checks the switch, the form, the conversation and the shop’s status before the photos, which come last, and each refusal writes nothing', async ({
    assert,
  }) => {
    const scene = await accountScene()
    const { sender } = scene
    const [good] = await senderPhotos(scene, 1)
    const bad = randomUUID()
    const before = await snapshot([scene.shopId], w.storage)
    const post = (path: string, body: Record<string, unknown>) => sender.request('POST', path, body)
    const stranger = await accountScene()

    // The switch comes first, before the form and the conversation.
    await setSetting('chat_enabled', false)
    const paused = await post(sender.messagesIn(randomUUID()), { photo_ids: ['x'] })
    assert.equal(paused.status, 503, paused.text)
    assert.equal(paused.body.code, 'PROVIDER_UNAVAILABLE')
    assert.equal(paused.body.detail, 'Chat is paused.')
    await setSetting('chat_enabled', true)

    // The form (422) comes before the conversation (404); the text before the photos.
    const form = await post(sender.messagesIn(randomUUID()), sendBody({ photo_ids: [good, good] }))
    assert.equal(form.status, 422, form.text)
    assert.deepEqual(fields(form.body), [['photo_ids', 'distinct']])
    const text = await post(sender.messages, sendBody({ body: 'a'.repeat(2001), photo_ids: [bad] }))
    assert.equal(text.status, 422, text.text)
    assert.deepEqual(fields(text.body), [['body', 'max_length']])

    // The conversation in the caller's scope (404, as for an unknown ID) before the photos.
    for (const path of [
      sender.messagesIn(randomUUID()),
      sender.messagesIn(stranger.conversationId),
    ]) {
      const gone = await post(path, sendBody({ photo_ids: [good, bad] }))
      assert.equal(gone.status, 404, gone.text)
      assert.equal(gone.body.code, 'NOT_FOUND')
    }

    // With an active shop the photos are the last check.
    const refused = await post(sender.messages, sendBody({ photo_ids: [good, bad] }))
    assert.equal(refused.status, 422, refused.text)
    assert.deepEqual(fields(refused.body), unavailable(1))

    // A shop that is not `active` is 403 before the photos, bad or good, and says no status.
    await setShopStatus(scene.shopId, 'suspended')
    for (const photoIds of [[good, bad], [good]]) {
      const closed = await post(sender.messages, sendBody({ photo_ids: photoIds }))
      assert.equal(closed.status, 403, closed.text)
      assert.equal(closed.body.code, 'SHOP_NOT_ACTIVE')
      assert.notProperty(closed.body, 'shop_status')
      assert.notProperty(closed.body, 'suspension_mode')
    }
    assert.deepEqual(await snapshot([scene.shopId], w.storage), before)
  })

  test('T-SHOP-021 sendShopMessage checks the permission, the gate, the switch, the form and the conversation before the photos, and a retry before them', async ({
    assert,
  }) => {
    const scene = await memberScene()
    const { sender } = scene
    const [good] = await senderPhotos(scene, 1)
    const bad = randomUUID()
    const before = await snapshot([scene.shopId], w.storage)
    const post = (path: string, body: Record<string, unknown>) => sender.request('POST', path, body)
    const stranger = await accountScene()

    // `shop.messages.reply` first: a viewer and a catalog editor are 403 whatever they send.
    for (const role of ['viewer', 'catalog_editor']) {
      const member = await memberOf({ shopId: scene.shopId }, role)
      const denied = await member.request(
        'POST',
        sender.messages,
        sendBody({ photo_ids: [good, bad] })
      )
      assert.equal(denied.status, 403, `${role}: ${denied.text}`)
      assert.equal(denied.body.code, 'FORBIDDEN', role)
    }

    await setSetting('chat_enabled', false)
    const paused = await post(sender.messages, sendBody({ photo_ids: [good, good] }))
    assert.equal(paused.status, 503, paused.text)
    assert.equal(paused.body.detail, 'Chat is paused.')
    await setSetting('chat_enabled', true)

    const form = await post(sender.messagesIn(randomUUID()), sendBody({ photo_ids: [good, good] }))
    assert.equal(form.status, 422, form.text)
    assert.deepEqual(fields(form.body), [['photo_ids', 'distinct']])

    // Another shop's conversation and an unknown one are the same 404, before the photos.
    for (const id of [randomUUID(), stranger.conversationId]) {
      const gone = await post(sender.messagesIn(id), sendBody({ photo_ids: [good, bad] }))
      assert.equal(gone.status, 404, gone.text)
      assert.equal(gone.body.code, 'NOT_FOUND')
    }

    const refused = await post(sender.messages, sendBody({ photo_ids: [bad, good] }))
    assert.equal(refused.status, 422, refused.text)
    assert.deepEqual(fields(refused.body), unavailable(0))
    assert.deepEqual(await snapshot([scene.shopId], w.storage), before)

    // A retry is answered before any photo is looked at, bad ones included.
    const clientMessageId = randomUUID()
    const sent = await post(sender.messages, {
      client_message_id: clientMessageId,
      photo_ids: [good],
    })
    assert.equal(sent.status, 201, sent.text)
    const retried = await post(sender.messages, {
      client_message_id: clientMessageId,
      photo_ids: [bad, randomUUID()],
    })
    assert.equal(retried.status, 200, retried.text)
    assert.deepEqual(retried.body, sent.body)

    // A shop that is not `active` is the gate's 403, also for the retry of a message sent before.
    await setShopStatus(scene.shopId, 'suspended')
    for (const body of [
      sendBody({ photo_ids: [bad] }),
      { client_message_id: clientMessageId, photo_ids: [good] },
    ]) {
      const closed = await post(sender.messages, body)
      assert.equal(closed.status, 403, closed.text)
      assert.equal(closed.body.code, 'SHOP_NOT_ACTIVE')
    }
  })

  test(
    'T-SHOP-021 {name}: a retry with the same client_message_id answers the first message with its photos and looks at no photo'
  )
    .with(SCENES)
    .run(async ({ assert }, { make }) => {
      const scene = await make()
      const { sender } = scene
      const [first, second, third] = await senderPhotos(scene, 3)
      const clientMessageId = randomUUID()
      const request = (photoIds: unknown) =>
        sender.request('POST', sender.messages, {
          client_message_id: clientMessageId,
          body: 'Two views.',
          photo_ids: photoIds,
        })
      const sentAt = await request([second, first])
      assert.equal(sentAt.status, 201, sentAt.text)
      assert.deepEqual(
        sentAt.body.data.photos.map((photo: { id: string }) => photo.id),
        [second, first]
      )
      const before = await snapshot([scene.shopId], w.storage)
      const { seen, stop } = listen()
      try {
        // The same request again, and a retry that names other photos, bad ones, or none.
        for (const photoIds of [
          [second, first],
          [third],
          [randomUUID(), randomUUID()],
          undefined,
        ]) {
          const retried = await request(photoIds)
          assert.equal(retried.status, 200, retried.text)
          assert.deepEqual(retried.body, sentAt.body)
        }
        // Nothing was written, kept, attached or sent: the third photo is still unsent and has its time.
        assert.deepEqual(await snapshot([scene.shopId], w.storage), before)
        const rows = await messagesOf(scene.conversationId)
        assert.lengthOf(
          rows.filter((row) => row.client_message_id === clientMessageId),
          1
        )
        assert.isNotNull(await deleteAfterOf(third))
        assert.isNull(await messageOfPhoto(third))
        await nextTurn()
        assert.lengthOf(seen, 0)
      } finally {
        stop()
      }

      if (sender.side === 'shop') {
        // The shop's gate comes first: a suspended shop answers 403 to its own retry as well.
        await setShopStatus(scene.shopId, 'suspended')
        const closed = await request([second, first])
        assert.equal(closed.status, 403, closed.text)
        assert.equal(closed.body.code, 'SHOP_NOT_ACTIVE')
        return
      }
      // A customer's retry is the first call's answer even once the shop is not `active`; a new message is not.
      await setShopStatus(scene.shopId, 'suspended')
      const again = await request([second, first])
      assert.equal(again.status, 200, again.text)
      assert.deepEqual(again.body, sentAt.body)
      const fresh = await sender.request('POST', sender.messages, sendBody({ photo_ids: [third] }))
      assert.equal(fresh.status, 403, fresh.text)
      assert.equal(fresh.body.code, 'SHOP_NOT_ACTIVE')
      assert.deepEqual(await snapshot([scene.shopId], w.storage), before)
    })

  test(
    'T-SHOP-021 T-SEC-003 {name}: a member that is no input, a shop_id, a position or a side, is 422 unknown_field and nothing is written'
  )
    .with(SCENES)
    .run(async ({ assert }, { make }) => {
      const scene = await make()
      const [photo] = await senderPhotos(scene, 1)
      const before = await snapshot([scene.shopId], w.storage)
      const response = await scene.sender.request(
        'POST',
        scene.sender.messages,
        sendBody({
          photo_ids: [photo],
          shop_id: randomUUID(),
          conversation_id: randomUUID(),
          position: 1,
          side: otherSide(scene.sender.side),
          photo_count: 5,
          photos: [],
        })
      )
      assert.equal(response.status, 422, response.text)
      assert.deepEqual(fields(response.body), [
        ['shop_id', 'unknown_field'],
        ['conversation_id', 'unknown_field'],
        ['position', 'unknown_field'],
        ['side', 'unknown_field'],
        ['photo_count', 'unknown_field'],
        ['photos', 'unknown_field'],
      ])
      assert.deepEqual(await snapshot([scene.shopId], w.storage), before)
    })
})

test.group('T-SHOP-021 a photo joins only a message of its own chat', (group) => {
  const w = useWorld(group)

  test('T-SHOP-021 T-SEC-001 T-SEC-006 T-SEC-046 a photo of one chat is refused in another chat of the same caller, of the same shop, of another shop and of another customer or browser, and its own chat can still send it', async ({
    assert,
  }) => {
    const scene = await accountScene()
    const own = await chatPhoto(chatOf(scene), 'customer')

    // The same account's second chat with the same shop.
    const second = await accountChat(scene.shopId, scene.sender.userId as string)
    const inSecond = await scene.sender.request(
      'POST',
      scene.sender.messagesIn(second.id),
      sendBody({ photo_ids: [own] })
    )
    assert.equal(inSecond.status, 422, inSecond.text)
    assert.deepEqual(fields(inSecond.body), unavailable(0))

    // Another customer of the same shop, and a customer of another shop, name the photo of this chat in their own.
    const otherShop = await activeShop()
    for (const shopId of [scene.shopId, otherShop.id]) {
      const { user, client } = await customer()
      const theirs = await accountChat(shopId, user.id)
      const path = `/api/v1/conversations/${theirs.id}/messages`
      const stolen = await call(client, 'POST', path, sendBody({ photo_ids: [own] }))
      assert.equal(stolen.status, 422, stolen.text)
      assert.deepEqual(fields(stolen.body), unavailable(0))
    }
    // A guest browser of the same shop does the same with its own chat.
    const guestOnly = await chatGuest()
    const guestChatOfShop = await guestChat(scene.shopId, { started_visitor_id: guestOnly.id })
    const byGuest = await callWith(
      guestOnly.client,
      guestOnly.token,
      'POST',
      `/api/v1/conversations/${guestChatOfShop.id}/messages`,
      sendBody({ photo_ids: [own] })
    )
    assert.equal(byGuest.status, 422, byGuest.text)
    assert.deepEqual(fields(byGuest.body), unavailable(0))
    // And a photo of that guest's chat is no better in the account's.
    const guestsPhoto = await chatPhoto(
      { id: guestChatOfShop.id, shopId: scene.shopId },
      'customer'
    )
    const byAccount = await scene.sender.request(
      'POST',
      scene.sender.messages,
      sendBody({ photo_ids: [guestsPhoto] })
    )
    assert.equal(byAccount.status, 422, byAccount.text)
    assert.deepEqual(fields(byAccount.body), unavailable(0))

    // The photo is where it was: no message, still with its time, nothing of it kept.
    const row = await photoRow(own)
    assert.isNull(row.message_id)
    assert.isNull(row.position)
    assert.equal(row.conversation_id, scene.conversationId)
    assert.isNotNull(await deleteAfterOf(own))
    assert.isNotNull(await deleteAfterOf(guestsPhoto))
    const rowsOfSecond = await messagesOf(second.id)
    assert.lengthOf(rowsOfSecond, 1)

    // Its own chat can still send it, and then no photo is in a message of another conversation.
    const sent = await scene.sender.request(
      'POST',
      scene.sender.messages,
      sendBody({ photo_ids: [own] })
    )
    assert.equal(sent.status, 201, sent.text)
    assert.equal(await messageOfPhoto(own), sent.body.data.id)
    const crossed = await db.rawQuery(
      `SELECT count(*)::int AS n
         FROM conversation_photos p JOIN conversation_messages m ON m.id = p.message_id
        WHERE m.conversation_id <> p.conversation_id`
    )
    assert.equal(crossed.rows[0].n, 0)
  })

  test('T-SHOP-021 T-SHOP-124 the compare-and-set that attaches a photo moves only an unsent photo of its own chat and side, and a miss rolls the message back', async ({
    assert,
  }) => {
    const scene = await accountScene()
    const chat = chatOf(scene)
    const elsewhere = await accountChat(scene.shopId, await insertUser())
    const there = { id: elsewhere.id, shopId: scene.shopId }
    const mine = await chatPhoto(chat, 'customer')
    const wrongSide = await chatPhoto(chat, 'shop')
    const theirs = await chatPhoto(there, 'customer')
    const sentAlready = await chatPhoto(chat, 'customer')
    const sentIn = await scene.sender.request(
      'POST',
      scene.sender.messages,
      sendBody({ photo_ids: [sentAlready] })
    )
    assert.equal(sentIn.status, 201, sentIn.text)

    // A message of the chat, and one of the other chat, written as `appendMessage` writes them.
    const message = async (target: Chat) => {
      const [row] = await db
        .table('conversation_messages')
        .insert({
          conversation_id: target.id,
          shop_id: target.shopId,
          author_side: 'customer',
          author_user_id: null,
          kind: 'message',
          body: null,
          photo_count: 1,
          client_message_id: randomUUID(),
        })
        .returning('id')
      return row.id as string
    }
    const messageHere = await message(chat)
    const messageThere = await message(there)

    // Each of these misses the statement's conditions, so none is attached and the call throws.
    const misses: [string, Chat, Side, string, string][] = [
      ['a photo of another chat', chat, 'customer', messageHere, theirs],
      ['the same photo in the other chat’s message', there, 'customer', messageThere, mine],
      ['a photo of the other side', chat, 'customer', messageHere, wrongSide],
      ['a photo that a message holds already', chat, 'customer', messageHere, sentAlready],
      ['a photo that does not exist', chat, 'customer', messageHere, randomUUID()],
    ]
    for (const [label, target, side, messageId, photoId] of misses) {
      const error = await withTx((trx) =>
        attachPhotos(trx, target, side, messageId, [photoId])
      ).then(
        () => null,
        (reason: unknown) => reason
      )
      assert.instanceOf(error, InvariantViolation, label)
    }
    assert.isNull(await messageOfPhoto(mine))
    assert.isNull(await messageOfPhoto(theirs))
    assert.isNull(await messageOfPhoto(wrongSide))
    assert.notEqual(await messageOfPhoto(sentAlready), messageHere)

    // One miss among several rolls the whole statement back, the photos that matched too.
    const mixed = await withTx((trx) =>
      attachPhotos(trx, chat, 'customer', messageHere, [mine, theirs])
    ).then(
      () => null,
      (reason: unknown) => reason
    )
    assert.instanceOf(mixed, InvariantViolation)
    assert.isNull(await messageOfPhoto(mine))

    // The right photo of the right chat is attached, in the places given.
    const another = await chatPhoto(chat, 'customer')
    await withTx((trx) => attachPhotos(trx, chat, 'customer', messageHere, [another, mine]))
    const placed = await photosOfMessage(messageHere)
    assert.deepEqual(
      placed.map((row) => [row.media_asset_id, row.position]),
      [
        [another, 1],
        [mine, 2],
      ]
    )
  })

  test(
    'T-SHOP-021 {name}: a refused photo takes no chat over for a guest who reaches it through an email, and a send that goes through does (07 §4.6)'
  )
    .with([
      { name: 'a guest through an emailed link', make: linkScene },
      { name: 'a guest with a verified email', make: verifiedScene },
    ])
    .run(async ({ assert }, { make }) => {
      const scene = await make()
      const starter = (await startedBy(scene.conversationId)) as string
      assert.notEqual(starter, scene.visitorId)
      const [good] = await senderPhotos(scene, 1)
      const body = (photoIds: string[]) => sendBody({ photo_ids: photoIds })
      const before = await snapshot([scene.shopId], w.storage)

      // A send that names a photo that cannot go changes nothing, so the chat is still its starter's.
      const refused = await scene.sender.request(
        'POST',
        scene.sender.messages,
        body([good, randomUUID()])
      )
      assert.equal(refused.status, 422, refused.text)
      assert.deepEqual(await snapshot([scene.shopId], w.storage), before)
      assert.equal(await startedBy(scene.conversationId), starter)
      assert.isNull(await provedAtOf(scene.conversationId))

      // The same through `startConversation`, which reuses the chat the browser reaches.
      const start = {
        shop_slug: scene.shopSlug,
        entry_point: 'cart',
        item: null,
        client_message_id: randomUUID(),
        body: 'Is it still there?',
      }
      const startRefused = await scene.sender.request('POST', START, {
        ...start,
        photo_ids: [good, randomUUID()],
      })
      assert.equal(startRefused.status, 422, startRefused.text)
      assert.deepEqual(fields(startRefused.body), unavailable(1))
      assert.deepEqual(await snapshot([scene.shopId], w.storage), before)
      assert.equal(await startedBy(scene.conversationId), starter)

      // A send that goes through takes the chat over, and the photo is in its message.
      const sent = await scene.sender.request('POST', scene.sender.messages, body([good]))
      assert.equal(sent.status, 201, sent.text)
      const taken = await conversationRow(scene.conversationId)
      assert.equal(taken.started_visitor_id, scene.visitorId)
      assert.isNotNull(taken.guest_email_proved_at)
      assert.equal(await messageOfPhoto(good), sent.body.data.id)
    })
})

test.group('T-SHOP-021 the lists and the thread', (group) => {
  useWorld(group)

  test('T-SHOP-021 the two lists count the photos of the newest message, and show no preview for photos alone', async ({
    assert,
  }) => {
    const scene = await accountScene()
    const { sender, reader } = scene
    const rowOf = async (party: Party) => {
      const list = await party.request('GET', party.conversations)
      assert.equal(list.status, 200, list.text)
      return list.body.data.find((item: { id: string }) => item.id === scene.conversationId)
    }
    const both = async (preview: string | null, photos: number, label: string) => {
      for (const party of [sender, reader]) {
        const row = await rowOf(party)
        assert.equal(row.last_message_preview, preview, `${party.side}: ${label}`)
        assert.equal(row.last_message_photo_count, photos, `${party.side}: ${label}`)
      }
    }
    // The chat's first message is a text.
    await both('Is this kurta still in stock?', 0, 'the first message')

    const [one, two, three] = await senderPhotos(scene, 3)
    const withText = await sender.request(
      'POST',
      sender.messages,
      sendBody({ body: 'Two views.', photo_ids: [one, two] })
    )
    assert.equal(withText.status, 201, withText.text)
    await both('Two views.', 2, 'text and two photos')

    const alone = await sender.request(
      'POST',
      sender.messages,
      sendBody({ body: undefined, photo_ids: [three] })
    )
    assert.equal(alone.status, 201, alone.text)
    await both(null, 1, 'a photo alone')

    const answer = await sender.request('POST', sender.messages, sendBody({ body: 'Thanks.' }))
    assert.equal(answer.status, 201, answer.text)
    await both('Thanks.', 0, 'a text alone')

    // The shop answers with a photo alone: the count follows the newest message, whoever wrote it.
    const shopPhoto = await chatPhoto(chatOf(scene), 'shop')
    const shopSays = await reader.request(
      'POST',
      reader.messages,
      sendBody({ body: undefined, photo_ids: [shopPhoto] })
    )
    assert.equal(shopSays.status, 201, shopSays.text)
    await both(null, 1, 'the shop’s photo alone')
  })

  test('T-SHOP-021 a message of photos alone makes the other side unread and leaves the sender’s own mark as it was, on both lists, for each direction', async ({
    assert,
  }) => {
    const scene = await accountScene()
    const { sender, reader } = scene
    const id = scene.conversationId
    // Both have read everything there is: the shop up to the customer's first message, the customer up to nothing, since the shop has written nothing.
    await db.rawQuery(
      'UPDATE conversations SET shop_read_at = last_customer_message_at WHERE id = ?',
      [id]
    )
    const before = [await listedRow(assert, sender, id), await listedRow(assert, reader, id)]
    assert.deepEqual(
      before.map((row) => row.unread),
      [false, false]
    )

    // The customer sends photos alone: the shop has something unread, with the count, and the customer's own mark is as it was.
    const [one, two] = await senderPhotos(scene, 2)
    const fromCustomer = await sender.request(
      'POST',
      sender.messages,
      sendBody({ body: undefined, photo_ids: [one, two] })
    )
    assert.equal(fromCustomer.status, 201, fromCustomer.text)
    const shopRow = await listedRow(assert, reader, id)
    const customerRow = await listedRow(assert, sender, id)
    assert.isTrue(shopRow.unread)
    assert.equal(shopRow.last_message_photo_count, 2)
    assert.isNull(shopRow.last_message_preview)
    assert.isFalse(customerRow.unread)
    assert.equal(customerRow.last_message_photo_count, 2)

    // The shop reads, and answers with one photo alone: now the customer has something unread, and the shop's own mark is as it was.
    await db.rawQuery(
      'UPDATE conversations SET shop_read_at = last_customer_message_at WHERE id = ?',
      [id]
    )
    const shopPhoto = await chatPhoto(chatOf(scene), 'shop')
    const fromShop = await reader.request(
      'POST',
      reader.messages,
      sendBody({ body: undefined, photo_ids: [shopPhoto] })
    )
    assert.equal(fromShop.status, 201, fromShop.text)
    const customerAfter = await listedRow(assert, sender, id)
    const shopAfter = await listedRow(assert, reader, id)
    assert.isTrue(customerAfter.unread)
    assert.equal(customerAfter.last_message_photo_count, 1)
    assert.isNull(customerAfter.last_message_preview)
    assert.isFalse(shopAfter.unread)
    assert.equal(shopAfter.last_message_photo_count, 1)
  })

  test('T-SHOP-021 a list row says what the newest message says, not the newest row: an item card after a message with photos changes neither the preview nor the count', async ({
    assert,
  }) => {
    const scene = await accountScene()
    const { sender, reader } = scene
    const own = await listed(
      { id: scene.shopId, slug: scene.shopSlug, name: scene.shopName },
      { title: 'Linen shirt' }
    )
    const [one, two] = await senderPhotos(scene, 2)
    const sent = await sender.request(
      'POST',
      sender.messages,
      sendBody({ body: 'Two views.', photo_ids: [one, two] })
    )
    assert.equal(sent.status, 201, sent.text)
    // A card of the customer's, newer than the message: the newest row of the chat, no message.
    await db.table('conversation_messages').insert({
      conversation_id: scene.conversationId,
      shop_id: scene.shopId,
      author_side: 'customer',
      author_user_id: sender.userId,
      kind: 'item',
      product_id: own.productId,
    })
    for (const party of [sender, reader]) {
      const row = await listedRow(assert, party, scene.conversationId)
      assert.equal(row.latest_item.type, 'product', `${party.side}: the card is on the row`)
      assert.equal(row.last_message_preview, 'Two views.', party.side)
      assert.equal(row.last_message_photo_count, 2, party.side)
    }
    // And a text after it is the newest message, with no photo.
    const text = await sender.request('POST', sender.messages, sendBody({ body: 'Thanks.' }))
    assert.equal(text.status, 201, text.text)
    for (const party of [sender, reader]) {
      const row = await listedRow(assert, party, scene.conversationId)
      assert.equal(row.last_message_preview, 'Thanks.', party.side)
      assert.equal(row.last_message_photo_count, 0, party.side)
    }
  })

  test('T-SHOP-021 a thread shows photos in position order, a photo removed by hand is the difference of photo_count and photos, and a file that is no longer ready is not shown', async ({
    assert,
  }) => {
    const scene = await accountScene()
    const { sender, reader } = scene
    const [one, two, three, four] = await senderPhotos(scene, 4)
    const sent = await sender.request(
      'POST',
      sender.messages,
      sendBody({ photo_ids: [three, one, four, two] })
    )
    assert.equal(sent.status, 201, sent.text)
    const messageId = sent.body.data.id

    // The operator's removal by hand deletes the row of one photo, and the message stays as it is.
    await db.from('conversation_photos').where('media_asset_id', one).delete()
    // A file that the clean-up has taken is not shown either.
    await db.from('media_assets').where('id', four).update({ status: 'deleted' })

    for (const party of [sender, reader]) {
      const read = await party.request('GET', party.messages)
      assert.equal(read.status, 200, read.text)
      const message = read.body.data.find((item: { id: string }) => item.id === messageId)
      assert.equal(message.photo_count, 4, party.side)
      assert.deepEqual(
        message.photos.map((photo: { id: string }) => photo.id),
        [three, two],
        party.side
      )
      assert.deepEqual(
        message.photos.map((photo: { thumb_url: string }) => photo.thumb_url),
        [party.address(three, 'thumb'), party.address(two, 'thumb')],
        party.side
      )
    }
    // The places keep their gap.
    const places = await db
      .from('conversation_photos')
      .where('message_id', messageId)
      .orderBy('position')
    assert.deepEqual(
      places.map((row) => [row.media_asset_id, row.position]),
      [
        [three, 1],
        [four, 3],
        [two, 4],
      ]
    )
  })
})

test.group('T-SHOP-021 the reads of a page of messages', (group) => {
  useWorld(group)

  // The statements of `sql` that read the photo tables.
  const photoReads = (statements: string[]) =>
    statements.filter((sql) => sql.includes('conversation_photos') || sql.includes('media_assets'))
      .length

  test('T-SHOP-021 a page of 30 messages with photos reads them in two statements at most, and one of text alone in none, for either side', async ({
    assert,
  }) => {
    const withPhotos = await accountScene()
    // The chat's first message and 30 more, each with one or two photos: the newest 30 fill the page.
    await writeThread(withPhotos, 30, (index) => 1 + (index % 2))
    const owner = { kind: 'user', userId: withPhotos.sender.userId as string } as const
    for (const [label, scope] of [
      ['the customer', { customer: owner }],
      ['the shop', { shopId: withPhotos.shopId }],
    ] as const) {
      const { value: page, statements } = await recordQueries(() =>
        conversationMessages(scope, withPhotos.conversationId, { limit: 30, seek: null })
      )
      assert.isNotNull(page, label)
      assert.lengthOf(page!.items, 30, label)
      // Every message of the page has the photos it was written with, in their places.
      for (const item of page!.items) {
        assert.lengthOf(item.photos, item.photoCount, label)
        assert.isAbove(item.photoCount, 0, label)
      }
      assert.isAtLeast(photoReads(statements), 1, `${label}: the photos were read`)
      assert.isAtMost(photoReads(statements), 2, `${label}: not one read for each message`)
    }

    const textOnly = await accountScene()
    await writeThread(textOnly, 30, () => 0)
    const { value: page, statements } = await recordQueries(() =>
      conversationMessages(
        { customer: { kind: 'user', userId: textOnly.sender.userId as string } },
        textOnly.conversationId,
        { limit: 30, seek: null }
      )
    )
    assert.lengthOf(page!.items, 30)
    for (const item of page!.items) assert.deepEqual(item.photos, [])
    assert.equal(photoReads(statements), 0, 'a page of text alone asks for no photo')
  })
})

/*
 * `startConversation` with photos (docs/06 §13.8 "Order of checks on a start", "Photos"): one that
 * reuses the customer's chat takes the photos after the item card; one that would create the chat
 * refuses every photo, after the shop, item and `guest` checks and before the two start limits,
 * and writes nothing, not even a browser's row.
 */
const contact = () => ({ name: 'Sita Shrestha', email: 'sita@example.com', age_confirmed: true })
const productItem = (publicId: string) => ({ type: 'product', product_public_id: publicId })

function startBody(shop: { slug: string }, overrides: Record<string, unknown> = {}) {
  return {
    shop_slug: shop.slug,
    entry_point: 'cart',
    item: null,
    client_message_id: randomUUID(),
    body: 'Can you deliver to Pokhara by Friday?',
    ...overrides,
  }
}

// A shop with a listed product, and who starts: a caller with no chat with it yet.
type Starter = {
  shop: OwnerShop
  product: Listed
  // What a start of this caller sends as `guest`, for those who need it.
  guest: Record<string, unknown> | null
  request: (body: Record<string, unknown>) => Promise<Reply>
  // The points of the two start limits this caller has taken: [browser, network]; null for a user.
  points: () => Promise<[number | null, number | null] | null>
}

async function shopWithProduct() {
  const shop = await createOwnerShop()
  const product = await listed(
    { id: shop.shopId, slug: shop.slug, name: shop.name },
    {
      title: 'Linen kurta',
    }
  )
  return { shop, product }
}

async function accountStarter(): Promise<Starter> {
  const { shop, product } = await shopWithProduct()
  const { client } = await customer()
  return {
    shop,
    product,
    guest: null,
    request: (body) => call(client, 'POST', START, body),
    points: async () => null,
  }
}

// A browser that the database knows (a row) and that has no chat with the shop.
async function knownGuestStarter(): Promise<Starter> {
  const { shop, product } = await shopWithProduct()
  const g = await chatGuest()
  const hex = limitKeyOf(g.token)
  return {
    shop,
    product,
    guest: contact(),
    request: (body) => callWith(g.client, g.token, 'POST', START, body),
    points: async () => [
      await pointsOf('chat_start_guest', hex),
      await pointsOf('chat_start_guest_ip', clientNetwork(g.client.ip)),
    ],
  }
}

// A browser with a `dn_chat` cookie that no row names yet: its first start would make its row.
async function newGuestStarter(): Promise<Starter> {
  const { shop, product } = await shopWithProduct()
  const client = await visitor()
  const token = newChatToken()
  const hex = limitKeyOf(token)
  return {
    shop,
    product,
    guest: contact(),
    request: (body) => callWith(client, token, 'POST', START, body),
    points: async () => [
      await pointsOf('chat_start_guest', hex),
      await pointsOf('chat_start_guest_ip', clientNetwork(client.ip)),
    ],
  }
}

const STARTERS = [
  { name: 'an account', make: accountStarter },
  { name: 'a known guest browser', make: knownGuestStarter },
  { name: 'a browser that no row names yet', make: newGuestStarter },
]

test.group('T-SHOP-021 startConversation with photos', (group) => {
  const w = useWorld(group)

  test(
    'T-SHOP-021 a start that reuses the chat sends the photos after the item card, in the order given, and answers 200 with them'
  )
    .with([
      { name: 'an account', make: accountScene },
      { name: 'a guest', make: guestScene },
    ])
    .run(async ({ assert }, { make }) => {
      const scene = await make()
      // The shop of the chat lists a product of its own for the card.
      const own = await listed(
        { id: scene.shopId, slug: scene.shopSlug, name: scene.shopName },
        { title: 'Linen shirt' }
      )
      const [one, two] = await senderPhotos(scene, 2)
      const before = await snapshot([scene.shopId], w.storage)
      const { seen, stop } = listen()
      try {
        const response = await scene.sender.request('POST', START, {
          shop_slug: scene.shopSlug,
          entry_point: 'product',
          item: productItem(own.publicId),
          client_message_id: randomUUID(),
          body: 'About this one',
          photo_ids: [two, one],
          guest: scene.visitorId === null ? undefined : contact(),
        })
        assert.equal(response.status, 200, response.text)
        const { conversation_id: conversationId, message } = response.body.data
        assert.equal(conversationId, scene.conversationId)
        assert.equal(message.body, 'About this one')
        assert.equal(message.photo_count, 2)
        assert.deepEqual(
          message.photos,
          [two, one].map((id) => ({
            id,
            ...sizeOf(id === one ? 0 : 1),
            thumb_url: scene.sender.address(id, 'thumb'),
            full_url: scene.sender.address(id, 'full'),
          }))
        )

        // The card first, with no photo, then the message that holds them; the first message as it was.
        const rows = await messagesOf(scene.conversationId)
        assert.deepEqual(
          rows.map((row) => [row.kind, row.photo_count]),
          [
            ['message', 0],
            ['item', 0],
            ['message', 2],
          ]
        )
        assert.equal(rows[1].product_id, own.productId)
        assert.equal(rows[2].id, message.id)
        const placed = await photosOfMessage(message.id)
        assert.deepEqual(
          placed.map((row) => [row.media_asset_id, row.position]),
          [
            [two, 1],
            [one, 2],
          ]
        )
        assert.isNull(await deleteAfterOf(one))
        assert.isNull(await deleteAfterOf(two))
        const after = await snapshot([scene.shopId], w.storage)
        assert.deepEqual(after.store, before.store)
        await nextTurn()
        assert.lengthOf(seen, 2)
      } finally {
        stop()
      }
    })

  test('T-SHOP-021 a start that reuses the chat may send photos alone, and the new message is the newest of the chat', async ({
    assert,
  }) => {
    const scene = await accountScene()
    const [photo] = await senderPhotos(scene, 1)
    const response = await scene.sender.request('POST', START, {
      shop_slug: scene.shopSlug,
      entry_point: 'cart',
      item: null,
      client_message_id: randomUUID(),
      photo_ids: [photo],
    })
    assert.equal(response.status, 200, response.text)
    assert.isNull(response.body.data.message.body)
    assert.equal(response.body.data.message.photo_count, 1)
    const list = await scene.sender.request('GET', scene.sender.conversations)
    const row = list.body.data.find((item: { id: string }) => item.id === scene.conversationId)
    assert.isNull(row.last_message_preview)
    assert.equal(row.last_message_photo_count, 1)
  })

  test(
    'T-SHOP-021 {name}: a start that would create a chat refuses every photo, in request order, and writes nothing: no chat, no message, no browser row, no point of the start limits'
  )
    .with(STARTERS)
    .run(async ({ assert }, { make }) => {
      const starter = await make()
      const stranger = await strangersPhoto(starter.shop.shopId)
      const ids = [stranger, randomUUID(), randomUUID()]
      const before = await written()
      const media = await db.from('media_assets').where('id', stranger)
      const { seen, stop } = listen()
      try {
        const clientMessageId = randomUUID()
        const response = await starter.request(
          startBody(starter.shop, {
            client_message_id: clientMessageId,
            photo_ids: ids,
            ...(starter.guest ? { guest: starter.guest } : {}),
          })
        )
        assert.equal(response.status, 422, response.text)
        assert.equal(response.body.code, 'VALIDATION_FAILED')
        assert.deepEqual(fields(response.body), unavailable(0, 1, 2))
        for (const item of response.body.errors) assert.equal(item.message, UNAVAILABLE_TEXT)
        assert.deepEqual(await written(), before)
        assert.deepEqual(await db.from('media_assets').where('id', stranger), media)
        // No point of `chat_start_guest` or `chat_start_guest_ip`.
        const points = await starter.points()
        if (points !== null) assert.deepEqual(points, [null, null])
        await nextTurn()
        assert.lengthOf(seen, 0)

        // With no photo the same start, with the same key, makes the chat: nothing of the refusal is left.
        const plain = await starter.request(
          startBody(starter.shop, {
            client_message_id: clientMessageId,
            ...(starter.guest ? { guest: starter.guest } : {}),
          })
        )
        assert.equal(plain.status, 201, plain.text)
        assert.equal(plain.body.data.message.photo_count, 0)
        assert.deepEqual(plain.body.data.message.photos, [])
      } finally {
        stop()
      }
    })

  test('T-SHOP-021 a start checks the form, the shop, the item and the guest before the photos, and the photos before the limits', async ({
    assert,
  }) => {
    const known = await knownGuestStarter()
    const six = Array.from({ length: 6 }, () => randomUUID())
    const photoIds = [randomUUID(), randomUUID()]
    const before = await written()
    const withGuest = (overrides: Record<string, unknown>) =>
      startBody(known.shop, { guest: known.guest, ...overrides })

    // The form is the body's check: it comes before the shop is looked up.
    const form = await known.request(
      withGuest({ shop_slug: 'no-such-shop-at-all', photo_ids: six })
    )
    assert.equal(form.status, 422, form.text)
    assert.deepEqual(fields(form.body), [['photo_ids', 'invalid']])

    // Then the shop: unknown, or not `active`, is 404 whatever the photos.
    const unknown = await known.request(
      withGuest({ shop_slug: 'no-such-shop-at-all', photo_ids: photoIds })
    )
    assert.equal(unknown.status, 404, unknown.text)

    // Then the item.
    const unlisted = await known.request(
      withGuest({
        entry_point: 'product',
        item: productItem('ZZZZZZZZ'),
        photo_ids: photoIds,
      })
    )
    assert.equal(unlisted.status, 422, unlisted.text)
    assert.deepEqual(fields(unlisted.body), [['item.product_public_id', 'not_listed']])

    // Then `guest`, which a browser with no chat with the shop must send.
    const noGuest = await known.request(startBody(known.shop, { photo_ids: photoIds }))
    assert.equal(noGuest.status, 422, noGuest.text)
    assert.deepEqual(fields(noGuest.body), [['guest', 'required']])

    // Then the photos, before the limits are taken.
    const refused = await known.request(withGuest({ photo_ids: photoIds }))
    assert.equal(refused.status, 422, refused.text)
    assert.deepEqual(fields(refused.body), unavailable(0, 1))
    assert.deepEqual(await known.points(), [null, null])
    assert.deepEqual(await written(), before)

    // A shop that is not `active` is 404 before any of them.
    await setShopStatus(known.shop.shopId, 'suspended')
    const closed = await known.request(withGuest({ photo_ids: photoIds }))
    assert.equal(closed.status, 404, closed.text)
    assert.deepEqual(await written(), before)
  })

  test('T-SHOP-021 a start that reuses the chat checks the photos as sendMessage does: every failing index, the text, the card and the chat’s times left as they were', async ({
    assert,
  }) => {
    const scene = await accountScene()
    const own = await listed(
      { id: scene.shopId, slug: scene.shopSlug, name: scene.shopName },
      { title: 'Linen shirt' }
    )
    const [good] = await senderPhotos(scene, 1)
    const wrongSide = await chatPhoto(chatOf(scene), 'shop')
    const before = await snapshot([scene.shopId], w.storage)
    const response = await scene.sender.request('POST', START, {
      shop_slug: scene.shopSlug,
      entry_point: 'product',
      item: productItem(own.publicId),
      client_message_id: randomUUID(),
      body: 'About this one',
      photo_ids: [wrongSide, good, randomUUID()],
    })
    assert.equal(response.status, 422, response.text)
    assert.deepEqual(fields(response.body), unavailable(0, 2))
    // No card and no message were written, and the good photo was not kept.
    assert.deepEqual(await snapshot([scene.shopId], w.storage), before)
  })

  test('T-SHOP-021 a guest whose start limit is used up is told photo_unavailable, not 429, by a creating start with photos, and its points stay as they were', async ({
    assert,
  }) => {
    const client = await visitor()
    const network = clientNetwork(client.ip)
    const token = newChatToken()
    const hex = limitKeyOf(token)
    const shops = [await activeShop(), await activeShop(), await activeShop(), await activeShop()]
    for (const shop of shops.slice(0, 3)) {
      const made = await callWith(
        client,
        token,
        'POST',
        START,
        startBody(shop, { guest: contact() })
      )
      assert.equal(made.status, 201, made.text)
    }
    assert.equal(await pointsOf('chat_start_guest', hex), 3)
    assert.equal(await pointsOf('chat_start_guest_ip', network), 3)
    const before = await written()

    // The limit is used up: a fourth new conversation without photos is 429.
    const limited = await callWith(
      client,
      token,
      'POST',
      START,
      startBody(shops[3], { guest: contact() })
    )
    assert.equal(limited.status, 429, limited.text)
    assert.equal(limited.body.code, 'RATE_LIMITED')

    // With photos the photos are checked first: 422 on each index, no 429, and no point moves.
    const refused = await callWith(
      client,
      token,
      'POST',
      START,
      startBody(shops[3], { guest: contact(), photo_ids: [randomUUID(), randomUUID()] })
    )
    assert.equal(refused.status, 422, refused.text)
    assert.equal(refused.body.code, 'VALIDATION_FAILED')
    assert.deepEqual(fields(refused.body), unavailable(0, 1))
    assert.isNull(refused.headers.get('retry-after'))
    assert.deepEqual(await written(), before)
    assert.equal(await pointsOf('chat_start_guest', hex), 3)
    assert.equal(await pointsOf('chat_start_guest_ip', network), 3)
  })

  test('T-SHOP-021 the transaction of a start asks again under its lock: a chat that the plain read saw and the browser no longer reaches is a creation, which refuses every photo and takes no point', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const email = `guest-${randomUUID()}@example.com`
    const starter = await chatVisitor()
    await guestChat(shop.shopId, { started_visitor_id: starter.id, guest_email: email })
    // The command says that this browser has verified the address of that chat, as a command that
    // was built before the proof went; the browser's row, which the transaction reads, has none.
    const browser = await chatVisitor()
    const before = await written()
    const error = await startConversation({
      customer: { kind: 'guest', visitorId: browser.id, verifiedEmail: email, openedIds: [] },
      guest: { name: 'Sita Shrestha', email: 'sita@example.com' },
      guestOrderNumbers: [],
      origin: { tokenHash: browser.hash, network: clientNetwork('198.51.100.7') },
      shopSlug: shop.slug,
      entryPoint: 'cart',
      item: null,
      clientMessageId: randomUUID(),
      body: 'Can you deliver to Pokhara by Friday?',
      photoIds: [randomUUID(), randomUUID()],
    }).then(
      () => null,
      (reason: unknown) => reason
    )
    assert.instanceOf(error, DomainError)
    const refused = error instanceof DomainError ? (error.options.errors ?? []) : []
    assert.deepEqual(
      refused.map((item) => [item.field, item.code]),
      unavailable(0, 1)
    )
    assert.deepEqual(await written(), before)
    assert.isNull(await pointsOf('chat_start_guest', browser.hash.toString('hex')))
  })

  test('T-SHOP-021 a retried start answers 200 with the first message and its photos before any photo is looked at, also once the shop is not active', async ({
    assert,
  }) => {
    const scene = await accountScene()
    const [one, two, three] = await senderPhotos(scene, 3)
    const clientMessageId = randomUUID()
    const body = (photoIds: unknown) => ({
      shop_slug: scene.shopSlug,
      entry_point: 'cart',
      item: null,
      client_message_id: clientMessageId,
      body: 'Two views.',
      photo_ids: photoIds,
    })
    const first = await scene.sender.request('POST', START, body([one, two]))
    assert.equal(first.status, 200, first.text)
    assert.equal(first.body.data.message.photo_count, 2)
    const before = await snapshot([scene.shopId], w.storage)

    // The same start, one that names other photos, bad ones, none: the first message, with its photos.
    for (const photoIds of [[one, two], [three], [randomUUID()], undefined]) {
      const retried = await scene.sender.request('POST', START, body(photoIds))
      assert.equal(retried.status, 200, retried.text)
      assert.deepEqual(retried.body, first.body)
    }
    assert.deepEqual(await snapshot([scene.shopId], w.storage), before)

    // Once the shop is not `active` the retry still answers as the first call did; a new message is 404.
    await setShopStatus(scene.shopId, 'suspended')
    const closed = await scene.sender.request('POST', START, body([one, two]))
    assert.equal(closed.status, 200, closed.text)
    assert.deepEqual(closed.body, first.body)
    const fresh = await scene.sender.request('POST', START, {
      ...body([three]),
      client_message_id: randomUUID(),
    })
    assert.equal(fresh.status, 404, fresh.text)
    assert.deepEqual(await snapshot([scene.shopId], w.storage), before)
  })
})
