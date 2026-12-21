import logger from '@adonisjs/core/services/logger'
import {
  ABANDONED_UPLOADS,
  PHOTOS_PAST_THEIR_TIME,
  cleanUp,
  leftBy,
  newTally,
} from '#modules/media/internal/clean_up'

/*
 * `media.cleanup_abandoned` (docs/03 §9, ADR-0013 decision 6, 04a §7.13;
 * R1-S part 2d-ii), daily at 02:45 Asia/Kathmandu. It runs the two rules of
 * `internal/clean_up.ts`, which says how an asset loses its objects and
 * becomes `deleted`:
 *
 * - chat photos past their `delete_after` (chat part C5). They come first,
 *   because an upload that nobody finished may hold the place it was taken in;
 * - uploads of every other kind never finished, or rejected, created more than
 *   24 hours ago.
 *
 * An asset whose delete fails is skipped and the run goes on with the rest of
 * both rules; the run then fails (3 retries, then
 * `dlq.media.cleanup_abandoned`, whose letters the next run makes redundant)
 * and the next run tries it again. A run deletes at most `CLEANUP_LIMIT`
 * assets, the two rules together, and logs how many it left.
 *
 * Not deleted here: public derivatives an attempt wrote before a rejection
 * (content-addressed by the original's SHA-256, so their keys cannot be
 * guessed, and without metadata), and an object PUT to the upload key of a
 * `ready` asset after the worker deleted it (03 §7.5, 07 TM-15 Residual). For
 * a chat photo a storage rule on `chat-uploads/` takes that one (docs/11 §3.6). The
 * two interleavings of chat photos that leave copies under a `deleted` row are
 * the known residual of 03 §7.5 "Chat photos".
 */
export const CLEANUP_LIMIT = 1000

export async function cleanupAbandoned(requestId: string | null): Promise<{ deleted: number }> {
  const rules = [PHOTOS_PAST_THEIR_TIME, ABANDONED_UPLOADS]
  const tally = newTally()
  let left = 0
  for (const rule of rules) await cleanUp(rule, tally, { limit: CLEANUP_LIMIT, requestId })
  for (const rule of rules) left += await leftBy(rule)
  const { deleted, failed } = tally
  logger.info({ deleted, failed, left }, 'media.cleanup_abandoned')
  if (tally.lastError) throw tally.lastError
  return { deleted }
}
