import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { keepChatPhotos, releaseChatPhotos } from '#modules/media/actions/private_photos'
import { chatCopyKey } from '#modules/media/domain/media_keys'
import { withTx } from '#modules/platform/tx'
import { purgeOwnerShop, waitForLockWaiter } from '#tests/support/concurrency'
import { insertChatImage } from '#tests/support/schema_rows'
import { createOwnerShop, type OwnerShop } from '#tests/support/shops'

/*
 * T-MED-008, the locks of `keepChatPhotos` and `releaseChatPhotos` (docs/04a
 * §7.13 "Chat photos", §14.10 "Attaching"; chat part C5), with real commits:
 * both lock their photos in the order of the IDs, whatever the order they were
 * given in, so two transactions with the same photos never deadlock; and two
 * sends that take the same photos at once end with one that has them all and
 * one that has none. The shop and its photos are deleted after the test.
 */

let made: OwnerShop | null = null

async function photos(count: number) {
  const shop = await createOwnerShop()
  made = shop
  const ids: string[] = []
  for (let n = 0; n < count; n++) {
    const id = randomUUID()
    await insertChatImage(shop.shopId, {
      id,
      status: 'ready',
      original_key: chatCopyKey(shop.shopId, id, 'full'),
      upload_etag: '"e"',
      upload_bytes: 2048,
      sha256: Buffer.alloc(32),
      processed_at: db.raw('now()'),
      width: 1200,
      height: 900,
    })
    ids.push(id)
  }
  // PostgreSQL orders UUIDs by their bytes, which is the order of their lower-case text.
  return { shopId: shop.shopId, ids: ids.sort() }
}

test.group('T-MED-008 the locks of chat photos', (group) => {
  group.each.setup(() => async () => {
    if (made) await purgeOwnerShop(made)
    made = null
  })

  test('T-MED-008 {name} locks the photos in the order of their IDs')
    .with([
      { name: 'keepChatPhotos', lock: keepChatPhotos },
      { name: 'releaseChatPhotos', lock: releaseChatPhotos },
    ] as {
      name: string
      lock: (trx: TransactionClientContract, shopId: string, ids: string[]) => Promise<unknown>
    }[])
    .run(async ({ assert }, { lock }) => {
      const { shopId, ids } = await photos(3)
      const holder = await db.transaction()
      let pending: Promise<unknown> | null = null
      try {
        await holder.from('media_assets').where('id', ids[0]).forUpdate().select('id')
        pending = withTx((trx) => lock(trx, shopId, [...ids].reverse()))
        await waitForLockWaiter('media_assets')
        // It waits for the first, so it has locked none of the others yet.
        const free = await db.rawQuery(
          `SELECT id FROM media_assets WHERE id = ANY(?::uuid[]) ORDER BY id FOR UPDATE SKIP LOCKED`,
          [ids]
        )
        assert.deepEqual(
          (free.rows as { id: string }[]).map((row) => row.id),
          ids.slice(1)
        )
      } finally {
        await holder.rollback()
        await pending?.catch(() => undefined)
      }
      await pending
      const changed = await db.from('media_assets').whereIn('id', ids).select('delete_after')
      for (const row of changed) {
        assert.isTrue(row.delete_after === null || row.delete_after.getTime() < Date.now())
      }
    })

  test('T-MED-008 two sends of the same photos at once: one keeps them all, the other none', async ({
    assert,
  }) => {
    const { shopId, ids } = await photos(3)
    const kept = await Promise.all([
      withTx((trx) => keepChatPhotos(trx, shopId, ids)),
      withTx((trx) => keepChatPhotos(trx, shopId, [...ids].reverse())),
    ])
    assert.deepEqual(kept.map((photosKept) => photosKept.size).sort(), [0, 3])
  })
})
