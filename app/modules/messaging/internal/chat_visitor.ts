import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DomainError } from '#exceptions/domain_error'

/*
 * A guest browser's row, read and locked inside a chat transaction (docs/04a §14.4 "Locks", §14.6,
 * §14.7; 07 §4.6; chat part C3). Every chat transaction that locks both takes the browser's row
 * before any conversation's or code's, so a sign-in or a guest's close, which delete the row and
 * with it null `started_visitor_id` and remove the codes, cannot deadlock with them:
 *
 * - `key_share`: `FOR KEY SHARE`, for a start, for the send of a browser that has a verified email
 *   or a conversation that a link in an email has opened, and for the press on such a link (chat
 *   part C4). The lock lasts until the commit, so a delete of the row waits for it, and the foreign
 *   keys to the row, the conversation's that a take-over sets and the opening's, need nothing more.
 * - `no_key_update`: `FOR NO KEY UPDATE`, for a request for an email code and for a try, which
 *   queue on the browser's row and so run one after the other.
 * - `update`: `FOR UPDATE`, for the delete of the row at sign-in and at a guest's close
 *   (`forgetChatVisitor`), which waits for every holder above and is waited for by them.
 *
 * The statements are fixed text, one per way to find the row and per lock: no column name or lock
 * mode is ever built from a value. A row that is gone answers null, and the caller answers 401:
 * `lockKnownVisitor` is the variant that throws it, for the callers that have no other answer.
 *
 * Each read of a browser's row, these and `visitorByTokenHash` (`queries.ts`), brings the
 * conversations that links have opened in it (docs/04a §14.8 "Reading them") in the same statement,
 * `OPENED_IDS_SQL`, so a page makes no query more for them. An opening at or past its `expires_at`
 * is not among them. Only the browser's row is locked (`OF chat_visitors`).
 */
export type VisitorLock = 'key_share' | 'no_key_update' | 'update'
export type LockedVisitor = {
  id: string
  verifiedEmail: string | null
  openedIds: readonly string[]
}
export type VisitorKey = { id: string } | { tokenHash: Buffer }

// The conversations opened in the browser of the `chat_visitors` row being read, as an array of IDs.
export const OPENED_IDS_SQL = `ARRAY(SELECT o.conversation_id FROM chat_visitor_openings o
         WHERE o.visitor_id = chat_visitors.id AND o.expires_at > now()) AS opened`

const READ_VISITOR = `SELECT id, verified_email, ${OPENED_IDS_SQL} FROM chat_visitors`

const BY_ID: Record<VisitorLock, string> = {
  key_share: `${READ_VISITOR} WHERE id = ? FOR KEY SHARE OF chat_visitors`,
  no_key_update: `${READ_VISITOR} WHERE id = ? FOR NO KEY UPDATE OF chat_visitors`,
  update: `${READ_VISITOR} WHERE id = ? FOR UPDATE OF chat_visitors`,
}
const BY_TOKEN: Record<VisitorLock, string> = {
  key_share: `${READ_VISITOR} WHERE token_hash = ? FOR KEY SHARE OF chat_visitors`,
  no_key_update: `${READ_VISITOR} WHERE token_hash = ? FOR NO KEY UPDATE OF chat_visitors`,
  update: `${READ_VISITOR} WHERE token_hash = ? FOR UPDATE OF chat_visitors`,
}

export async function lockVisitor(
  trx: TransactionClientContract,
  key: VisitorKey,
  lock: VisitorLock
): Promise<LockedVisitor | null> {
  const found: { rows: { id: string; verified_email: string | null; opened: string[] }[] } =
    'id' in key
      ? await trx.rawQuery(BY_ID[lock], [key.id])
      : await trx.rawQuery(BY_TOKEN[lock], [key.tokenHash])
  const row = found.rows[0]
  return row ? { id: row.id, verifiedEmail: row.verified_email, openedIds: row.opened } : null
}

// `lockVisitor` for a caller whose only answer to a missing row is 401 `UNAUTHENTICATED`, nothing written.
export async function lockKnownVisitor(
  trx: TransactionClientContract,
  key: VisitorKey,
  lock: VisitorLock
): Promise<LockedVisitor> {
  const visitor = await lockVisitor(trx, key, lock)
  if (!visitor) throw new DomainError('UNAUTHENTICATED', { detail: 'Please log in to continue.' })
  return visitor
}

/*
 * Makes the row of a browser that holds a well-formed token no row names yet, by the token's hash:
 * `INSERT … ON CONFLICT (token_hash) DO NOTHING`, which waits for another transaction that is
 * inserting the same token and has not committed, so two first calls of one browser meet one row
 * (docs/06 §13.8 "Guests"). It answers whether this call made it. The caller reads the row back
 * with `lockVisitor`.
 */
export async function makeVisitorRow(
  trx: TransactionClientContract,
  tokenHash: Buffer
): Promise<boolean> {
  const inserted = (await trx
    .knexQuery()
    .table('chat_visitors')
    .insert({ token_hash: tokenHash })
    .onConflict('token_hash')
    .ignore()
    .returning('id')) as { id: string }[]
  return inserted.length > 0
}
