import { useId, useState, type ReactNode } from 'react'
import { SlidersHorizontalIcon } from 'lucide-react'
import { Button } from '~/components/ui/button'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'

/*
 * A dashboard list's filters on a phone (docs/08 §6.3; redesign 2, the forms
 * 4a): behind a "Filters" button that names how many apply, so the list starts
 * near the top; from `md` they are always shown. The button is a disclosure
 * (`aria-expanded`), not a dialog, so the filters are one set of controls at
 * every width and keep what was typed; a filter's visit keeps the page's state,
 * so the panel stays open while the seller chooses.
 */
export function PhoneFilters({ count, children }: { count: number; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <div className="space-y-4">
      <Button
        type="button"
        variant="outline"
        className="h-11 w-full md:hidden"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((shown) => !shown)}
      >
        <SlidersHorizontalIcon aria-hidden="true" />
        {t('seller.filters.toggle', { count })}
      </Button>
      <div id={id} className={cn(!open && 'max-md:hidden')}>
        {children}
      </div>
    </div>
  )
}
