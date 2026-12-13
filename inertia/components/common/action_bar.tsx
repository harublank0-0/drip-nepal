import { useEffect, useRef, useState, type RefObject } from 'react'
import { useBottomBarHeight } from '~/hooks/use_bottom_bar_height'
import { LOOK_DISABLED } from '~/lib/forms'
import { Button } from '~/components/ui/button'
import { cn } from '~/lib/utils'

/*
 * The phone's bottom bar of the cart and the checkout (docs/08 §6.2; redesign
 * 2, the forms 3b; T-UI-060): the amount and the page's primary action, below
 * `lg`. It stands in for the button marked `data-primary-action` inside
 * `scope`, and only while that button is out of view, so there are never two
 * visible ones. It has no logic of its own: it shows that button's label, and a
 * press presses that button, so its checks, its one-at-a-time guard and where
 * it moves focus are the page's. While the button is `aria-disabled` a press
 * brings it into view and focuses it, beside the reason it is not available. It
 * is not in the server HTML. `scope` must not contain the bar.
 */
type Mirrored = { label: string; disabled: boolean }

export function ActionBar({
  scope,
  amount,
}: {
  scope: RefObject<HTMLElement | null>
  amount: string
}) {
  const target = useRef<HTMLElement | null>(null)
  const [mirrored, setMirrored] = useState<Mirrored | null>(null)
  const [inView, setInView] = useState<boolean | null>(null)

  useEffect(() => {
    const root = scope.current
    if (!root || typeof IntersectionObserver === 'undefined') return
    const seen = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting))
    const follow = () => {
      const found = root.querySelector<HTMLElement>('[data-primary-action]')
      if (found !== target.current) {
        seen.disconnect()
        target.current = found
        setInView(null)
        if (found) seen.observe(found)
      }
      const next = found
        ? {
            label: (found.textContent ?? '').trim(),
            disabled: found.getAttribute('aria-disabled') === 'true',
          }
        : null
      setMirrored((held) =>
        held?.label === next?.label && held?.disabled === next?.disabled ? held : next
      )
    }
    follow()
    const changes = new MutationObserver(follow)
    changes.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['aria-disabled'],
    })
    return () => {
      changes.disconnect()
      seen.disconnect()
      target.current = null
    }
  }, [scope])

  const shown = mirrored !== null && inView === false
  const bar = useRef<HTMLDivElement>(null)
  useBottomBarHeight(bar, shown)

  if (!shown) return null

  function press() {
    const button = target.current
    if (!button) return
    if (mirrored?.disabled) {
      button.scrollIntoView({ block: 'center' })
      button.focus({ preventScroll: true })
      return
    }
    button.click()
  }

  return (
    <div
      ref={bar}
      data-action-bar
      className="bottom-bar-safe bg-background fixed inset-x-0 bottom-0 z-30 border-t shadow-xs lg:hidden"
    >
      <div className="mx-auto flex max-w-2xl items-center justify-between gap-3 px-4 py-3">
        {/* The button's own words may already name the amount ("Place order, Rs 100"). */}
        {mirrored.label.includes(amount) ? null : (
          <p className="text-base font-semibold tabular-nums">{amount}</p>
        )}
        <Button
          type="button"
          size="lg"
          aria-disabled={mirrored.disabled || undefined}
          className={cn(
            LOOK_DISABLED,
            'h-12 min-w-0 flex-1 text-base whitespace-normal',
            !mirrored.label.includes(amount) && 'flex-none px-8'
          )}
          onClick={press}
        >
          {mirrored.label}
        </Button>
      </div>
    </div>
  )
}
