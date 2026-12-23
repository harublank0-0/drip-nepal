import { randomBytes } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { DEAD_LETTER_RULES, JOB_QUEUES } from '#modules/platform/jobs'
import { purgeIdempotencyKeys } from '#modules/platform/jobs/purge_idempotency_keys'
import { JOB_HANDLERS, JOB_SCHEDULES } from '#start/jobs'
import { deliveredOrder } from '#tests/support/completion'

/*
 * T-API-015: `platform.purge_idempotency_keys` (docs/06 §7.6; docs/04a §15.2; docs/04 §19.3; 03
 * §9), run by calling the handler's function. An answer holds order data, so its row goes once
 * `expires_at` has passed; one that can still be replayed stays; an order whose key goes keeps its
 * row, with `idempotency_key_id` null; batches repeat until one is short; the queue is registered
 * hourly at :05. The job sweeps every expired key the test can see, so the tests assert on their
 * own rows.
 */

const insertKey = async (expiresIn: string) => {
  const inserted = await db.rawQuery(
    `INSERT INTO idempotency_keys (actor_scope, operation, key, fingerprint, status,
       response_status, response_body, created_at, expires_at)
     VALUES ('system', 'placeOrder', ?, ?, 'completed', 201, '{}'::jsonb,
       now() + ?::interval - interval '24 hours', now() + ?::interval) RETURNING id`,
    [randomBytes(12).toString('hex'), randomBytes(32), expiresIn, expiresIn]
  )
  return inserted.rows[0].id as string
}

const exists = async (id: string) =>
  (await db.from('idempotency_keys').where('id', id).first()) !== null

test.group('T-API-015 platform.purge_idempotency_keys', () => {
  test('T-API-015 an expired key goes, one that can still be replayed stays', async ({
    assert,
  }) => {
    const expired = await insertKey('-1 second')
    const live = await insertKey('1 minute')

    const result = await purgeIdempotencyKeys(null)

    assert.isAtLeast(result.deleted, 1)
    assert.isFalse(await exists(expired))
    assert.isTrue(await exists(live))
    // A second run finds nothing.
    assert.deepEqual(await purgeIdempotencyKeys(null), { deleted: 0, batches: 1 })
  })

  test('T-API-015 an order keeps its row when the key it was placed with goes', async ({
    assert,
  }) => {
    const world = await deliveredOrder()
    const key = await insertKey('-1 hour')
    await db.from('orders').where('id', world.orderId).update({ idempotency_key_id: key })

    await purgeIdempotencyKeys(null)

    assert.isFalse(await exists(key))
    const order = await db.from('orders').where('id', world.orderId).first()
    assert.isNull(order.idempotency_key_id)
  })

  test('T-API-015 batches repeat until one is short, and a batch of none is refused', async ({
    assert,
  }) => {
    const keys = [await insertKey('-3 hours'), await insertKey('-2 hours')]

    const result = await purgeIdempotencyKeys(null, 1)

    assert.isAtLeast(result.batches, 3)
    for (const key of keys) assert.isFalse(await exists(key))
    await assert.rejects(() => purgeIdempotencyKeys(null, 0))
  })

  test('T-API-015 the job is registered hourly at :05, retried 3 times, its dead letters discarded', ({
    assert,
  }) => {
    assert.deepInclude(JOB_SCHEDULES, {
      queue: 'platform.purge_idempotency_keys',
      cron: '5 * * * *',
      data: {},
    })
    assert.isFunction(JOB_HANDLERS['platform.purge_idempotency_keys'])
    assert.equal(JOB_QUEUES['platform.purge_idempotency_keys'].retryLimit, 3)
    assert.equal(DEAD_LETTER_RULES['platform.purge_idempotency_keys'], 'discard')
  })
})
