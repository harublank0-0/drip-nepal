import { useEffect, useRef } from 'react'
import { router } from '@inertiajs/react'
import { SidebarTrigger, useSidebar } from '~/components/ui/sidebar'

/*
 * The menu button of both dashboards (docs/08 §2.7, §6.3, §9.1). From `md` it folds and opens the
 * sidebar; below it, it opens the sidebar as a sheet. It says which with `aria-expanded`. The
 * sheet closes when a link is followed or by Back, as the storefront's menu does (`useModalDialog`),
 * and not for a read that the page makes in the background, such as the unread count's. The sheet
 * has no trigger of its own, so the focus comes back here; after a visit to another page the
 * heading takes it (`useHeadingFocus`). The page stays hidden from screen readers until the sheet
 * has slid away, so the focus is given then, and a heading that took it before takes it again:
 * a focus inside a hidden page may not be read out.
 */
export function SidebarToggle({ label }: { label: string }) {
  const { isMobile, open, openMobile, setOpenMobile } = useSidebar()
  const button = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(false)

  useEffect(() => {
    if (!openMobile) return
    const close = () => setOpenMobile(false)
    const stop = router.on('start', (event) => {
      if (!event.detail.visit.async) close()
    })
    window.addEventListener('popstate', close)
    return () => {
      stop()
      window.removeEventListener('popstate', close)
    }
  }, [openMobile, setOpenMobile])

  useEffect(() => {
    const closed = wasOpen.current && !openMobile
    wasOpen.current = openMobile
    if (!closed) return
    let frame = 0
    const giveFocus = () => {
      if (button.current?.closest('[aria-hidden="true"]')) {
        frame = requestAnimationFrame(giveFocus)
        return
      }
      const active = document.activeElement
      if (active instanceof HTMLElement && active !== document.body) {
        active.blur()
        active.focus()
      } else button.current?.focus()
    }
    frame = requestAnimationFrame(giveFocus)
    return () => cancelAnimationFrame(frame)
  }, [openMobile])

  return (
    <SidebarTrigger
      ref={button}
      className="size-11 shrink-0 md:size-8"
      aria-label={label}
      aria-expanded={isMobile ? openMobile : open}
    />
  )
}
