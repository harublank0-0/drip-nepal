/*
 * One page of a cursor list that can go back as well as forward (docs/06 §6.2), for the lists
 * the seller's tables show (08 §7.2). `read` runs the list's own query: the rows after the seek
 * in the list's order, or, for a seek that goes back, the rows before it, nearest first; the
 * sort value comes with each row as `sort_key`, written the way the cursor carries it.
 *
 * `previous` and `next` are the rows a cursor is made of, or null where there is nothing more:
 * - going forward, one row more than the page says whether there is a next page, and any page
 *   that began after a row has one before it;
 * - going back, the page that began the journey is still there, so there is a next page. When
 *   fewer rows than a page are left before the seek, the list has reached its start, and the
 *   answer is the first page itself: a short page of two or three rows that came in meanwhile
 *   would leave the seller to press "Next" to see the rest of a page.
 */
export type ListEnd = { key: string; id: string }
export type ListSeek = ListEnd & { back: boolean }

export type ListPage<Row> = { rows: Row[]; previous: ListEnd | null; next: ListEnd | null }

export async function readListPage<Row extends { id: string; sort_key: string }>(
  limit: number,
  seek: ListSeek | null,
  read: (seek: ListSeek | null, limit: number) => Promise<Row[]>
): Promise<ListPage<Row>> {
  if (seek?.back) {
    const before = await read(seek, limit + 1)
    if (before.length > limit) {
      const rows = before.slice(0, limit).reverse()
      return { rows, previous: endOf(rows[0]), next: endOf(rows[limit - 1]) }
    }
  }
  const from = seek?.back ? null : seek
  const found = await read(from, limit + 1)
  const rows = found.slice(0, limit)
  return {
    rows,
    previous: from !== null && rows.length > 0 ? endOf(rows[0]) : null,
    next: found.length > limit ? endOf(rows[limit - 1]) : null,
  }
}

const endOf = (row: { id: string; sort_key: string }): ListEnd => ({
  key: row.sort_key,
  id: row.id,
})

/*
 * A count that stops: a table shows "10,000+" rather than make PostgreSQL read every row of a
 * large shop on every page (06 §6.2, as the public listing's `total`, §6.1). The query counts at
 * most `COUNTED_UP_TO + 1` rows, and `cappedCount` turns what it found into the answer.
 */
export const COUNTED_UP_TO = 10_000

export type CappedCount = { count: number; isCapped: boolean }

export const cappedCount = (found: number, upTo = COUNTED_UP_TO): CappedCount => ({
  count: Math.min(found, upTo),
  isCapped: found > upTo,
})
