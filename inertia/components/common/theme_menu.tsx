import { useEffect, useId, useRef, type ReactNode } from 'react'
import { router } from '@inertiajs/react'
import { MonitorIcon, MoonIcon, SunIcon } from 'lucide-react'
import { THEMES, type Theme } from '@shared/ui/theme'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'
import { useTheme } from '~/components/providers/theme_provider'

/*
 * The theme control (docs/08 §1.2; redesign 2): light, dark or the device's
 * own setting, the three values of the `dn_theme` cookie. The choice is the
 * stored one, known to the server, so the server HTML already marks it and
 * nothing changes on hydration. `ThemeChoice` is a native radio group (arrow
 * keys move and choose, each value named in words and drawn with its icon);
 * `ThemeMenu` puts it under an icon button, a native `<details>` that Escape,
 * a press outside, focus leaving it or a visit closes, as the header's
 * category menus are (§2.7), but not a choice: the arrow keys choose as they
 * move. Choosing writes the cookie and changes the page at once
 * (`ThemeProvider`).
 */
// Read at render, once the catalogs have loaded; literal keys, so T-UI-034 sees them.
const label = (theme: Theme) =>
  theme === 'dark'
    ? t('common.theme.dark')
    : theme === 'system'
      ? t('common.theme.system')
      : t('common.theme.light')

const ICONS: Record<Theme, ReactNode> = {
  light: <SunIcon aria-hidden="true" className="size-4" />,
  dark: <MoonIcon aria-hidden="true" className="size-4" />,
  system: <MonitorIcon aria-hidden="true" className="size-4" />,
}

export function ThemeChoice({
  layout = 'row',
  onChosen,
  className,
}: {
  // A row of three boxes (the phone menu) or a list (the header's menu).
  layout?: 'row' | 'column'
  onChosen?: () => void
  className?: string
}) {
  const { theme, setTheme } = useTheme()
  const name = useId()
  return (
    <fieldset className={className}>
      <legend className="mb-2 text-sm font-medium">{t('common.theme.label')}</legend>
      <div className={layout === 'row' ? 'grid grid-cols-3 gap-1.5' : 'flex flex-col gap-1'}>
        {THEMES.map((value) => (
          // `relative`: the hidden radio is placed against its label (a scrolling sheet, note 141).
          <label key={value} className="relative block cursor-pointer">
            <input
              type="radio"
              name={name}
              value={value}
              checked={theme === value}
              // No restored state: on Back or a reload the browser would put back an older choice
              // over the server's (as `VariantPicker` does).
              autoComplete="off"
              onChange={() => {
                setTheme(value)
                onChosen?.()
              }}
              className="peer sr-only"
            />
            <span
              className={cn(
                'hover:border-foreground peer-checked:border-primary peer-checked:bg-primary peer-checked:text-primary-foreground peer-focus-visible:outline-ring forced-colors:peer-checked:bg-[Highlight] forced-colors:peer-checked:text-[HighlightText] forced-colors:peer-checked:forced-color-adjust-none forced-colors:peer-focus-visible:outline-[CanvasText] flex min-h-11 items-center gap-2 border px-3 text-sm peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 lg:min-h-9',
                layout === 'row' ? 'justify-center' : 'justify-start'
              )}
            >
              {ICONS[value]}
              {label(value)}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

export function ThemeMenu({ className }: { className?: string }) {
  const { theme } = useTheme()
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

  return (
    <details ref={menu} className={cn('relative', className)}>
      <summary className="hover:bg-muted over-hero:hover:bg-white/15 over-hero:focus-visible:ring-white focus-visible:ring-ring/50 inline-flex size-11 cursor-pointer list-none items-center justify-center rounded-sm outline-none focus-visible:ring-3 forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-[CanvasText] forced-colors:focus-visible:outline-solid lg:size-10 [&::-webkit-details-marker]:hidden">
        {ICONS[theme]}
        <span className="sr-only">{t('common.theme.current', { choice: label(theme) })}</span>
      </summary>
      <div className="bg-popover text-popover-foreground absolute end-0 top-full z-50 mt-2 w-48 border p-3 shadow-sm">
        {/* It stays open on a choice: arrow keys choose as they move, and the page shows each at once. */}
        <ThemeChoice layout="column" />
      </div>
    </details>
  )
}
