import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { guestTokenHash, newGuestToken } from '#modules/cart/domain/guest_token'
import { expireAbandoned } from '#modules/cart/jobs/expire_abandoned'
import { MIGRATOR_CONNECTION } from '#tests/support/database'

/*
 * T-CART-005 where real commits matter (docs/10 §3.3; docs/03 §9; docs/04a
 * §10.1; R1-S part 4b): a cart that another transaction holds is skipped
 * (`FOR UPDATE SKIP LOCKED`), so the job neither waits for it nor fails, and
 * the carts around it are still abandoned; a cart whose holder pushes
 * `expires_at` forward (a cart write) is not abandoned by the next run
 * either; and a cart whose holder lets go is abandoned by the next run.
 * The other cases of T-CART-005 are in tests/functional/cart/expire_abandoned.spec.ts.
 * The carts are committed, so each test deletes them as the migrator.
 */

const hashes: Buffer[] = []

async function cleanUp() {
  if (hashes.length === 0) return
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    await trx.from('carts').whereIn('guest_token_hash', hashes).delete()
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
  hashes.length = 0
}

// A committed guest cart that expired a day ago.
async function expiredCart() {
  const tokenHash = guestTokenHash(newGuestToken()) as Buffer
  hashes.push(tokenHash)
  const [row] = await db
    .table('carts')
    .insert({ guest_token_hash: tokenHash, expires_at: db.raw(`now() - interval '1 day'`) })
    .returning('id')
  return row.id as string
}

async function statusOf(cartId: string) {
  const row = await db.from('carts').where('id', cartId).select('status').firstOrFail()
  return row.status as string
}

test.group('T-CART-005 cart.expire_abandoned under concurrency', (group) => {
  group.each.teardown(cleanUp)

  test('T-CART-005 a cart another transaction holds is skipped without waiting, the others are abandoned, and a later run takes it once it is let go', async ({
    assert,
  }) => {
    const held = await expiredCart()
    const free = [await expiredCart(), await expiredCart()]
    const holder = await db.transaction()
    try {
      await holder.rawQuery('SELECT id FROM carts WHERE id = ? FOR UPDATE', [held])
      // Not a wait of 10 s (the job's lock timeout): the held row is passed over.
      const started = Date.now()
      const result = await expireAbandoned(null)
      assert.isBelow(Date.now() - started, 5000)
      assert.isAtLeast(result.abandoned, 2)
      assert.equal(await statusOf(held), 'active')
      for (const id of free) assert.equal(await statusOf(id), 'abandoned')
    } finally {
      await holder.rollback()
    }

    const rerun = await expireAbandoned(null)
    assert.isAtLeast(rerun.abandoned, 1)
    assert.equal(await statusOf(held), 'abandoned')
  }).timeout(30_000)

  test('T-CART-005 a cart whose holder pushes expires_at forward is not abandoned by the next run', async ({
    assert,
  }) => {
    const written = await expiredCart()
    const holder = await db.transaction()
    try {
      await holder.rawQuery(
        `UPDATE carts SET expires_at = now() + interval '30 days', version = version + 1 WHERE id = ?`,
        [written]
      )
      await expireAbandoned(null)
      assert.equal(await statusOf(written), 'active', 'skipped while the write is open')
      await holder.commit()
    } catch (error) {
      if (!holder.isCompleted) await holder.rollback()
      throw error
    }
    await expireAbandoned(null)
    assert.equal(await statusOf(written), 'active', 'its expiry is in the future now')
  }).timeout(30_000)
})
