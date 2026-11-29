import logger from '@adonisjs/core/services/logger'
import { InvariantViolation } from '#exceptions/programming_errors'
import { jobTx } from '#modules/platform/tx'

/*
 * `cart.expire_abandoned` (docs/03 §9; docs/04a §10.1 `carts_expiry_idx`;
 * R1-S part 4b), daily at 02:00 Asia/Kathmandu: an `active` cart whose
 * `expires_at` has passed (30 days after a guest's last write, 90 after a
 * user's, which every cart write pushes forward) becomes `abandoned`. The
 * rows are hard-deleted 30 days later by `platform.retention_purge`, and
 * `cart_items` go with them.
 *
 * Batches of `EXPIRE_BATCH` carts, each its own `jobTx`, so a long list holds
 * no long transaction and a failure keeps the batches already committed. The
 * batch takes the carts oldest first, `FOR UPDATE SKIP LOCKED`: a cart that a
 * cart write, the sign-in merge or checkout holds is left for the next run
 * instead of making this one wait, and the outer `status = 'active' AND
 * expires_at < now()` makes the change a compare-and-set on what was read, so a
 * cart that was written after the read is not abandoned (a write pushes
 * `expires_at` forward). Batches repeat until one changes fewer rows than it
 * could. Idempotent: a rerun finds nothing, and a cart a write holds at 02:00
 * is expired by the next night's run, a day late at worst. A failed run is
 * retried three times and then discarded (11 §8); the next night's run does
 * the work.
 *
 * The batch size is a parameter so a test can use a small one; a job
 * always uses the default.
 */
export const EXPIRE_BATCH = 1000

export async function expireAbandoned(
  requestId: string | null,
  batchSize = EXPIRE_BATCH
): Promise<{ abandoned: number; batches: number }> {
  // A batch of none would change none and never end the loop.
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new InvariantViolation('the expiry batch size must be a positive integer')
  }
  let abandoned = 0
  let batches = 0
  for (;;) {
    const changed = await jobTx(async (trx) => {
      // The batch is picked once, in a materialised CTE: as `id IN (SELECT … LIMIT …)` the
      // planner may run the subquery again and change more rows than the batch size.
      const result = await trx.rawQuery(
        `WITH batch AS MATERIALIZED (
           SELECT id FROM carts
            WHERE status = 'active' AND expires_at < now()
            ORDER BY expires_at
            LIMIT ?
              FOR UPDATE SKIP LOCKED
         )
         UPDATE carts c SET status = 'abandoned'
           FROM batch
          WHERE c.id = batch.id AND c.status = 'active' AND c.expires_at < now()
         RETURNING c.id`,
        [batchSize]
      )
      return result.rows.length
    })
    batches += 1
    abandoned += changed
    if (changed < batchSize) break
  }
  logger.info({ abandoned, batches, request_id: requestId }, 'cart.expire_abandoned')
  return { abandoned, batches }
}
