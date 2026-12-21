import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import { chatPhotoKeys } from '#modules/media/domain/media_keys'
import { findSentChatPhoto, removeChatPhoto } from '#modules/messaging/actions/delete_chat_photo'
import { sendMessage } from '#modules/messaging/actions/send_message'
import { forgetChecksOfShops } from '#tests/support/chat_emails'
import { sentPhoto, unsentPhoto, type SentPhoto } from '#tests/support/chat_photo_views'
import {
  deadlocks,
  describe,
  purgeOwnerShop,
  settled,
  waitForLockWaiter,
  type Outcome,
} from '#tests/support/concurrency'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import { useJobBoss } from '#tests/support/jobs'
import { captureLogs } from '#tests/support/logs'
import { fakeObjectStorage, type MemoryObjectStorage } from '#tests/support/object_storage'
import { insertGuestConversation, insertVisitor } from '#tests/support/schema_rows'
import { createOwnerShop, type OwnerShop } from '#tests/support/shops'

/*
 * T-OPS-029 and T-SHOP-021, the removal of a sent photo by hand against a send in the same chat
 * (docs/11 §10.18; 04a §14.4 "Locks", §14.10; chat part C5), with real commits on separate
 * connections. `chat:delete-photo` calls `findSentChatPhoto` and `removeChatPhoto`; a send is the
 * action itself, so each call is a request of its own. Both lock the conversation's row first, then
 * their photos, in the order a send takes them, so they wait for each other and never deadlock.
 *
 * Each round builds a new active shop and a guest chat with a sent photo A (held by a message of its
 * own, with both copies in the store) and an uploaded photo B that no message holds yet. A third
 * transaction holds the conversation's row, the removal of A and the send of B are started behind it
 * one after the other, and the row is released only when both wait for it, so the two really meet,
 * and they are served in the order they were started: the removal first in some rounds, the send
 * first in the others. Afterwards:
 *
 * - neither call failed, no deadlock was retried (`withTx` logs one), and the send was no refusal;
 * - A has lost its `conversation_photos` row, its message stays with its `photo_count`, its media row
 *   is `deleted` and its objects are gone from the store;
 * - B is held by the message of the send, in its place 1, with no time left and its copies in the
 *   store;
 * - the audit row `chat.photo_delete` of A exists once, with the IDs of A and of its message only.
 *
 * What a round committed is deleted after it, as the migrator.
 */

// The two orders the removal and the send are served in, each in its own test, with new data every round.
const ORDERS: ('removal' | 'send')[][] = [
  ['removal', 'send'],
  ['send', 'removal'],
]
const ROUNDS = 3

type Round = {
  shop: OwnerShop
  visitorId: string
  chat: { id: string; shopId: string }
  removed: SentPhoto
  uploaded: SentPhoto
}

// A new active shop with a guest's chat, a sent photo A and an uploaded photo B, all committed.
async function newRound(storage: MemoryObjectStorage): Promise<Round> {
  const shop = await createOwnerShop()
  const visitorId = await insertVisitor()
  const conversation = await insertGuestConversation(shop.shopId, { started_visitor_id: visitorId })
  const chat = { id: conversation.id, shopId: shop.shopId }
  const removed = await sentPhoto(storage, chat, 'customer')
  const uploaded = await unsentPhoto(storage, chat, 'customer')
  return { shop, visitorId, chat, removed, uploaded }
}

/*
 * Deletes what a round committed, as the migrator: the checks of a reply email that the send
 * queued, the shop's conversations (their messages and photo rows go with them, `ON DELETE
 * CASCADE`), the browser, then the shop with its media and its audit rows (`purgeOwnerShop`).
 */
async function removeRound({ shop, visitorId }: Round) {
  await forgetChecksOfShops([shop.shopId])
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    await trx.from('conversations').where('shop_id', shop.shopId).delete()
    await trx.from('chat_visitors').where('id', visitorId).delete()
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
  await purgeOwnerShop(shop)
}

// What a call answered, or the failure of the round with the class and code of what it threw.
function answered<T>(assert: Assert, outcome: Outcome<T>, label: string): T {
  if ('value' in outcome) return outcome.value
  return assert.fail(`${label} failed: ${describe(outcome.error)}`)
}

/*
 * The removal of A and the send of B at once, served in `order`: a transaction holds the
 * conversation's row, each call is started behind it once the one before waits, and the row is
 * released when both wait. The calls' outcomes, and every log line of the race.
 */
