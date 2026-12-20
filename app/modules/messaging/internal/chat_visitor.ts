import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DomainError } from '#exceptions/domain_error'

/*
 * A guest browser's row, read and locked inside a chat transaction (docs/04a §14.4 "Locks", §14.6,
 * §14.7; 07 §4.6; chat part C3). Every chat transaction that locks both takes the browser's row
 * before any conversation's or code's, so a sign-in or a guest's close, which delete the row and
 * with it null `started_visitor_id` and remove the codes, cannot deadlock with them:
 *
 * - `key_share`: `FOR KEY SHARE`, for a start and for the send of a browser that has a verified
 *   email. The lock lasts until the commit, so a delete of the row waits for it, and the
 *   conversation's foreign key to the row, which a take-over sets, needs nothing more.
 * - `no_key_update`: `FOR NO KEY UPDATE`, for a request for an email code and for a try, which
 *   queue on the browser's row and so run one after the other.
 * - `update`: `FOR UPDATE`, for the delete of the row at sign-in and at a guest's close
 *   (`forgetChatVisitor`), which waits for every holder above and is waited for by them.
 *
 * The statements are fixed text, one per way to find the row and per lock: no column name or lock
 * mode is ever built from a value. A row that is gone answers null, and the caller answers 401:
 * `lockKnownVisitor` is the variant that throws it, for the callers that have no other answer.
 */
export type VisitorLock = 'key_share' | 'no_key_update' | 'update'
export type LockedVisitor = { id: string; verifiedEmail: string | null }
export type VisitorKey = { id: string } | { tokenHash: Buffer }

const BY_ID: Record<VisitorLock, string> = {
  key_share: `SELECT id, verified_email FROM chat_visitors WHERE id = ? FOR KEY SHARE`,
  no_key_update: `SELECT id, verified_email FROM chat_visitors WHERE id = ? FOR NO KEY UPDATE`,
  update: `SELECT id, verified_email FROM chat_visitors WHERE id = ? FOR UPDATE`,
}
const BY_TOKEN: Record<VisitorLock, string> = {
  key_share: `SELECT id, verified_email FROM chat_visitors WHERE token_hash = ? FOR KEY SHARE`,
  no_key_update: `SELECT id, verified_email FROM chat_visitors WHERE token_hash = ? FOR NO KEY UPDATE`,
  update: `SELECT id, verified_email FROM chat_visitors WHERE token_hash = ? FOR UPDATE`,
}

export async function lockVisitor(
  trx: TransactionClientContract,
  key: VisitorKey,
  lock: VisitorLock
): Promise<LockedVisitor | null> {
  const found: { rows: { id: string; verified_email: string | null }[] } =
    'id' in key
      ? await trx.rawQuery(BY_ID[lock], [key.id])
      : await trx.rawQuery(BY_TOKEN[lock], [key.tokenHash])
  const row = found.rows[0]
  return row ? { id: row.id, verifiedEmail: row.verified_email } : null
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
