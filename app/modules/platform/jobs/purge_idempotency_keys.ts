import logger from '@adonisjs/core/services/logger'
import { InvariantViolation } from '#exceptions/programming_errors'
import { jobTx } from '#modules/platform/tx'

/*
 * `platform.purge_idempotency_keys` (docs/06 §7.6; docs/04a §15.2; docs/04 §19.3; 03 §9), hourly at
 * :05: deletes the idempotency keys whose `expires_at` has passed (24 hours after the write, 72
 * after `placeOrder`). Each holds the answer it would replay, so order data under a user's ID;
 * `claimKey` deletes an expired row only when the same key is sent again, which a client does not
 * do. An order placed with a purged key keeps its row, with `idempotency_key_id` null (`ON DELETE
 * SET NULL`).
 *
 * Batches of `PURGE_BATCH`, each its own `jobTx`, oldest first and `FOR UPDATE SKIP LOCKED`, as
 * `cart.expire_abandoned`: no long transaction, a failure keeps the batches already committed, and
 * a key that a request is replacing is left to it. Batches repeat until one is short. Idempotent;
 * a failed run is retried three times and then discarded (11 §8), and the next hour's does the
 * work.
 *
 * The batch size is a parameter so a test can use a small one; a job always uses the default.
 */
export const PURGE_BATCH = 1000

export async function purgeIdempotencyKeys(
  requestId: string | null,
  batchSize = PURGE_BATCH
): Promise<{ deleted: number; batches: number }> {
  // A batch of none would delete none and never end the loop.
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new InvariantViolation('the purge batch size must be a positive integer')
  }
  let deleted = 0
  let batches = 0
  for (;;) {
    const gone = await jobTx(async (trx) => {
      // Picked once, in a materialised CTE, as `cart.expire_abandoned` explains.
      const result = await trx.rawQuery(
        `WITH batch AS MATERIALIZED (
           SELECT id FROM idempotency_keys
            WHERE expires_at < now()
            ORDER BY expires_at
            LIMIT ?
              FOR UPDATE SKIP LOCKED
         )
         DELETE FROM idempotency_keys k USING batch WHERE k.id = batch.id
         RETURNING k.id`,
        [batchSize]
      )
      return result.rows.length
    })
    batches += 1
    deleted += gone
    if (gone < batchSize) break
  }
  logger.info({ deleted, batches, request_id: requestId }, 'platform.purge_idempotency_keys')
  return { deleted, batches }
}