async function race(round: Round, order: ('removal' | 'send')[]) {
  const found = await findSentChatPhoto(round.removed.id)
  if (!found) throw new Error('the sent photo of the round is not found')
  const removal = () => settled(removeChatPhoto(found, randomUUID()))
  const send = () =>
    settled(
      sendMessage({
        customer: {
          kind: 'guest',
          visitorId: round.visitorId,
          verifiedEmail: null,
          openedIds: [],
        },
        conversationId: round.chat.id,
        clientMessageId: randomUUID(),
        body: 'Here is another one.',
        photoIds: [round.uploaded.id],
      })
    )
  const results: {
    removal?: ReturnType<typeof removal>
    send?: ReturnType<typeof send>
  } = {}
  let started = 0
  const lines = await captureLogs(async () => {
    const holder = await db.transaction()
    try {
      await holder.from('conversations').where('id', round.chat.id).forUpdate().first()
      for (const kind of order) {
        if (kind === 'removal') results.removal = removal()
        else results.send = send()
        started += 1
        await waitForLockWaiter('conversations', started)
      }
      await holder.commit()
    } catch (error) {
      if (!holder.isCompleted) await holder.rollback()
      await Promise.all([results.removal, results.send])
      throw error
    }
    await Promise.all([results.removal, results.send])
  })
  if (!results.removal || !results.send) throw new Error('both calls were started')
  return { removal: await results.removal, send: await results.send, lines }
}

test.group(
  'T-OPS-029 T-SHOP-021 the removal of a photo against a send in the same chat',
  (group) => {
    let storage: MemoryObjectStorage

    group.setup(async () => {
      await useJobBoss()
    })
    group.each.setup(() => {
      const made = fakeObjectStorage()
      storage = made.fake
      return () => made.restore()
    })

    for (const order of ORDERS) {
      test(`T-OPS-029 T-SHOP-021 the removal of a sent photo and a send that carries another photo, the ${order[0]} served first, end with the first photo gone, the second in the new message, one audit row, and no deadlock`, async ({
        assert,
      }) => {
        for (let round = 1; round <= ROUNDS; round++) {
          const label = `round ${round} (${order.join(' then ')})`
          const made = await newRound(storage)
          try {
            const outcomes = await race(made, order)
            assert.lengthOf(deadlocks(outcomes.lines), 0, `${label}: no deadlock was retried`)
            const removal = answered(assert, outcomes.removal, `${label}: the removal`)
            const sent = answered(assert, outcomes.send, `${label}: the send`)
            assert.deepEqual(
              removal,
              { id: made.removed.id, messageId: made.removed.messageId, objectsDeleted: true },
              `${label}: the removal`
            )
            assert.isTrue(sent.created, `${label}: the send wrote its message`)
            const messageId = sent.message.id

            // A: its row and its objects are gone, and its message stays with its count.
            assert.isNull(
              await db.from('conversation_photos').where('media_asset_id', made.removed.id).first(),
              `${label}: A has no row`
            )
            const asset = await db.from('media_assets').where('id', made.removed.id).firstOrFail()
            assert.equal(asset.status, 'deleted', `${label}: A is deleted`)
            for (const key of chatPhotoKeys(made.removed.shopId, made.removed.id)) {
              assert.isFalse(storage.has('private', key), `${label}: ${key} is gone`)
            }
            const firstMessage = await db
              .from('conversation_messages')
              .where('id', made.removed.messageId)
              .firstOrFail()
            assert.equal(firstMessage.photo_count, 1, `${label}: its message keeps its count`)
            assert.lengthOf(
              await db.from('conversation_photos').where('message_id', made.removed.messageId),
              0,
              `${label}: and holds no photo`
            )

            // B: held by the message of the send, in its place 1, kept, with its copies in the store.
            const held = await db
              .from('conversation_photos')
              .where('media_asset_id', made.uploaded.id)
              .firstOrFail()
            assert.deepEqual(
              [held.message_id, held.position, held.conversation_id],
              [messageId, 1, made.chat.id],
              `${label}: B is in the send's message`
            )
            const kept = await db.from('media_assets').where('id', made.uploaded.id).firstOrFail()
            assert.isNull(kept.delete_after, `${label}: B is kept`)
            assert.equal(kept.status, 'ready')
            for (const key of chatPhotoKeys(made.uploaded.shopId, made.uploaded.id).slice(1)) {
              assert.isTrue(storage.has('private', key), `${label}: B's ${key} is still there`)
            }
            const messages = await db
              .from('conversation_messages')
              .where('conversation_id', made.chat.id)
              .orderBy('created_at')
            assert.deepEqual(
              messages.map((row) => [row.id, row.photo_count]),
              [
                [made.removed.messageId, 1],
                [messageId, 1],
              ],
              `${label}: the chat holds the two messages`
            )

            // One audit row, with the IDs of the photo and of its message and nothing else.
            const audits = await db
              .from('audit_logs')
              .where({ action: 'chat.photo_delete', subject_id: made.removed.id })
            assert.lengthOf(audits, 1, `${label}: one audit row`)
            assert.equal(audits[0].shop_id, made.shop.shopId)
            assert.deepEqual(audits[0].changes, {
              source: 'host_command',
              message_id: made.removed.messageId,
            })
          } finally {
            await removeRound(made)
          }
        }
      })
    }
  }
)
