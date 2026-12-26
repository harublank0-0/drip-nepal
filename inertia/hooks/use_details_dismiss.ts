import { useEffect, useRef } from 'react'
import { router } from '@inertiajs/react'

/*
 * Closes a header's `<details>` menu (docs/08 §2.7) on Escape, a press
 * outside, focus leaving it or a visit. For the component that renders the
 * `<details>`: the listeners are set when it mounts.
 */
export function useDetailsDismiss() {
  const menu = useRef<HTMLDetailsElement>(null)

  useEffect(() => {
    const details = menu.current
    if (!details) return
    const close = (refocus: boolean) => {
      if (!details.open) return
      details.open = false
      if (refocus) details.querySelector('summary')?.focus()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close(details.contains(document.activeElement))
    }
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || !details.contains(event.target)) close(false)
    }
    // Focus that leaves the open menu closes it, so the panel never covers what focus moved to.
    // Focus that moves to an element holding the menu has not left it: a press on the panel's
    // text moves focus to the nearest focusable ancestor (a dashboard's `main`, `tabIndex={-1}`),
    // and closing the menu under that press crashed the page in Chromium.
    const onFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget instanceof Node ? event.relatedTarget : null
      if (next && !details.contains(next) && !next.contains(details)) close(false)
    }
    const onVisit = () => close(false)
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown)
    details.addEventListener('focusout', onFocusOut)
    // A background visit (the read of `chat` after a chat window) leaves the page, and the menu, alone.
    const offs = [
      router.on('start', (event) => {
        if (!event.detail.visit.async) onVisit()
      }),
      router.on('navigate', onVisit),
    ]
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown)
      details.removeEventListener('focusout', onFocusOut)
      for (const off of offs) off()
    }
  }, [])

  return menu
}
