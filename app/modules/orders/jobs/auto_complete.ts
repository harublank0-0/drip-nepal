import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { InvariantViolation } from '#exceptions/programming_errors'
import {
  completableShopOrders,
  completeShopOrder,
} from '#modules/orders/actions/complete_shop_order'

/*
 * `orders.auto_complete` (docs/03 §9, docs/05 §6.1 and §9.4; 01 FR-ORD-006; 02
 * AC-J13-09; R1-S part 6e-i), hourly at :15 Asia/Kathmandu (11 §8.4): every `accepted`
 * shop order that the predicate of `completableShopOrders` finds is completed, each in
 * its own job transaction (`completeShopOrder`), so a shop order is completed within an
 * hour of its return window's end.
 *
 * Candidates come in pages of `batchSize`, by shop order ID after the last one seen, so
 * the run ends even when a candidate is left `accepted`. A shop order that fails is
 * logged by ID and the others go on; when any failed, the run throws the last error at
 * the end, so pg-boss retries it (5 times, with backoff) and dead-letters it after that,
 * which alerts. A retry, a duplicate run or the next hour's run finds the completed ones no
 * longer `accepted`, so the job is idempotent, and its dead letters are discarded (11
 * §8.2): the next scheduled run does the work.
 *
 * The batch size is a parameter so a test can use a small one; a job always uses the
 * default.
 */
export const COMPLETE_BATCH = 500

export async function autoComplete(
  requestId: string | null,
  batchSize = COMPLETE_BATCH
): Promise<{ completed: number; ignored: number; failed: number }> {
  // A page of none would never end the loop.
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new InvariantViolation('the auto-complete batch size must be a positive integer')
  }
  let completed = 0
  let ignored = 0
  let failed = 0
  let lastError: unknown = null
  let after: string | null = null
  for (;;) {
    const page = await completableShopOrders(db, { after, limit: batchSize })
    for (const shopOrder of page) {
      try {
        const outcome = await completeShopOrder(shopOrder, requestId)
        if (outcome === 'completed') completed++
        else ignored++
      } catch (error) {
        failed++
        lastError = error
        // The error's class and codes only: a database error's detail can hold row values.
        // A `DomainError`'s `code` is its problem code; an `InvariantViolation`'s message is
        // a developer message with no personal value (09 §5.1; identifiers only, 09 §7.3),
        // so it is kept to tell two such failures apart.
        const failure = error as { name?: string; code?: string; constraint?: string }
        logger.warn(
          {
            shop_order_id: shopOrder.id,
            error: failure.name,
            code: failure.code,
            constraint: failure.constraint,
            message: error instanceof InvariantViolation ? error.message : undefined,
            request_id: requestId,
          },
          'orders.auto_complete_failed'
        )
      }
    }
    if (page.length < batchSize) break
    after = page.at(-1)!.id
  }
  logger.info({ completed, ignored, failed, request_id: requestId }, 'orders.auto_complete')
  if (lastError) throw lastError
  return { completed, ignored, failed }
}
