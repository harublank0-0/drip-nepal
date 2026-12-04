import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { autoComplete } from '#modules/orders/jobs/auto_complete'
import { deliveredOrder } from '#tests/support/completion'
import { commitWhileWaiting, waitForLockWaiter } from '#tests/support/concurrency'

/*
 * The races of `orders.auto_complete`, committed for real on separate connections
 * (docs/10 §3.3; docs/05 §4.4, §6.1; R1-S part 6e-i). Each round builds its own
 * delivered, collected order (tests/support/completion.ts). The job sweeps every
 * committed shop order, so each test asserts on its own rows only.
 *
 * - T-ORD-006, two runs at once: the shop order is completed once, with one event and
 *   one audit row, and neither run fails.
 * - T-ORD-006, a writer that holds the parent order while it records the cash as not
 *   collected: the run, which listed the shop order before that commit, waits for the
 *   lock, reads the predicate again and leaves the shop order `accepted`. A writer that
 *   changes nothing relevant lets it complete after the commit.
 * - T-ORD-006, a shop order whose lock is held past the job's lock timeout (10 s,
 *   03 §8.2): the others complete, the run throws so pg-boss retries it, and the next
 *   run completes the one that waited.
 */

const ROUNDS = 6

const statusOf = async (id: string) => {
  const row = await db.from('shop_orders').where('id', id).select('status').firstOrFail()
  return row.status as string
}

test.group('T-ORD-006 the auto-complete races', () => {
  test('T-ORD-006 two runs at once complete a shop order once', async ({ assert }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const world = await deliveredOrder()
      const results = await Promise.allSettled([autoComplete(null), autoComplete(null)])
      for (const result of results) {
        assert.equal(
          result.status,
          'fulfilled',
          `round ${round}: ${result.status === 'rejected' ? String(result.reason) : ''}`
        )
      }
      assert.equal(await statusOf(world.shopOrder.id), 'completed', `round ${round}`)
      const events = await db
        .from('order_events')
        .where({ shop_order_id: world.shopOrder.id, type: 'shop_order.completed' })
      assert.lengthOf(events, 1, `round ${round}`)
      const audits = await db
        .from('audit_logs')
        .where({ subject_id: world.shopOrder.id, action: 'shop_order.complete' })
      assert.lengthOf(audits, 1, `round ${round}`)
      const parent = await db
        .from('order_events')
        .where({ order_id: world.orderId, type: 'order.status_changed' })
      assert.lengthOf(parent, 1, `round ${round}`)
    }
  })

  test('T-ORD-006 cash recorded as not collected while the run waits keeps the shop order accepted', async ({
    assert,
  }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const world = await deliveredOrder()
      const writer = await db.transaction()
      await commitWhileWaiting(writer, {
        write: async (trx) => {
          await trx.from('orders').where('id', world.orderId).forUpdate().select('id')
          await trx.from('payments').where('id', world.paymentId).update({
            status: 'not_collected',
            captured_minor: 0,
            captured_at: null,
          })
          await trx
            .from('payment_allocations')
            .where('payment_id', world.paymentId)
            .update({ captured_minor: 0 })
        },
        request: () => autoComplete(null),
        relation: 'orders',
      })
      assert.equal(await statusOf(world.shopOrder.id), 'accepted', `round ${round}`)
      const audits = await db
        .from('audit_logs')
        .where({ subject_id: world.shopOrder.id, action: 'shop_order.complete' })
      assert.lengthOf(audits, 0, `round ${round}`)
    }
  })

  test('T-ORD-006 a writer that holds the order and changes nothing relevant delays the completion only', async ({
    assert,
  }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const world = await deliveredOrder()
      const writer = await db.transaction()
      await commitWhileWaiting(writer, {
        write: (trx) =>
          trx
            .from('orders')
            .where('id', world.orderId)
            .forUpdate()
            .update({ updated_at: trx.raw('now()') }),
        request: () => autoComplete(null),
        relation: 'orders',
      })
      assert.equal(await statusOf(world.shopOrder.id), 'completed', `round ${round}`)
    }
  })

  test('T-ORD-006 a shop order held past the lock timeout fails alone, the run pages past it, and the next run completes it', async ({
    assert,
  }) => {
    // The held one is the first candidate by ID, and the run reads pages of one, so a
    // cursor that did not move past a failed shop order would read it again forever.
    const [held, free] = [await deliveredOrder(), await deliveredOrder()].sort((a, b) =>
      a.shopOrder.id < b.shopOrder.id ? -1 : 1
    )
    const writer = await db.transaction()
    let error: unknown = null
    try {
      await writer.from('orders').where('id', held.orderId).forUpdate().select('id')
      const run = autoComplete(null, 1).then(
        () => null,
        (e) => e
      )
      await waitForLockWaiter('orders')
      error = await run
    } finally {
      await writer.rollback()
    }

    // 55P03 lock_not_available: `SET LOCAL lock_timeout` of the job's transaction.
    assert.equal((error as { code?: string } | null)?.code, '55P03')
    assert.equal(await statusOf(free.shopOrder.id), 'completed')
    assert.equal(await statusOf(held.shopOrder.id), 'accepted')

    await autoComplete(null)
    assert.equal(await statusOf(held.shopOrder.id), 'completed')
  }).timeout(30_000)
})
