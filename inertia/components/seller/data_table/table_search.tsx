import { useEffect, useRef, useState } from 'react'
import { SearchIcon } from 'lucide-react'
import { searchTermOf } from '@shared/ui/table_state'
import { cn } from '~/lib/utils'
import { InputGroup, InputGroupAddon, InputGroupInput } from '~/components/ui/input-group'
import { useControlSize } from '~/components/forms/control_size'

/*
 * A data table's search box (docs/08 §7.2): it asks 300 ms after the last key, or at once on Enter,
 * for nothing typed or at least two characters (`searchTermOf`), and takes at most 100, the bound
 * of `q` (06 §6.3). A search the address brings by another way (Back, a removed filter) replaces
 * the text; the answer to the box's own search leaves alone what was typed since.
 */
const DELAY_MS = 300
const MAX_LENGTH = 100

export function TableSearch({
  label,
  term,
  onSearch,
}: {
  label: string
  // The search in force; null for none.
  term: string | null
  onSearch: (term: string | null) => void
}) {
  const size = useControlSize()
  const [typed, setTyped] = useState(term ?? '')
  const [sent, setSent] = useState(term)
  const [seen, setSeen] = useState(term)
  const timer = useRef<number | null>(null)
  if (term !== seen) {
    setSeen(term)
    if (term !== sent) {
      setSent(term)
      setTyped(term ?? '')
    }
  }

  function stopTimer() {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
  }
  useEffect(() => stopTimer, [])

  function search(value: string) {
    stopTimer()
    const next = searchTermOf(value)
    if (next === undefined) return
    setSent(next)
    onSearch(next)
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
        placeholder={label}
        value={typed}
        maxLength={MAX_LENGTH}
        autoComplete="off"
        spellCheck={false}
        className={cn('h-full', size.text)}
        onChange={(event) => {
          const { value } = event.target
          setTyped(value)
          stopTimer()
          timer.current = window.setTimeout(() => latest.current(value), DELAY_MS)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') search(typed)
        }}
      />
    </InputGroup>
  )
}
