import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { keepChatPhotos, releaseChatPhotos } from '#modules/media/actions/private_photos'
import { chatCopyKey } from '#modules/media/domain/media_keys'
import { withTx } from '#modules/platform/tx'
import { purgeOwnerShop, waitForLockWaiter } from '#tests/support/concurrency'
import { chatImageValues } from '#tests/support/schema_rows'
import { createOwnerShop, type OwnerShop } from '#tests/support/shops'

/*
 * T-MED-008, the locks of `keepChatPhotos` and `releaseChatPhotos` (docs/04a
 * §7.13 "Chat photos", §14.10 "Attaching"; chat part C5), with real commits:
 * both lock their photos in the order of the IDs, whatever the order they were
 * given in, so two transactions with the same photos never deadlock; and two
 * sends that take the same photos at once end with one that has them all and
 * one that has none. The shop and its photos are deleted after the test.
 *
 * `id = ANY(array)` ignores the order of the array, so what decides the order
 * of the locks is the plan, and only `ORDER BY id` makes it the IDs'. The first
 * test is built to fail without it, every time: the photos are inserted from
 * the largest ID down, and the locking transaction may only scan the table
 * (`enable_indexscan` and `enable_bitmapscan` off), which then reads and locks
 * the rows in the order they were inserted. Without `ORDER BY id` it locks the
 * largest IDs first and waits for the smallest, which the test holds.
 */

let made: OwnerShop | null = null

// `count` ready photos of a new shop, inserted from the largest ID to the smallest.
async function photos(count: number) {
  const shop = await createOwnerShop()
  made = shop
  // PostgreSQL orders UUIDs by their bytes, which is the order of their lower-case text.
  const ids = Array.from({ length: count }, () => randomUUID()).sort()
  // One statement, so one backend writes them one after the other, in the order of the list.
  await db.table('media_assets').multiInsert(
    [...ids].reverse().map((id) =>
      chatImageValues(shop.shopId, {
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
    )
  )
  return { shopId: shop.shopId, ids }
}

// What a plan has left once no index may be used: a scan of the table, in the order of its rows.
async function scanOnly(trx: TransactionClientContract) {
  await trx.rawQuery('SET LOCAL enable_indexscan = off')
  await trx.rawQuery('SET LOCAL enable_bitmapscan = off')
}

test.group('T-MED-008 the locks of chat photos', (group) => {
  group.each.setup(() => async () => {
    if (made) await purgeOwnerShop(made)
    made = null
  })

  test('T-MED-008 {name} locks the photos in the order of their IDs')
    .with([
      { name: 'keepChatPhotos', lock: keepChatPhotos, kept: true },
      { name: 'releaseChatPhotos', lock: releaseChatPhotos, kept: false },
    ] as {
      name: string
      lock: (trx: TransactionClientContract, shopId: string, ids: string[]) => Promise<unknown>
      kept: boolean
    }[])
    .run(async ({ assert }, { lock, kept }) => {
      const { shopId, ids } = await photos(3)

      // The set-up can fail the test: a statement for these photos that has no `ORDER BY`, in
      // this plan, locks them from the largest ID to the smallest.
      const withoutOrder = await withTx(async (trx) => {
        await scanOnly(trx)
        const result = await trx.rawQuery(
          `SELECT id FROM media_assets WHERE shop_id = ? AND id = ANY(?::uuid[]) FOR UPDATE`,
          [shopId, ids]
        )
        return (result.rows as { id: string }[]).map((row) => row.id)
      })
      assert.deepEqual(withoutOrder, [...ids].reverse(), 'the rows come in the order they went in')

      const holder = await db.transaction()
      let pending: Promise<unknown> | null = null
      try {
        await holder.from('media_assets').where('id', ids[0]).forUpdate().select('id')
        pending = withTx(async (trx) => {
          await scanOnly(trx)
          return lock(trx, shopId, [...ids].reverse())
        })
        await waitForLockWaiter('media_assets')
        // It waits for the smallest ID, so it has locked none of the others yet.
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
      assert.lengthOf(changed, ids.length)
      for (const row of changed) {
        if (kept) {
          assert.isNull(row.delete_after, 'kept: no time left')
        } else {
          assert.instanceOf(row.delete_after, Date)
          assert.isBelow(row.delete_after.getTime(), Date.now(), 'released: a time that has passed')
        }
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
