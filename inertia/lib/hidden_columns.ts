import { useSyncExternalStore } from 'react'
import type { TermStore } from '@shared/ui/recent_searches'
import { readHiddenColumns, writeHiddenColumns } from '@shared/ui/hidden_columns'

/*
 * The columns a member has hidden in one data table (docs/08 §7.2; shared/ui/hidden_columns.ts
 * holds the rules), read once from this browser's `localStorage` and kept here for as long as the
 * tab lives, so a browser that blocks storage still hides them until the page is loaded again.
 * The server render, which never touches the store (docs/09 §13.8 rule 1), hides none.
 */
const NONE: readonly string[] = []
const known = new Map<string, readonly string[]>()
const listeners = new Set<() => void>()

function store(): TermStore | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useHiddenColumns(table: string, hideable: readonly string[]) {
  const hidden = useSyncExternalStore(
    subscribe,
    () => {
      const kept = known.get(table)
      if (kept) return kept
      const local = store()
      const read = local ? readHiddenColumns(local, table, hideable) : NONE
      known.set(table, read)
      return read
    },
    () => NONE
  )
  const hide = (next: readonly string[]) => {
    known.set(table, next)
    const local = store()
    if (local) writeHiddenColumns(local, table, next)
    for (const listener of listeners) listener()
  }
  return [hidden, hide] as const
}
