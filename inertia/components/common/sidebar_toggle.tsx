import { useEffect, useRef } from 'react'
import { router } from '@inertiajs/react'
import { SidebarTrigger, useSidebar } from '~/components/ui/sidebar'

/*
 * The menu button of both dashboards (docs/08 §2.7, §6.3, §9.1). From `md` it folds and opens the
 * sidebar; below it, it opens the sidebar as a sheet. It says which with `aria-expanded`. The
 * sheet closes when a link is followed or by Back, as the storefront's menu does (`useModalDialog`),
 * and not for a read that the page makes in the background, such as the unread count's. The sheet
 * has no trigger of its own, so the focus comes back here; after a visit to another page the
 * heading takes it (`useHeadingFocus`).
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
    if (wasOpen.current && !openMobile) button.current?.focus()
    wasOpen.current = openMobile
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
