import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { router } from '@inertiajs/react'

/*
 * The state and wiring of a native modal `<dialog>` (the storefront header's
 * menu and search, docs/08 §2.7, §9.1; redesign 2), so no overlay library is in
 * the first JavaScript of a storefront page. The caller always renders
 * `<dialog ref={ref}>` and renders its content only while `open`, so the
 * server HTML holds no copy of it. `show()` sets `open`; an effect then calls
 * `showModal()`, after the content has rendered, so the browser's focus step
 * finds a control inside it. The browser gives Escape, the focus trap, an
 * inert page behind the dialog and the return of focus to the element that
 * was focused before. The hook adds closing by a click on the backdrop (a
 * press and a release that both land outside the dialog's box, so a drag that
 * ends there closes nothing), and by a link followed or a move in history:
 * Inertia's `start` and `navigate` events (a dialog that holds a form making
 * visits of its own, the listing's filter sheet, passes `closeOnVisit: false`
 * and is closed by a move in history only). The dialog's `close` event is
 * where `open` ends, however it closed; when the browser left nothing focused
 * the focus goes to `trigger`. It reads `document` only in effects and
 * handlers (docs/09 §13.8 rule 1).
 */
export function useModalDialog(
  trigger: RefObject<HTMLElement | null>,
  { closeOnVisit = true }: { closeOnVisit?: boolean } = {}
) {
  const ref = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)

  const show = useCallback(() => setOpen(true), [])
  const close = useCallback(() => {
    ref.current?.close()
    setOpen(false)
  }, [])

  useEffect(() => {
    const dialog = ref.current
    if (open && dialog && !dialog.open) dialog.showModal()
  }, [open])

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    // `::backdrop` has no element: a click on it, or on the dialog's own box, targets the dialog.
    const onBackdrop = (event: MouseEvent) => {
      if (event.target !== dialog) return false
      const box = dialog.getBoundingClientRect()
      return (
        event.clientX < box.left ||
        event.clientX > box.right ||
        event.clientY < box.top ||
        event.clientY > box.bottom
      )
    }
    let pressedOnBackdrop = false
    const onPointerDown = (event: PointerEvent) => {
      pressedOnBackdrop = onBackdrop(event)
    }
    const onClick = (event: MouseEvent) => {
      if (pressedOnBackdrop && onBackdrop(event)) close()
      pressedOnBackdrop = false
    }
    const onClosed = () => {
      setOpen(false)
      // The browser returns focus itself; this is for one that did not.
      const active = document.activeElement
      if (!active || active === document.body) trigger.current?.focus()
    }
    dialog.addEventListener('pointerdown', onPointerDown)
    dialog.addEventListener('click', onClick)
    dialog.addEventListener('close', onClosed)
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown)
      dialog.removeEventListener('click', onClick)
      dialog.removeEventListener('close', onClosed)
    }
  }, [close, trigger])

  // A followed link, or Back and Forward, leaves the dialog behind on the next page. On a
  // history visit Inertia swaps the page before `navigate`, so `popstate` closes the dialog
  // first and the new page's heading can take focus (08 §9.1). A background visit, such as the
  // read of `chat` after a chat window, leaves the page where it is and closes nothing.
  useEffect(() => {
    if (!open) return
    const offs = closeOnVisit
      ? [
          router.on('start', (event) => {
            if (!event.detail.visit.async) close()
          }),
          router.on('navigate', close),
        ]
      : []
    window.addEventListener('popstate', close)
    return () => {
      for (const off of offs) off()
      window.removeEventListener('popstate', close)
    }
  }, [open, close, closeOnVisit])

  return { ref, open, show, close }
}
