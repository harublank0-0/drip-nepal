import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { chatUploadKey } from '#modules/media/domain/media_keys'
import { completeChatPhoto } from '#modules/messaging/actions/complete_chat_photo'
import type { ConversationScope } from '#modules/messaging/queries'
import { problemOf, purgeOwnerShop, settled } from '#tests/support/concurrency'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import { queued, useJobBoss } from '#tests/support/jobs'
import { fakeObjectStorage } from '#tests/support/object_storage'
import {
  conversationPhotoValues,
  insertChatImage,
  insertGuestConversation,
  insertVisitor,
} from '#tests/support/schema_rows'
import { createOwnerShop, type OwnerShop } from '#tests/support/shops'

/*
 * T-SHOP-021, the race of two finishes of one chat photo (docs/06 §13.8 "Photos", 03 §7.5; chat
 * part C5), with real commits, for the customer's side (a guest browser) and the shop's. Both
 * calls find the photo in the caller's scope and reach the `HEAD` before either writes (the fake
 * store holds each `HEAD` until both wait), so only the compare-and-set from `pending_upload` of
 * `completeMediaUpload` decides: one moves the photo to `processing`, the other is
 * `INVALID_STATE_TRANSITION`, and one `media.process_upload` job is queued, never two. The calls
 * are the action itself, each on a connection of its own. The shop and what it wrote are deleted
 * after the test.
 */

type Round = { shop: OwnerShop; visitorId: string; conversationId: string; photoId: string }

// A new active shop, a guest browser's conversation with it, and a photo of `side` that waits for its file; all committed.
async function newRound(side: 'customer' | 'shop'): Promise<Round> {
  const shop = await createOwnerShop()
  const visitorId = await insertVisitor()
  const chat = await insertGuestConversation(shop.shopId, { started_visitor_id: visitorId })
  const photoId = randomUUID()
  await insertChatImage(shop.shopId, {
    id: photoId,
    original_key: chatUploadKey(shop.shopId, photoId),
  })
  await db
    .table('conversation_photos')
    .insert(conversationPhotoValues({ id: chat.id, shopId: shop.shopId }, photoId, { side }))
  return { shop, visitorId, conversationId: chat.id, photoId }
}

// Deletes what a round committed, as the migrator, then the shop (`purgeOwnerShop`).
async function removeRound(round: Round) {
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    await trx.from('conversation_photos').where('shop_id', round.shop.shopId).delete()
    await trx.from('conversations').where('shop_id', round.shop.shopId).delete()
    await trx.from('chat_visitors').where('id', round.visitorId).delete()
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
  await purgeOwnerShop(round.shop)
}

test.group('T-SHOP-021 two finishes of one chat photo', (group) => {
  let storage: ReturnType<typeof fakeObjectStorage>
  let round: Round | null = null
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    storage = fakeObjectStorage()
    return async () => {
      storage.restore()
      if (round) await removeRound(round)
      round = null
    }
  })

  test(
    'T-SHOP-021 two simultaneous finishes by the {side} side: one moves the photo, the other is INVALID_STATE_TRANSITION, one job'
  )
    .with([{ side: 'customer' as const }, { side: 'shop' as const }])
    .run(async ({ assert }, { side }) => {
      round = await newRound(side)
      const { shop, visitorId, conversationId, photoId } = round
      const scope: ConversationScope =
        side === 'customer'
          ? { customer: { kind: 'guest', visitorId, verifiedEmail: null, openedIds: [] } }
          : { shopId: shop.shopId }
      const command = { scope, conversationId, photoId, requestId: null }
      storage.fake.upload('private', chatUploadKey(shop.shopId, photoId), 2048, 'image/jpeg')
      storage.fake.gateHeads(2)

      const outcomes = await Promise.all([
        settled(completeChatPhoto(command)),
        settled(completeChatPhoto(command)),
      ])
      assert.deepEqual(
        outcomes.map((outcome) => ('value' in outcome ? 'finished' : problemOf(outcome))).sort(),
        ['INVALID_STATE_TRANSITION', 'finished']
      )
      const finished = outcomes.find((outcome) => 'value' in outcome)
      assert.deepEqual(finished && 'value' in finished ? finished.value : null, {
        id: photoId,
        status: 'processing',
        rejectionReason: null,
      })
      const row = await db.from('media_assets').where('id', photoId).firstOrFail()
      assert.equal(row.status, 'processing')
      const jobs = await queued<{ media_asset_id: string }>('media.process_upload')
      assert.lengthOf(
        jobs.filter((job) => job.data.media_asset_id === photoId),
        1
      )
    })
})
