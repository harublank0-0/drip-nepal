import logger from '@adonisjs/core/services/logger'
import { InvariantViolation } from '#exceptions/programming_errors'
import { deleteReleasedPhotos } from '#modules/media/actions/private_photos'
import { deleteLockedConversations } from '#modules/messaging/internal/delete_conversations'
import { deleteIdleVisitors, lockIdleVisitors } from '#modules/messaging/internal/idle_visitors'
import { errorLogFields } from '#modules/platform/log_fields'
import { chatRetentionMonths } from '#modules/platform/settings'
import { jobTx } from '#modules/platform/tx'

/*
 * `messaging.purge_expired` (docs/04a §14.4 "The deletion of old chats", §14.6 to §14.8; 03 §9; 11
 * §10.19; 04 §19.3; 00 A-71, A-78; chat part C6), daily at 02:15 Asia/Kathmandu. It deletes for
 * good, and nothing but a backup brings a row back:
 *
 * 1. The conversations whose last message is older than `chat_retention_months` and that nobody
 *    holds (`held_at`), with their messages, photos and openings. Only a message counts: a read
 *    mark, a mark as unread, a block and a photo that was not sent keep none. The setting is read
 *    once, before anything is deleted, so one run uses one age, and a read that fails ends the run.
 *    Without a number to trust (`chatRetentionMonths` answers null and warns) no chat goes that
 *    night, and only the steps below run.
 * 2. The email codes one day after their expiry, used or not (§14.7).
 * 3. The openings past their expiry (§14.8), but for that of the browser which holds the
 *    conversation: a shop's block reads it to find the customer behind that browser.
 * 4. The browsers that nothing needs any more (`internal/idle_visitors.ts`), last, so that one
 *    whose last chat went in this run can go too.
 * 5. The files of the photos that step 1 released, last of all.
 *
 * Batches, each its own `jobTx`, so no transaction is long and a failure keeps the batches that
 * are committed. Every batch is taken `FOR UPDATE SKIP LOCKED`: the job waits for no writer, two
 * runs at once share the work, and a chat that a send or a read mark holds stays until the next
 * batch or the next night. PostgreSQL asks the conditions again on a row that changed before it was
 * locked, so a message or a hold that commits first keeps the chat. A writer that waits for a
 * chat being deleted finds none and answers 404.
 *
 * The files are deleted outside any transaction (T-ARCH-003), in groups of `PHOTO_FILES_GROUP`,
 * after everything else: each photo costs calls to the store, so a chat with thousands of them
 * would otherwise use up the run every night and keep the codes and the browsers from ever going.
 * The chats are gone whether or not the store answers. After the first group that fails the run
 * asks for no more files, since a store that hangs costs seconds for each photo.
 * `media.cleanup_abandoned` takes what is left at 02:45.
 *
 * A run takes at most `conversationsPerRun` conversations, and ends `runMs` after its start. The
 * time is asked before each batch and each group of files. `more` says that a bound stopped one of
 * the steps 1 to 4: it does not look whether anything was left, so it is also true when the last
 * chat was the last one allowed, and it says nothing of files. The next night takes the rest. A
 * repeat finds only what is left. A failed run is retried three times and then discarded (11 §8).
 *
 * It writes no audit row, and its one line holds counts and no ID: a line that names a deleted
 * chat would outlive it.
 */
export type PurgeResult = {
  conversations: number
  // The photos released with their chats, whether or not their files are deleted yet.
  photos: number
  codes: number
  openings: number
  browsers: number
  more: boolean
}

export type PurgeLimits = {
  conversationsPerBatch: number
  conversationsPerRun: number
  // The codes, openings or browsers of one batch.
  rowsPerBatch: number
  runMs: number
}

export const PURGE_LIMITS: PurgeLimits = {
  conversationsPerBatch: 100,
  conversationsPerRun: 5_000,
  rowsPerBatch: 1_000,
  runMs: 10 * 60 * 1_000,
}

export const PHOTO_FILES_GROUP = 10

// Oldest first. It never waits for a conversation, so this order cannot meet the `id` order of others.
const LOCK_OLD_CHATS = `SELECT id, shop_id FROM conversations
   WHERE last_message_at < now() - make_interval(months => ?::int) AND held_at IS NULL
   ORDER BY last_message_at, id
   LIMIT ?
     FOR UPDATE SKIP LOCKED`

/*
 * Each batch below is picked once, in a materialised CTE: as `id IN (SELECT … LIMIT …)` the planner
 * may run the subquery again and delete more rows than the batch size.
 */
const DELETE_OLD_CODES = `WITH batch AS MATERIALIZED (
    SELECT id FROM chat_email_codes
     WHERE expires_at < now() - interval '1 day'
     LIMIT ?
       FOR UPDATE SKIP LOCKED
  )
  DELETE FROM chat_email_codes e
   USING batch
   WHERE e.id = batch.id
  RETURNING e.id`

