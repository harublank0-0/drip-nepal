import { randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import transmit from '@adonisjs/transmit/services/main'
import { DomainError } from '#exceptions/domain_error'
import { chatPhotoKeys } from '#modules/media/domain/media_keys'
import { CLEANUP_MARGIN_HOURS } from '#modules/media/domain/media_limits'
import { cleanupAbandoned } from '#modules/media/jobs/cleanup_abandoned'
import { sendMessage } from '#modules/messaging/actions/send_message'
import { sendShopMessage } from '#modules/messaging/actions/send_shop_message'
import { startConversation } from '#modules/messaging/actions/start_conversation'
import { chatPhoto, type Side } from '#tests/support/chat_photo_sends'
import { forgetChecksOfShops } from '#tests/support/chat_emails'
import { purgeOwnerShop, settled, type Outcome } from '#tests/support/concurrency'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import { queued, useJobBoss } from '#tests/support/jobs'
import { fakeObjectStorage } from '#tests/support/object_storage'
import { insertGuestConversation, insertVisitor } from '#tests/support/schema_rows'
import { createOwnerShop, type OwnerShop } from '#tests/support/shops'

/*
 * T-SHOP-021, the races of photos in messages (docs/06 §13.8 "Photos"; 04a §14.4 "Locks", §14.10
 * "Attaching"; chat part C5), with real commits on separate connections. Each round builds its own
 * active shop with guest chats and their photos, calls the actions themselves, so every call is a
 * request of its own, and deletes what it committed (`removeRound`). A deadlock or any other
 * rejection that is not the photo's 422 fails the round.
 *
 * - Two sends of the same photo in one chat, for the customer's side and the shop's: the chat's row
 *   lock puts one after the other, so one message holds the photo (its place 1, the files kept, the
 *   times moved, one signal on each channel and one check of a reply email) and the other is 422
 *   `photo_unavailable` on `photo_ids.0` with its text not written.
 * - Two sends of the same two photos in opposite orders: the same, and the winner's places follow
 *   its own order. No deadlock.
 * - Photos of two chats cannot cross: sends in two chats of one shop that each name the other's
 *   photo are both refused with nothing attached and nothing kept; two that name one chat's photo,
 *   one from each chat, give it to its own chat's message only; sends that name their own photos
 *   all go through at once.
 * - One side cannot send the other's photo, even while the other side sends it; and a start that
 *   reuses the chat races a send for one photo like two sends do.
 * - Sends against the nightly clean-up, for photos whose `delete_after` is near the edge of the
 *   send's rule (`keepChatPhotos`: still in the future) and of the clean-up's (`<=` the margin ago):
 *   a message holds a photo only if its files are all still there, and a photo that no message holds
 *   is refused for its send, whoever of the two came first.
 */

const ROUNDS = 3

type Chat = { id: string; visitorId: string }
type Round = { shop: OwnerShop; chats: Chat[] }

// A new active shop with `count` guest chats of browsers of their own, all committed.
async function newRound(count: number): Promise<Round> {
  const shop = await createOwnerShop()
  const chats: Chat[] = []
  for (let index = 0; index < count; index++) {
    const visitorId = await insertVisitor()
    const chat = await insertGuestConversation(shop.shopId, { started_visitor_id: visitorId })
    chats.push({ id: chat.id, visitorId })
  }
  return { shop, chats }
}

/*
 * Deletes what a round committed, as the migrator: the checks of a reply email that were queued, the
 * shop's conversations (their messages and photo rows go with them, `ON DELETE CASCADE`), the
 * browsers, then the shop with its media (`purgeOwnerShop`).
 */
async function removeRound({ shop, chats }: Round) {
  await forgetChecksOfShops([shop.shopId])
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    await trx.from('conversations').where('shop_id', shop.shopId).delete()
    await trx
      .from('chat_visitors')
      .whereIn(
        'id',
        chats.map((chat) => chat.visitorId)
      )
      .delete()
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
  await purgeOwnerShop(shop)
}

const photoOf = (round: Round, chat: Chat, side: Side = 'customer') =>
  chatPhoto({ id: chat.id, shopId: round.shop.shopId }, side)

// The customer's send in `chat`, as its guest browser; a text, and the photos in this order.
const customerSends = (chat: Chat, photoIds: string[]) =>
  sendMessage({
    customer: { kind: 'guest', visitorId: chat.visitorId, verifiedEmail: null, openedIds: [] },
    conversationId: chat.id,
    clientMessageId: randomUUID(),
    body: 'Here it is.',
    photoIds,
  })

// The shop's send in `chat`, by the shop's owner.
const shopSends = (round: Round, chat: Chat, photoIds: string[]) =>
  sendShopMessage({
    shopId: round.shop.shopId,
    authorUserId: round.shop.ownerId,
    conversationId: chat.id,
    clientMessageId: randomUUID(),
    body: 'Here it is.',
    photoIds,
  })

// A start of the guest browser that reuses its chat with the shop (no `guest`, so no start limit).
const startReuses = (round: Round, chat: Chat, photoIds: string[]) =>
  startConversation({
    customer: { kind: 'guest', visitorId: chat.visitorId, verifiedEmail: null, openedIds: [] },
    guest: null,
    guestOrderNumbers: [],
    origin: null,
    shopSlug: round.shop.slug,
    entryPoint: 'cart',
    item: null,
    clientMessageId: randomUUID(),
    body: 'Here it is.',
    photoIds,
  })

// The [field, code] pairs of a refusal, or null when the outcome is no 422 of this kind.
function refusedAs(outcome: Outcome<unknown>) {
  if (!('error' in outcome)) return null
  const error = outcome.error
  if (!(error instanceof DomainError) || error.problemCode !== 'VALIDATION_FAILED') return null
  return (error.options.errors ?? []).map((item) => [item.field, item.code])
}

const unavailable = (...indexes: number[]) =>
  indexes.map((index) => [`photo_ids.${index}`, 'photo_unavailable'])

// The ID of the message an outcome answered, or null for an outcome that is no answer.
function messageOf(outcome: Outcome<unknown>): string | null {
  if (!('value' in outcome)) return null
  const value = outcome.value as { message?: { id: string }; messageId?: string }
  return value.message?.id ?? value.messageId ?? null
}

// What failed instead of an answer or the photo's 422, for the failure message: its class and SQLSTATE or code.
function describeOutcome(outcome: Outcome<unknown>) {
  if ('value' in outcome) return 'an answer'
  const reason = outcome.error as { constructor?: { name?: string }; code?: unknown } | null
  const name = reason?.constructor?.name ?? typeof reason
  return typeof reason?.code === 'string' ? `${name} ${reason.code}` : name
}

// Exactly one of two calls answered and the other was refused with `expected`; the winner's index.
function oneWon(
  assert: Assert,
  outcomes: Outcome<unknown>[],
  expected: string[][],
  label: string
): number {
  const winners = outcomes.flatMap((outcome, index) => (messageOf(outcome) ? [index] : []))
  assert.lengthOf(
    winners,
    1,
    `${label}: ${outcomes.map((outcome) => describeOutcome(outcome)).join(', ')}`
  )
  const loser = outcomes[1 - winners[0]]
  assert.deepEqual(refusedAs(loser), expected, `${label}: the other is refused for its photos`)
  return winners[0]
}

// The chat's messages, oldest first, and the photo rows of one message in their order.
const messagesOf = (conversationId: string) =>
  db.from('conversation_messages').where('conversation_id', conversationId).orderBy('created_at')
const placesOf = (messageId: string) =>
  db.from('conversation_photos').where('message_id', messageId).orderBy('position')

async function assertKept(assert: Assert, photoId: string, label: string) {
  const asset = await db.from('media_assets').where('id', photoId).firstOrFail()
  assert.isNull(asset.delete_after, `${label}: kept`)
}

async function assertNotKept(assert: Assert, photoId: string, label: string) {
  const asset = await db.from('media_assets').where('id', photoId).firstOrFail()
  assert.isNotNull(asset.delete_after, `${label}: not kept`)
  const row = await db.from('conversation_photos').where('media_asset_id', photoId).firstOrFail()
  assert.isNull(row.message_id, `${label}: in no message`)
}

test.group('T-SHOP-021 the races of photos in messages', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test(
    'T-SHOP-021 two sends of one photo at once by the {side} side give one message that holds it and one photo_unavailable, with the loser’s text not written'
  )
    .with([{ side: 'customer' as const }, { side: 'shop' as const }])
    .run(async ({ assert }, { side }) => {
      for (let round = 1; round <= ROUNDS; round++) {
        const made = await newRound(1)
        const [chat] = made.chats
        const label = `${side} round ${round}`
        try {
          const photoId = await photoOf(made, chat, side)
          const send = (): Promise<unknown> =>
            side === 'customer' ? customerSends(chat, [photoId]) : shopSends(made, chat, [photoId])
          const signals: { channel: string; payload: unknown }[] = []
          const stop = transmit.on('broadcast', (message) => {
            if (message.channel.startsWith('chat/')) signals.push(message)
          })
          const outcomes = await Promise.all([settled(send()), settled(send())])
          await nextTurn()
          stop()
          const winner = oneWon(assert, outcomes, unavailable(0), label)
          const messageId = messageOf(outcomes[winner]) as string

          // One message holds the photo, in its place 1, and it is the only message of the chat.
          const rows = await messagesOf(chat.id)
          assert.deepEqual(
            rows.map((row) => [row.id, row.photo_count, row.author_side, row.body]),
            [[messageId, 1, side, 'Here it is.']],
            `${label}: the loser's text is not written`
          )
          const places = await placesOf(messageId)
          assert.deepEqual(
            places.map((row) => [row.media_asset_id, row.position, row.side]),
            [[photoId, 1, side]],
            label
          )
          await assertKept(assert, photoId, label)

          // The chat's times are the winner's message's own, and its signals went out once.
          const times = await db.rawQuery(
            `SELECT c.last_message_at = m.created_at AS last_message
               FROM conversations c, conversation_messages m WHERE c.id = ? AND m.id = ?`,
            [chat.id, messageId]
          )
          assert.isTrue(times.rows[0].last_message, label)
          const payload = { type: 'message', conversation_id: chat.id, message_id: messageId }
          assert.sameDeepMembers(
            signals,
            [
              { channel: `chat/shops/${made.shop.shopId}`, payload },
              { channel: `chat/conversations/${chat.id}`, payload },
            ],
            `${label}: signals`
          )
          const checks = await queued<{ conversation_id: string }>('messaging.message_waiting')
          assert.lengthOf(
            checks.filter((check) => check.data.conversation_id === chat.id),
            1,
            `${label}: one check of a reply email`
          )
        } finally {
          await removeRound(made)
        }
      }
    })

  test('T-SHOP-021 two sends of the same two photos in opposite orders do not deadlock: one wins, with its own order, and the other is refused for both', async ({
    assert,
  }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const made = await newRound(1)
      const [chat] = made.chats
      const label = `round ${round}`
      try {
        const first = await photoOf(made, chat)
        const second = await photoOf(made, chat)
        const orders = [
          [first, second],
          [second, first],
        ]
        const outcomes = await Promise.all(
          orders.map((order) => settled(customerSends(chat, order)))
        )
        const winner = oneWon(assert, outcomes, unavailable(0, 1), label)
        const messageId = messageOf(outcomes[winner]) as string
        const places = await placesOf(messageId)
        assert.deepEqual(
          places.map((row) => [row.media_asset_id, row.position]),
          orders[winner].map((id, index) => [id, index + 1]),
          `${label}: the places follow the winner's order`
        )
        const answered = outcomes[winner] as { value: { message: { photos: { id: string }[] } } }
        assert.deepEqual(
          answered.value.message.photos.map((photo) => photo.id),
          orders[winner],
          `${label}: and so does its answer`
        )
        assert.lengthOf(await messagesOf(chat.id), 1, `${label}: one message`)
        for (const id of [first, second]) await assertKept(assert, id, label)
      } finally {
        await removeRound(made)
      }
    }
  })

  test('T-SHOP-021 T-SEC-001 photos of two chats of one shop cannot cross, however the sends interleave', async ({
    assert,
  }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const made = await newRound(2)
      const [chatA, chatB] = made.chats
      const label = `round ${round}`
      try {
        // Each names the other's photo behind its own: both are refused, and nothing is attached or kept.
        const photoA = await photoOf(made, chatA)
        const photoB = await photoOf(made, chatB)
        const crossed = await Promise.all([
          settled(customerSends(chatA, [photoA, photoB])),
          settled(customerSends(chatB, [photoB, photoA])),
        ])
        assert.deepEqual(refusedAs(crossed[0]), unavailable(1), `${label}: A is refused for B's`)
        assert.deepEqual(refusedAs(crossed[1]), unavailable(1), `${label}: B is refused for A's`)
        for (const id of [photoA, photoB]) await assertNotKept(assert, id, label)
        assert.lengthOf(await messagesOf(chatA.id), 0, `${label}: A has no message`)
        assert.lengthOf(await messagesOf(chatB.id), 0, `${label}: B has no message`)

        // Both name A's photo, one from each chat: it joins A's message only.
        const contested = await Promise.all([
          settled(customerSends(chatA, [photoA])),
          settled(customerSends(chatB, [photoA])),
        ])
        assert.isNotNull(messageOf(contested[0]), `${label}: A's own send goes through`)
        assert.deepEqual(refusedAs(contested[1]), unavailable(0), `${label}: B's is refused`)
        assert.lengthOf(await messagesOf(chatB.id), 0, `${label}: B's text is not written`)

        // Their own photos, at once from both chats: both go through.
        const photoB2 = await photoOf(made, chatB)
        const own = await Promise.all([
          settled(customerSends(chatA, [await photoOf(made, chatA)])),
          settled(customerSends(chatB, [photoB, photoB2])),
        ])
        assert.isNotNull(messageOf(own[0]), `${label}: A ${describeOutcome(own[0])}`)
        assert.isNotNull(messageOf(own[1]), `${label}: B ${describeOutcome(own[1])}`)

        // Whatever happened, no photo is in a message of another conversation.
        const strays = await db.rawQuery(
          `SELECT count(*)::int AS n
             FROM conversation_photos p JOIN conversation_messages m ON m.id = p.message_id
            WHERE p.shop_id = ? AND m.conversation_id <> p.conversation_id`,
          [made.shop.shopId]
        )
        assert.equal(strays.rows[0].n, 0, `${label}: no photo crossed`)
        const heldByA = await placesOf(messageOf(contested[0]) as string)
        assert.deepEqual(
          heldByA.map((row) => row.media_asset_id),
          [photoA],
          `${label}: A's message holds A's photo only`
        )
      } finally {
        await removeRound(made)
      }
    }
  })

  test('T-SHOP-021 one side cannot send the other’s photo, even while the other side sends it', async ({
    assert,
  }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const made = await newRound(1)
      const [chat] = made.chats
      const label = `round ${round}`
      try {
        const photoId = await photoOf(made, chat, 'customer')
        const outcomes = await Promise.all([
          settled(customerSends(chat, [photoId])),
          settled(shopSends(made, chat, [photoId])),
        ])
        assert.isNotNull(
          messageOf(outcomes[0]),
          `${label}: the customer's send ${describeOutcome(outcomes[0])}`
        )
        assert.deepEqual(refusedAs(outcomes[1]), unavailable(0), `${label}: the shop's is refused`)
        const rows = await messagesOf(chat.id)
        assert.deepEqual(
          rows.map((row) => row.author_side),
          ['customer'],
          `${label}: the shop's text is not written`
        )
        const places = await placesOf(rows[0].id as string)
        assert.deepEqual(
          places.map((row) => [row.media_asset_id, row.side]),
          [[photoId, 'customer']],
          label
        )
      } finally {
        await removeRound(made)
      }
    }
  })

  test('T-SHOP-021 a start that reuses the chat and a send race for one photo like two sends: one holds it, the other is photo_unavailable', async ({
    assert,
  }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const made = await newRound(1)
      const [chat] = made.chats
      const label = `round ${round}`
      try {
        const photoId = await photoOf(made, chat)
        const outcomes = await Promise.all([
          settled(customerSends(chat, [photoId])),
          settled(startReuses(made, chat, [photoId])),
        ])
        const winner = oneWon(assert, outcomes, unavailable(0), label)
        const messageId = messageOf(outcomes[winner]) as string
        const rows = await messagesOf(chat.id)
        assert.deepEqual(
          rows.map((row) => [row.id, row.kind, row.photo_count]),
          [[messageId, 'message', 1]],
          `${label}: one message, with no card of the loser`
        )
        const places = await placesOf(messageId)
        assert.deepEqual(
          places.map((row) => [row.media_asset_id, row.position]),
          [[photoId, 1]],
          label
        )
        await assertKept(assert, photoId, label)
      } finally {
        await removeRound(made)
      }
    }
  })
})

