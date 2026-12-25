import { useEffect, useLayoutEffect, useRef, type UIEvent } from 'react'

/*
 * Keeps the reader's place in a scrolling list whose newest entry is at the bottom (docs/08 §4.3
 * `MessageList`, `OrderComments`): it opens at the newest; a new entry comes into view when the
 * reader was at the bottom already or wrote it (`mine`), and never pulls someone who scrolled up
 * back down; and earlier entries put in above leave what is being read where it is. Entries that
 * grow by themselves, as when the page's font arrives after the first layout, keep a reader at the
 * bottom there. Returns the `ref` and the `onScroll` of the region that scrolls.
 */
const NEAR_BOTTOM_PX = 96

export function useReadingPlace({
  oldest,
  newest,
  mine,
}: {
  oldest?: string
  newest?: string
  mine: boolean
}) {
  const region = useRef<HTMLDivElement>(null)
  const place = useRef<{
    oldest: string | undefined
    newest: string | undefined
    height: number
    stuck: boolean
  }>({ oldest: undefined, newest: undefined, height: 0, stuck: true })

  useLayoutEffect(() => {
    const node = region.current
    if (node === null) return
    const before = place.current
    if (before.newest === undefined) {
      if (newest !== undefined) node.scrollTop = node.scrollHeight
    } else if (oldest !== before.oldest && newest === before.newest) {
      node.scrollTop += node.scrollHeight - before.height
    } else if (newest !== before.newest && (before.stuck || mine)) {
      node.scrollTop = node.scrollHeight
    }
    place.current = { oldest, newest, height: node.scrollHeight, stuck: before.stuck }
  })

  // The effect above has already counted what a render put in, so only a later growth is left here.
  useEffect(() => {
    const node = region.current
    if (node === null) return
    const watch = new ResizeObserver(() => {
      const { height, stuck } = place.current
      if (stuck) node.scrollTop += node.scrollHeight - height
      place.current.height = node.scrollHeight
    })
    for (const part of node.children) watch.observe(part)
    return () => watch.disconnect()
  })

  function onScroll(event: UIEvent<HTMLDivElement>) {
    const node = event.currentTarget
    place.current.stuck = node.scrollHeight - node.scrollTop - node.clientHeight < NEAR_BOTTOM_PX
  }
  return { region, onScroll }
}