const DELETE_ENDED_OPENINGS = `WITH batch AS MATERIALIZED (
    SELECT o.visitor_id, o.conversation_id FROM chat_visitor_openings o
     WHERE o.expires_at <= now()
       AND NOT EXISTS (SELECT 1 FROM conversations c
                        WHERE c.id = o.conversation_id AND c.started_visitor_id = o.visitor_id)
     LIMIT ?
       FOR UPDATE OF o SKIP LOCKED
  )
  DELETE FROM chat_visitor_openings o
   USING batch
   WHERE o.visitor_id = batch.visitor_id AND o.conversation_id = batch.conversation_id
  RETURNING o.visitor_id`

// `found` is what a batch took, `deleted` what it deleted of that.
type Batch = { found: number; deleted: number }

/*
 * Runs `take` until a batch finds fewer rows than it asked for, which is the last, or until a bound
 * is reached: `atMost` rows, or the time of the run.
 */
async function inBatches(
  size: number,
  timeIsUp: () => boolean,
  take: (size: number) => Promise<Batch>,
  atMost = Number.POSITIVE_INFINITY
): Promise<{ deleted: number; more: boolean }> {
  let found = 0
  let deleted = 0
  for (;;) {
    const next = Math.min(size, atMost - found)
    if (next < 1 || timeIsUp()) return { deleted, more: true }
    const batch = await take(next)
    found += batch.found
    deleted += batch.deleted
    if (batch.found < next) return { deleted, more: false }
  }
}

async function deleteOldChats(months: number, size: number) {
  return jobTx(async (trx) => {
    const locked: { rows: { id: string; shop_id: string }[] } = await trx.rawQuery(LOCK_OLD_CHATS, [
      months,
      size,
    ])
    const chats = locked.rows.map((row) => ({ id: row.id, shopId: row.shop_id }))
    const { photoIds } = await deleteLockedConversations(trx, chats)
    return { found: chats.length, photoIds }
  })
}

// One statement that deletes all it takes.
async function deleteRows(statement: string, size: number): Promise<Batch> {
  const deleted = await jobTx(async (trx) => {
    const result = await trx.rawQuery(statement, [size])
    return result.rows.length as number
  })
  return { found: deleted, deleted }
}

async function deleteIdleBrowsers(size: number): Promise<Batch> {
  return jobTx(async (trx) => {
    const locked = await lockIdleVisitors(trx, size)
    return { found: locked.length, deleted: await deleteIdleVisitors(trx, locked) }
  })
}

// Deletes the files of released photos until the time is up or a group fails.
async function deletePhotoFiles(
  photoIds: readonly string[],
  requestId: string | null,
  timeIsUp: () => boolean
): Promise<void> {
  for (let at = 0; at < photoIds.length && !timeIsUp(); at += PHOTO_FILES_GROUP) {
    try {
      await deleteReleasedPhotos(photoIds.slice(at, at + PHOTO_FILES_GROUP), requestId)
    } catch (error) {
      // The class and the SQLSTATE only: an adapter's message may quote an address or a key.
      logger.warn(
        { event: 'chat.photo_objects_not_deleted', ...errorLogFields(error) },
        'the objects of deleted chats were not all deleted now; the nightly clean-up takes them'
      )
      return
    }
  }
}

/*
 * The limits and the clock are parameters so that a test can use small numbers and a time of its
 * own; a job always uses the defaults. The clock answers milliseconds and never goes back.
 */
export async function purgeExpiredChats(
  requestId: string | null,
  limits: Partial<PurgeLimits> = {},
  clock: () => number = () => performance.now()
): Promise<PurgeResult> {
  const { conversationsPerBatch, conversationsPerRun, rowsPerBatch, runMs } = {
    ...PURGE_LIMITS,
    ...limits,
  }
  // A batch of none would find none and end the run with everything left.
  for (const limit of [conversationsPerBatch, conversationsPerRun, rowsPerBatch, runMs]) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new InvariantViolation('the limits of the chat clean-up must be positive integers')
    }
  }
  const startedAt = clock()
  const timeIsUp = () => clock() - startedAt >= runMs

  const months = await chatRetentionMonths()
  const photoIds: string[] = []
  const chats =
    months === null
      ? { deleted: 0, more: false }
      : await inBatches(
          conversationsPerBatch,
          timeIsUp,
          async (size) => {
            const batch = await deleteOldChats(months, size)
            for (const id of batch.photoIds) photoIds.push(id)
            return { found: batch.found, deleted: batch.found }
          },
          conversationsPerRun
        )
  const codes = await inBatches(rowsPerBatch, timeIsUp, (size) =>
    deleteRows(DELETE_OLD_CODES, size)
  )
  const openings = await inBatches(rowsPerBatch, timeIsUp, (size) =>
    deleteRows(DELETE_ENDED_OPENINGS, size)
  )
  const browsers = await inBatches(rowsPerBatch, timeIsUp, deleteIdleBrowsers)
  await deletePhotoFiles(photoIds, requestId, timeIsUp)

  const result: PurgeResult = {
    conversations: chats.deleted,
    photos: photoIds.length,
    codes: codes.deleted,
    openings: openings.deleted,
    browsers: browsers.deleted,
    more: chats.more || codes.more || openings.more || browsers.more,
  }
  logger.info(result, 'messaging.purge_expired')
  return result
}
