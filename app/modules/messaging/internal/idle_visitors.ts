import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/*
 * The deletion of guests' browsers that nothing needs any more (docs/04a §14.6 "Deleting idle
 * rows"; 00 A-71, A-78), in the two steps of one transaction of `messaging.purge_expired`.
 *
 * A browser goes when no conversation names it (`started_visitor_id`), and either its last write
 * is more than 12 months ago, or it is more than 30 days ago and the row holds nothing: no
 * verified email, no opening that is still open and no code that still works. Its codes and
 * openings go with it (`ON DELETE CASCADE`).
 *
 * Two statements and not one. A start holds the browser's row `FOR KEY SHARE` and does not change
 * it. One that commits after the first statement began and before it came to the row leaves the row
 * free and as it was, so PostgreSQL would not ask the conditions again, and the delete would take
 * the browser away from a chat that has just begun. The second statement sees what has been
 * committed by then and asks every condition afresh. From the lock on nothing new can name the
 * browser: a conversation, an opening and a code each need a key-share lock on its row, and the
 * start, the request or the press that waits for it finds no row and answers 401.
 */
const IDLE = `NOT EXISTS (SELECT 1 FROM conversations c WHERE c.started_visitor_id = v.id)
     AND (v.last_seen_at < now() - interval '12 months'
       OR (v.last_seen_at < now() - interval '30 days'
         AND v.verified_email IS NULL
         AND NOT EXISTS (SELECT 1 FROM chat_visitor_openings o
                          WHERE o.visitor_id = v.id AND o.expires_at > now())
         AND NOT EXISTS (SELECT 1 FROM chat_email_codes e
                          WHERE e.visitor_id = v.id AND e.consumed_at IS NULL
                            AND e.expires_at > now())))`

const LOCK_IDLE = `SELECT v.id FROM chat_visitors v
   WHERE ${IDLE}
   LIMIT ?
     FOR UPDATE OF v SKIP LOCKED`

const DELETE_IDLE = `DELETE FROM chat_visitors v
   WHERE v.id = ANY(?::uuid[]) AND ${IDLE}
  RETURNING v.id`

// Locks at most `size` idle browsers, none that another transaction holds, and answers their IDs.
export async function lockIdleVisitors(
  trx: TransactionClientContract,
  size: number
): Promise<string[]> {
  const locked: { rows: { id: string }[] } = await trx.rawQuery(LOCK_IDLE, [size])
  return locked.rows.map((row) => row.id)
}

// Deletes those of the locked browsers that are idle still, and answers how many they were.
export async function deleteIdleVisitors(
  trx: TransactionClientContract,
  lockedIds: readonly string[]
): Promise<number> {
  if (lockedIds.length === 0) return 0
  const deleted: { rows: { id: string }[] } = await trx.rawQuery(DELETE_IDLE, [[...lockedIds]])
  return deleted.rows.length
}
