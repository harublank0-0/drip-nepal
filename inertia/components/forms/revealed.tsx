import { useEffect, useRef, type ReactNode } from 'react'

/*
 * A form's result messages (saved, refused, offline), scrolled into view when
 * one appears. A dashboard form's save row is stuck to the bottom of the pane
 * (`SAVE_BAR`), so the messages above its natural place can be off screen when
 * the save is pressed; the pane's `scroll-padding-bottom` keeps them clear of
 * the row. `shown` is the current result, and nothing scrolls while it is empty.
 */
export function Revealed({ shown, children }: { shown: unknown; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (shown) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [shown])
  return (
    <div ref={ref} className="space-y-4 empty:hidden">
      {children}
    </div>
  )
}
