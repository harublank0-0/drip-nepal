import { useSyncExternalStore } from 'react'
import type { TermStore } from '@shared/ui/recent_searches'
import { sidebarChoices, sidebarOpens } from '@shared/ui/sidebar_choice'

/*
 * Whether the seller sidebar shows its names (docs/08 §2.7, §6.3; shared/ui/sidebar_choice.ts
 * holds the rules and the tab's choice). Without a choice the sidebar follows the window: names
 * from `lg`, icons below it. The server render, which never touches the browser (docs/09 §13.8
 * rule 1), shows the names.
 */
const WIDE = '(min-width: 64rem)'

const choices = sidebarChoices((): TermStore | null => {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
})

function subscribe(listener: () => void) {
  const wide = window.matchMedia(WIDE)
  const stop = choices.subscribe(listener)
  wide.addEventListener('change', listener)
  return () => {
    stop()
    wide.removeEventListener('change', listener)
  }
}

export function useSidebarOpen() {
  const open = useSyncExternalStore(
    subscribe,
    () => sidebarOpens(choices.current(), window.matchMedia(WIDE).matches),
    () => true
  )
  return [open, choices.choose] as const
}
