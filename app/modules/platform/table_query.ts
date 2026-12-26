import db from '@adonisjs/lucid/services/db'
import type { DatabaseQueryBuilderContract } from '@adonisjs/lucid/types/querybuilder'
import {
  cappedCount,
  COUNTED_UP_TO,
  type CappedCount,
  type ListSeek,
} from '#modules/platform/list_page'

/*
 * The SQL that the lists behind the seller's tables share (docs/06 §6.2; 08 §7.2): the order a
 * column header asks for, with the seek of a cursor in either direction, and the numbers on the
 * tabs. The paging itself is `readListPage` (`list_page.ts`). Every piece of SQL here is fixed text
 * a module writes; what a request sends is only ever a binding.
 */

// A column, or an expression of columns, that a sort may use: its value as a cursor carries it, and the rows after and before a
// cursor's key in ascending order.
export type SortedColumn = {
  keySql: string
  ascSql: string
  descSql: string
  afterSql: string
  beforeSql: string
}

export const sortedColumn = (
  column: string,
  idColumn: string,
  type: 'timestamptz' | 'bigint' | 'text',
  key: string
): SortedColumn => ({
  keySql: `${key} AS sort_key`,
  ascSql: `${column} ASC, ${idColumn} ASC`,
  descSql: `${column} DESC, ${idColumn} DESC`,
  afterSql: `(${column}, ${idColumn}) > (?::${type}, ?::uuid)`,
  beforeSql: `(${column}, ${idColumn}) < (?::${type}, ?::uuid)`,
})

// A time, as RFC 3339 text with microseconds, which is all PostgreSQL holds of it.
export const sortedTime = (column: string, idColumn: string) =>
  sortedColumn(
    column,
    idColumn,
    'timestamptz',
    `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
  )

export type ListOrder = { by: SortedColumn; direction: 'asc' | 'desc' }

/*
 * `query` in the list's order, from `seek` on, at most `limit` rows, each with its `sort_key`: what
 * `readListPage` asks of a list. Going back reads the rows before the seek nearest first, so the
 * other way up.
 */
export function inListOrder<Row>(
  query: DatabaseQueryBuilderContract<Row>,
  { by, direction }: ListOrder,
  seek: ListSeek | null,
  limit: number
) {
  const ascending = (direction === 'asc') !== (seek?.back ?? false)
  query
    .select(db.raw(by.keySql))
    .orderByRaw(ascending ? by.ascSql : by.descSql)
    .limit(limit)
  if (seek) query.whereRaw(ascending ? by.afterSql : by.beforeSql, [seek.key, seek.id])
  return query
}

export type TabCounts<Tab extends string> = Record<'all' | Tab, CappedCount>

/*
 * The numbers on a table's tabs (`meta.status_counts`) from the rows found for each: every tab's
 * own, and for `all` those of every tab but the ones in `notInAll`, none above `upTo`.
 */
export function tabCounts<Tab extends string>(
  tabs: readonly Tab[],
  foundIn: (tab: Tab) => number,
  { notInAll = [], upTo = COUNTED_UP_TO }: { notInAll?: readonly Tab[]; upTo?: number } = {}
): TabCounts<Tab> {
  const inAll = tabs.filter((tab) => !notInAll.includes(tab))
  const all = inAll.reduce((sum, tab) => sum + foundIn(tab), 0)
  const counts = tabs.map((tab) => [tab, cappedCount(foundIn(tab), upTo)] as const)
  return { all: cappedCount(all, upTo), ...Object.fromEntries(counts) } as TabCounts<Tab>
}
