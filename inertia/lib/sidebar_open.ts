import { useSyncExternalStore } from 'react'
import type { TermStore } from '@shared/ui/recent_searches'
import {
  readSidebarChoice,
  sidebarOpens,
  writeSidebarChoice,
  type SidebarChoice,
} from '@shared/ui/sidebar_choice'

/*
 * Whether the seller sidebar shows its names (docs/08 §2.7, §6.3; shared/ui/sidebar_choice.ts
 * holds the rules). The choice is read once from this browser's `localStorage` and kept here for
 * as long as the tab lives, so a browser that blocks storage still follows the menu button.
 * Without a choice the sidebar follows the window: names from `lg`, icons below it. The server
 * render, which never touches the browser (docs/09 §13.8 rule 1), shows the names.
 */
const WIDE = '(min-width: 64rem)'
const kept: { choice?: SidebarChoice | null } = {}
const listeners = new Set<() => void>()

function store(): TermStore | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

function choice() {
  if (kept.choice === undefined) {
    const local = store()
    kept.choice = local ? readSidebarChoice(local) : null
  }
  return kept.choice
}

function subscribe(listener: () => void) {
  const wide = window.matchMedia(WIDE)
  listeners.add(listener)
  wide.addEventListener('change', listener)
  return () => {
    listeners.delete(listener)
    wide.removeEventListener('change', listener)
  }
}

function choose(open: boolean) {
  kept.choice = open ? 'full' : 'icons'
  const local = store()
  if (local) writeSidebarChoice(local, kept.choice)
  for (const listener of listeners) listener()
}

export function useSidebarOpen() {
  const open = useSyncExternalStore(
    subscribe,
    () => sidebarOpens(choice(), window.matchMedia(WIDE).matches),
    () => true
  )
  return [open, choose] as const
}
