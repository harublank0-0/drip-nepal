import { useCallback, useEffect, useRef, useState } from 'react'
import { router } from '@inertiajs/react'
import { createReloadQueue, type ReloadQueue } from '@shared/ui/reload_queue'

/*
 * Reads props of the open page again by itself: every `everyMs` while its tab is shown, and at once
 * when the tab is shown again after longer than that (docs/08 §2.5 root row; docs/09 §13.12 rule 7).
 * Nobody asked for these reads, so they carry `X-Poll: 1`, which keeps them from counting as the
 * member's own activity (docs/07 §3.4), and one that fails leaves the page as it is: the time it
 * says it was read then tells how old it is. The next one still waits its turn, so a server in
 * trouble is not asked more often. `createReloadQueue` keeps them from overlapping and from landing
 * on a visit the member started.
 *
 * Returns `readAgain`, a read that the member asks for, which counts as theirs; `asking`, whether it
 * is under way; `onEnded` tells whether it brought the page.
 */
export function useQuietReload(
  only: string[],
  everyMs: number,
  onEnded: (landed: boolean) => void
) {
  const latest = useRef({ only, onEnded })
  useEffect(() => {
    latest.current = { only, onEnded }
  })
  const [asking, setAsking] = useState(false)
  const queue = useRef<ReloadQueue | null>(null)
  // Whether the next read was asked for by the member.
  const asked = useRef(false)

  useEffect(() => {
    let lastAsked = Date.now()
    const made = createReloadQueue({
      reload: (done) => {
        const byMember = asked.current
        asked.current = false
        lastAsked = Date.now()
        let landed = false
        let cancelled = false
        let cancel = () => {}
        router.reload({
          only: latest.current.only,
          ...(byMember ? {} : { headers: { 'X-Poll': '1' } }),
          async: true,
          onCancelToken: (token) => {
            cancel = () => token.cancel()
          },
          onHttpException: () => false,
          onNetworkError: () => false,
          onSuccess: () => {
            landed = true
          },
          onCancel: () => {
            cancelled = true
          },
          onFinish: () => {
            if (byMember) {
              // Pressed again meanwhile: that read is still to come.
              if (!asked.current) setAsking(false)
              if (!cancelled) latest.current.onEnded(landed)
            }
            done()
          },
        })
        return () => cancel()
      },
    })
    queue.current = made
    const offStart = router.on('start', (event) => {
      if (!event.detail.visit.async) made.hold()
    })
    const offFinish = router.on('finish', (event) => {
      if (!event.detail.visit.async) made.release()
    })
    const readIfOld = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastAsked >= everyMs) made.ask()
    }
    // Looked at more often than it reads, so a tab shown again keeps its own minute.
    const timer = window.setInterval(readIfOld, Math.min(everyMs, 10_000))
    document.addEventListener('visibilitychange', readIfOld)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', readIfOld)
      offStart()
      offFinish()
      made.stop()
      queue.current = null
    }
  }, [everyMs])

  const readAgain = useCallback(() => {
    asked.current = true
    setAsking(true)
    queue.current?.ask()
  }, [])
  return { readAgain, asking }
}
