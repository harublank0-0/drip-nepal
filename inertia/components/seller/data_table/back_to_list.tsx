import { useState, type MouseEvent, type ReactNode } from 'react'
import { Link } from '@adonisjs/inertia/react'
import { ArrowLeftIcon } from 'lucide-react'
import { listPlaces } from '~/lib/list_places'

/*
 * The link at the top of a row's page back to its list (docs/08 §4.3, §7.2): the list as it was
 * left, with its filters and its page. Opened from the list, the press is the browser's Back, which
 * keeps the place on the page too; a press for a new tab, or a list that is not the page before,
 * takes the address.
 */
export function BackToList({ path, children }: { path: string; children: ReactNode }) {
  const [{ address, isStepBack }] = useState(() => listPlaces.wayBack(path))

  function onClick(event: MouseEvent) {
    const plain = event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey
    if (!isStepBack || !plain || event.altKey) return
    event.preventDefault()
    window.history.back()
  }

  return (
    <Link
      href={address}
      onClick={onClick}
      className="text-link inline-flex min-h-11 items-center gap-1.5 text-sm underline underline-offset-4 md:min-h-6"
    >
      <ArrowLeftIcon aria-hidden="true" className="size-4" />
      {children}
    </Link>
  )
}
