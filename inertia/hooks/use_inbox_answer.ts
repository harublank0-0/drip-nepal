import { useCallback, useEffect, useRef, useState } from 'react'
import { usePage } from '@inertiajs/react'
import { refusalEnds } from '@shared/ui/inbox'
import { readInbox } from '~/hooks/use_shop_inbox'

/*
 * What an answer to a call of the Messages page's own said, shown at once and until the page's props
 * say it themselves (docs/08 §3.1 "The ⋮ menu, blocks and emails in chat"; docs/09 §13.12 rule 16;
 * chat part C6): who has blocked the open chat, for the thread, and that the shop's emails go again,
 * for the line about them.
 *
 * `show` keeps the value and asks the layout for its reload (`readInbox`). Props that come before that
 * reload has ended may be older than the answer, so they change nothing; the reload's own end it. When
 * it fails, the next props after it do (`refusalEnds`). A later answer takes the place of an earlier
 * one, and one that comes after the component has gone shows nothing.
 */
type Held<T> = { value: T; reading: boolean; under: unknown }

export function useInboxAnswer<T>(): [T | null, (value: T) => void] {
  const { props } = usePage()
  const [held, setHeld] = useState<Held<T> | null>(null)
  const latestProps = useRef<unknown>(props)
  useEffect(() => {
    latestProps.current = props
  })

  // Done as the props arrive, so no render shows the answer after they say otherwise.
  if (
    held !== null &&
    refusalEnds({ refusal: 'answered', fresh: !held.reading && props !== held.under })
  ) {
    setHeld(null)
  }

  const show = useCallback((value: T) => {
    const mine: Held<T> = { value, reading: true, under: null }
    setHeld(mine)
    void readInbox().then((read) => {
      // The props as they are once the reload has ended: only later ones are fresh.
      const under = latestProps.current
      setHeld((now) => {
        if (now !== mine) return now
        return read ? null : { ...mine, reading: false, under }
      })
    })
  }, [])

  return [held === null ? null : held.value, show]
}
