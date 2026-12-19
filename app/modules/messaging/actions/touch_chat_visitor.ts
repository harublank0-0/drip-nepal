import db from '@adonisjs/lucid/services/db'

/*
 * `last_seen_at` of a guest browser (docs/04a §14.6; 07 §3.2): the time of its last chat write,
 * moved forward at most once a day, so that a chat does not rewrite the row with every message.
 * One conditional `UPDATE`, which is atomic by itself, so no transaction: two writes at once
 * move it once, and a row seen within the day, or one that is gone, changes nothing. It is raw
 * SQL with bindings, as `MOVE_READ` is, because the database's own `now()` is the time, and the
 * query builder sends a raw value of `update(values, returning)` as a text parameter, not as SQL.
 * It answers whether the time moved. The controller calls it after a guest's write succeeded, and
 * a failure of it never fails that write (`renewChatCookie`).
 */
export async function touchChatVisitor(visitorId: string): Promise<boolean> {
  const result = await db.rawQuery(
    `UPDATE chat_visitors
        SET last_seen_at = now()
      WHERE id = ? AND last_seen_at < now() - interval '1 day'
  RETURNING id`,
    [visitorId]
  )
  return result.rows.length > 0
}
