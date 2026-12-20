import { useEffect, useRef } from 'react'
import { router } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { ChevronDownIcon } from 'lucide-react'
import { NAVIGATION, type NavigationEntry } from '@shared/catalog/navigation'
import { t } from '~/lib/i18n'

/*
 * The desktop main navigation of the storefront header (docs/08 §2.7; redesign
 * 2): per audience the page's link, then a native `<details>` disclosure whose
 * summary is a small chevron button and whose panel lists the entries from
 * `shared/catalog/navigation.ts`. A disclosure, not an ARIA menu: the entries
 * are plain links in the server HTML, so they work before hydration and a
 * crawler reads them, and `<summary>` carries the expanded state natively. The
 * `name` attribute makes the browsers that support it keep one open at a time;
 * an effect does the same for the rest, and closes an open menu on Escape (focus
 * returns to its chevron when it was inside), when focus leaves it, on a press
 * outside it and when a visit starts. It
 * reads `document` only inside the effect (docs/09 §13.8 rule 1).
 */
export type Audience = { page: NavigationEntry; entries: NavigationEntry[] }

export const AUDIENCES: Audience[] = NAVIGATION.filter((entry) => entry.categorySlug === null).map(
  (page) => ({
    page,
    entries: NAVIGATION.filter(
      (entry) => entry.audience === page.audience && entry.categorySlug !== null
    ),
  })
)

export type CurrentPage = (path: string) => 'page' | undefined

const FOCUS = 'outline-none focus-visible:ring-3 focus-visible:ring-ring/50'

export function CategoryMenu({ current }: { current: CurrentPage }) {
  const nav = useRef<HTMLElement>(null)

  useEffect(() => {
    const root = nav.current
    if (!root) return
    const openMenus = () => [...root.querySelectorAll<HTMLDetailsElement>('details[open]')]
    const closeOthers = (keep?: Element | null) => {
      for (const menu of openMenus()) if (menu !== keep) menu.open = false
    }
    // Escape closes every open menu; focus goes back to a chevron only from inside its menu.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      for (const menu of openMenus()) {
        const inside = menu.contains(document.activeElement)
        menu.open = false
        if (inside) menu.querySelector('summary')?.focus()
      }
    }
    // Focus that leaves an open menu closes it, so the panel never covers what focus moved to (SC 2.4.11).
    const onFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget instanceof Node ? event.relatedTarget : null
      for (const menu of openMenus()) if (next && !menu.contains(next)) menu.open = false
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null
      for (const menu of openMenus()) if (!target || !menu.contains(target)) menu.open = false
    }
    // `toggle` does not bubble; the capture phase sees it from every menu.
    const onToggle = (event: Event) => {
      if (event.target instanceof HTMLDetailsElement && event.target.open) closeOthers(event.target)
    }
    const closeAll = () => closeOthers()
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown)
    root.addEventListener('focusout', onFocusOut)
    root.addEventListener('toggle', onToggle, true)
    // A background visit (the read of `chat` after a chat window) leaves the page, and the menu, alone.
    const offs = [
      router.on('start', (event) => {
        if (!event.detail.visit.async) closeAll()
      }),
      router.on('navigate', closeAll),
    ]
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown)
      root.removeEventListener('focusout', onFocusOut)
      root.removeEventListener('toggle', onToggle, true)
      for (const off of offs) off()
    }
  }, [])

  return (
    <nav
      ref={nav}
      aria-label={t('storefront.header.main_nav')}
      className="hidden items-center gap-1 lg:flex"
    >
      {AUDIENCES.map(({ page, entries }) => (
        <div key={page.path} className="flex items-center">
          <Link
            href={page.path}
            aria-current={current(page.path)}
            className={`rounded-sm px-2 py-1.5 text-sm font-medium underline-offset-4 hover:underline aria-[current=page]:underline over-hero:focus-visible:ring-white ${FOCUS}`}
          >
            {page.label}
          </Link>
          <details name="header-categories" className="group relative">
            <summary
              className={`hover:bg-muted over-hero:hover:bg-white/15 over-hero:focus-visible:ring-white flex size-8 cursor-pointer list-none items-center justify-center rounded-sm select-none [&::-webkit-details-marker]:hidden ${FOCUS}`}
            >
              <ChevronDownIcon
                aria-hidden="true"
                className="size-4 transition-transform group-open:rotate-180"
              />
              <span className="sr-only">
                {t('storefront.header.categories_of', { audience: page.label })}
              </span>
            </summary>
            <ul className="bg-popover text-popover-foreground absolute top-full left-0 z-40 mt-2 w-56 border p-1">
              {entries.map((entry) => (
                <li key={entry.path}>
                  <Link
                    href={entry.path}
                    aria-current={current(entry.path)}
                    className={`hover:bg-muted aria-[current=page]:bg-muted block rounded-sm px-2 py-1.5 text-sm ${FOCUS}`}
                  >
                    {entry.label}
                  </Link>
                </li>
              ))}
            </ul>
          </details>
        </div>
      ))}
    </nav>
  )
}
