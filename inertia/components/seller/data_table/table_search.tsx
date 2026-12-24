import { useEffect, useRef, useState } from 'react'
import { SearchIcon } from 'lucide-react'
import { boxDropped, boxSent, boxShows, boxTyped, searchBox } from '@shared/ui/search_box'
import { searchTermOf } from '@shared/ui/table_state'
import { cn } from '~/lib/utils'
import { InputGroup, InputGroupAddon, InputGroupInput } from '~/components/ui/input-group'
import { useControlSize } from '~/components/forms/control_size'

/*
 * A data table's search box (docs/08 §7.2): it asks 300 ms after the last key, or at once on Enter,
 * for nothing typed or at least two characters (`searchTermOf`), and takes at most 100, the bound
 * of `q` (06 §6.3). A list with a rule of its own for what is typed gives it as `termOf`, which is
 * also told whether Enter was pressed. What the box shows when an answer comes, or does not, is `shared/ui/search_box.ts`.
 */
const DELAY_MS = 300
const MAX_LENGTH = 100

export function TableSearch({
  label,
  placeholder = label,
  term,
  termOf = searchTermOf,
  onSearch,
}: {
  label: string
  // Shorter words for the box itself, which cuts long ones.
  placeholder?: string
  // The search in force; null for none.
  term: string | null
  termOf?: (typed: string, entered: boolean) => string | null | undefined
  // `dropped` is for the search that never landed, because the member went elsewhere meanwhile.
  onSearch: (term: string | null, dropped: () => void) => void
}) {
  const size = useControlSize()
  const [box, setBox] = useState(() => searchBox(term))
  const timer = useRef<number | null>(null)
  const shown = boxShows(box, term)
  if (shown !== box) setBox(shown)

  function stopTimer() {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
  }
  useEffect(() => stopTimer, [])

  function search(value: string, entered: boolean) {
    stopTimer()
    const next = termOf(value, entered)
    if (next === undefined) return
    setBox((now) => boxSent(now, next))
    onSearch(next, () => setBox((now) => boxDropped(now, next, (typed) => termOf(typed, true))))
  }

  // The timer calls the search of the render it fires in, so it builds on the filters of that moment.
  const latest = useRef(search)
  useEffect(() => {
    latest.current = search
  })

  return (
    <InputGroup className={cn(size.box, 'w-full md:w-72')}>
      <InputGroupAddon>
        <SearchIcon aria-hidden="true" />
      </InputGroupAddon>
      <InputGroupInput
        type="search"
        aria-label={label}
        placeholder={placeholder}
        value={shown.typed}
        maxLength={MAX_LENGTH}
        autoComplete="off"
        spellCheck={false}
        className={cn('h-full', size.text)}
        onChange={(event) => {
          const { value } = event.target
          setBox((now) => boxTyped(now, value))
          stopTimer()
          timer.current = window.setTimeout(() => latest.current(value, false), DELAY_MS)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') search(shown.typed, true)
        }}
      />
    </InputGroup>
  )
}
