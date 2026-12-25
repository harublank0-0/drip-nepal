import { createContext, useContext, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useNarrowScreen } from '~/hooks/use_narrow_screen'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'
import { Button } from '~/components/ui/button'

/*
 * The buttons of the order page (docs/08 §2.5 orders row, §4.3 `OrderActionBar`). At most one is
 * the main one (`mainOrderAction`, shared/ui/shop_order_actions.ts): it alone is filled, and on a
 * phone it stands in a bar at the bottom of the page, in reach of a thumb, while the others stay
 * with the part of the order they belong to. It is one button in either place, so its dialog and
 * the focus that returns to it are the same.
 */
const Bar = createContext<HTMLElement | null>(null)

export function OrderActionBar({ shown, children }: { shown: boolean; children: ReactNode }) {
  const [bar, setBar] = useState<HTMLElement | null>(null)
  const narrow = useNarrowScreen()
  return (
    <Bar value={bar}>
      {children}
      {shown && narrow && (
        // Sticks to the end of the page's own scrolling pane, over its padding: a sticky box stops at
        // the padding, so `-bottom-4` takes it to the edge and `-mb-4` keeps it there at the end.
        <div
          ref={setBar}
          role="group"
          aria-label={t('seller.order.next_step_bar')}
          className="bg-card sticky -bottom-4 z-20 -mx-4 mt-4 -mb-4 border-t p-3"
        />
      )}
    </Bar>
  )
}

export function OrderActionButton({
  main,
  onPress,
  children,
}: {
  main: boolean
  onPress: (button: HTMLElement) => void
  children: ReactNode
}) {
  const bar = useContext(Bar)
  const inBar = main && bar !== null
  const button = (
    <Button
      type="button"
      variant={main ? 'default' : 'outline'}
      className={cn('h-11 text-base md:h-9 md:text-sm', inBar && 'w-full')}
      onClick={(event) => onPress(event.currentTarget)}
    >
      {children}
    </Button>
  )
  return inBar ? createPortal(button, bar) : button
}
