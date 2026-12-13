/*
 * The size of a form control (docs/08 §6.4, §5.3): 44 px high with 16 px text
 * on every customer page, at every width; in the dashboards 44 px on phones
 * and 36 px with 14 px text from `md`, where the pages are dense work tools
 * (§1.4). `box` sets the height of a single-line field or of the group
 * around one, `text` the size of the text typed in it, and `trigger` both for
 * a `select` trigger, which sets its height under `data-[size=default]`. The
 * React side is `inertia/components/forms/control_size.tsx` (T-UI-057). Tailwind
 * finds these class names because `inertia/css/app.css` sets no `source()`, so
 * it scans `shared/` too.
 */
export type ControlDensity = 'comfortable' | 'compact'

export type ControlSize = { box: string; text: string; trigger: string }

const SIZES: Record<ControlDensity, ControlSize> = {
  comfortable: {
    box: 'h-11',
    // `md:text-base` overrides the `md:text-sm` of the `ui/` fields.
    text: 'text-base md:text-base',
    trigger: 'data-[size=default]:h-11 text-base md:text-base',
  },
  compact: {
    box: 'h-11 md:h-9',
    text: 'text-base md:text-sm',
    trigger: 'data-[size=default]:h-11 md:data-[size=default]:h-9 text-base md:text-sm',
  },
}

export function controlSize(density: ControlDensity): ControlSize {
  return SIZES[density]
}