test.group(
  'T-SHOP-021 T-MED-008 sends against the clean-up at the edge of delete_after',
  (group) => {
    let storage: ReturnType<typeof fakeObjectStorage>
    group.setup(async () => {
      await useJobBoss()
    })
    group.each.setup(() => {
      storage = fakeObjectStorage()
      return () => storage.restore()
    })

    /*
     * One send for each photo of a chat, all at once with one run of the nightly clean-up. A send takes
     * a photo only while its `delete_after` is in the future, and the clean-up takes it only once that
     * time is `CLEANUP_MARGIN_HOURS` behind, so the two never want the same photo: a photo whose time
     * has not passed can be sent and cannot be taken, one whose time has passed cannot be sent and may
     * be taken. What this test holds is the result, whatever the order the two came in: a message holds
     * a photo only with its asset `ready` and kept, and the uploaded file and both copies still in the
     * store, and every other photo is refused for its send and in no message.
     */
    test('T-SHOP-021 T-MED-008 a message never holds a photo whose files the clean-up has deleted, and a late photo is photo_unavailable, whichever came first', async ({
      assert,
    }) => {
      const margin = CLEANUP_MARGIN_HOURS * 3600
      // [what it is, seconds from now to its `delete_after`, whether the clean-up is sure to take it]
      const edges: [string, number, boolean][] = [
        ['a second before its time', 2, false],
        ['a second after its time', -1, false],
        ['a second before the margin ends', -margin + 2, false],
        ['a second after the margin ended', -margin - 1, true],
      ]
      for (let round = 1; round <= ROUNDS; round++) {
        const made = await newRound(1)
        const [chat] = made.chats
        try {
          const photos: string[] = []
          for (const [, seconds] of edges) {
            const id = await chatPhoto({ id: chat.id, shopId: made.shop.shopId }, 'customer', {
              deleteAfterIn: seconds,
            })
            // The uploaded file and the two copies, as the worker leaves them.
            for (const key of chatPhotoKeys(made.shop.shopId, id)) {
              storage.fake.upload('private', key, 2048, 'image/webp')
            }
            photos.push(id)
          }

          const cleaning = settled(cleanupAbandoned(null))
          const sending = Promise.all(photos.map((id) => settled(customerSends(chat, [id]))))
          const [cleanup, sends] = await Promise.all([cleaning, sending])
          assert.isTrue(
            'value' in cleanup,
            `round ${round}: the clean-up ${describeOutcome(cleanup)}`
          )

          let held = 0
          for (const [index, [label, , taken]] of edges.entries()) {
            const id = photos[index]
            const where = `round ${round}, ${label}`
            const asset = await db.from('media_assets').where('id', id).firstOrFail()
            const row = await db
              .from('conversation_photos')
              .where('media_asset_id', id)
              .firstOrFail()
            const keys = chatPhotoKeys(made.shop.shopId, id)
            const present = keys.map((key) => storage.fake.has('private', key))
            if (row.message_id !== null) {
              // The send won: the message is the one that was answered, and nothing of the photo is gone.
              held += 1
              assert.equal(row.message_id, messageOf(sends[index]), `${where}: its message`)
              assert.equal(asset.status, 'ready', where)
              assert.isNull(asset.delete_after, `${where}: kept`)
              assert.deepEqual(present, [true, true, true], `${where}: its files are there`)
            } else {
              // The send was refused for its photo, which is in no message, and the text is not written.
              assert.deepEqual(refusedAs(sends[index]), unavailable(0), `${where}: refused`)
              assert.isNull(row.message_id, where)
              // Whether the clean-up took it, its files are gone with its status and not otherwise.
              const gone = asset.status === 'deleted'
              assert.deepEqual(
                present,
                keys.map(() => !gone),
                `${where}: files and status agree`
              )
              if (taken) assert.isTrue(gone, `${where}: taken by the clean-up`)
              if (!taken && index !== 2) assert.isFalse(gone, `${where}: not due yet`)
            }
          }
          // The photo that is long past its time can never be sent, and the one still ahead of it may be.
          assert.isAtMost(held, 1, `round ${round}: only the photo ahead of its time can be held`)
          const rows = await messagesOf(chat.id)
          assert.lengthOf(rows, held, `round ${round}: a message for each photo that was held`)
          for (const row of rows) assert.equal(row.photo_count, 1, `round ${round}: photo_count`)
          // No store call deleted the files of a photo that a message holds.
          const deletedKeys = new Set(storage.fake.deleted)
          for (const [index, id] of photos.entries()) {
            const heldOne = await db
              .from('conversation_photos')
              .where('media_asset_id', id)
              .firstOrFail()
            if (heldOne.message_id === null) continue
            for (const key of chatPhotoKeys(made.shop.shopId, id)) {
              assert.isFalse(deletedKeys.has(`private/${key}`), `round ${round}: photo ${index}`)
            }
          }
        } finally {
          await removeRound(made)
        }
      }
    })
  }
)
