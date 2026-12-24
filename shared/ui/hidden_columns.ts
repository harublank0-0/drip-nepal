import type { TermStore } from './recent_searches.js'

/*
 * The columns a member has hidden in one table (docs/08 §7.2, "Columns"), kept in this browser
 * only: it is how this person reads the list on this screen, not a setting of the shop, and it
 * holds column names, never a row. What is stored is only ever a wish: a name the table no longer
 * has, or a column that may not be hidden, is left out when it is read, and a store that is
 * blocked, full or damaged hides nothing. The store is passed in, so the logic runs in a unit
 * test; in the browser it is `localStorage` (inertia/lib/hidden_columns.ts).
 */
export const hiddenColumnsKey = (table: string) => `dripnepal.table.${table}.hidden`

export function readHiddenColumns(
  store: Pick<TermStore, 'getItem'>,
  table: string,
  hideable: readonly string[]
): string[] {
  try {
    const parsed: unknown = JSON.parse(store.getItem(hiddenColumnsKey(table)) ?? '[]')
    return Array.isArray(parsed) ? hideable.filter((column) => parsed.includes(column)) : []
  } catch {
    return []
  }
}

export function writeHiddenColumns(store: TermStore, table: string, hidden: readonly string[]) {
  try {
    if (hidden.length === 0) store.removeItem(hiddenColumnsKey(table))
    else store.setItem(hiddenColumnsKey(table), JSON.stringify(hidden))
  } catch {
    // A full or blocked store: the columns stay hidden until the page is left.
  }
}
