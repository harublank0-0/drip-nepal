import { useEffect, useRef, type MouseEvent } from 'react'
import { cn } from '~/lib/utils'
import { t } from '~/lib/i18n'

/*
 * The status tabs of a data table, each with how many rows it holds (docs/08 §7.2). They are links,
 * the current one marked by `aria-current` and a line as well as its weight, so a tab can be opened
 * in a new window and read as what it is, an address; a plain press goes through the table's own
 * visits instead (`onSelect`), which keep what was asked for a moment before. The counts follow
 * the search and the other filters. On a phone the row scrolls by itself, with the current tab in view.
 */
export type CappedCount = { count: number; is_capped: boolean }

export type TableTab<K extends string> = {
  key: K
  label: string
  count: CappedCount
  href: string
}

// "4", "1,250", or "10,000+" where the server stopped counting (06 §6.2).
export const countText = ({ count, is_capped: isCapped }: CappedCount) =>
  t(isCapped ? 'seller.table.count_capped' : 'seller.table.count', { count })

// A press the browser itself answers, by opening the link elsewhere.
const isForBrowser = (event: MouseEvent) =>
  event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey

export function TableTabs<K extends string>({
  label,
  tabs,
  current,
  onSelect,
}: {
  label: string
  tabs: TableTab<K>[]
  // Null when the address asks for rows no tab holds.
  current: K | null
  onSelect: (key: K) => void
}) {
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => {
    const row = list.current
    const tab = row?.querySelector<HTMLElement>('[aria-current]')
    if (!row || !tab) return
    // The row alone moves, never the page.
    const start = tab.offsetLeft - row.offsetLeft
    if (start < row.scrollLeft || start + tab.offsetWidth > row.scrollLeft + row.clientWidth) {
      row.scrollLeft = start
    }
  }, [current])

  return (
    <nav aria-label={label}>
      <ul ref={list} className="flex gap-1 overflow-x-auto border-b">
        {tabs.map((tab) => {
          const isCurrent = tab.key === current
          return (
            <li key={tab.key} className="shrink-0">
              <a
                href={tab.href}
                aria-current={isCurrent ? 'page' : undefined}
                className={cn(
                  'focus-visible:ring-ring/50 inline-flex h-11 items-center gap-1.5 rounded-t-md border-b-2 px-3 text-sm whitespace-nowrap outline-none focus-visible:ring-3 focus-visible:ring-inset md:h-10',
                  isCurrent
                    ? 'border-foreground font-semibold'
                    : // In forced colours a transparent line is painted, so it takes the background's.
                      'text-muted-foreground hover:text-foreground border-transparent forced-colors:border-[Canvas]'
                )}
                onClick={(event) => {
                  if (isForBrowser(event)) return
                  event.preventDefault()
                  onSelect(tab.key)
                }}
              >
                {tab.label}
                <span
                  className={cn(
                    'rounded-full px-1.5 text-xs font-medium tabular-nums',
                    isCurrent ? 'bg-foreground text-background' : 'bg-muted text-foreground'
                  )}
                >
                  {countText(tab.count)}
                </span>
              </a>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
