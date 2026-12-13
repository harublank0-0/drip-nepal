import { Link } from '@adonisjs/inertia/react'
import { navigationEntry } from '@shared/catalog/navigation'
import { t } from '~/lib/i18n'

/*
 * The home page's hero (docs/08 §6.2 Home, §10.4; redesign 2): the two audience
 * panels, men and women, each one link to the audience page, drawn under the
 * storefront header (§2.7). Each shows a fixed campaign photo from
 * `public/images/hero/` (credits in THIRD_PARTY_NOTICES.md), dark and in studio
 * light, not a product. The link's name is its call to action ("Shop men"); the
 * photo is decoration (`alt=""`) and the word is display type, `aria-hidden`.
 *
 * - Layout: stacked on a phone; side by side from `md`, the window less the
 *   notice bar high. They run to the window's edges: the section undoes the
 *   layout's gutters and the `main` padding above it. Each photo's focus keeps
 *   the face clear of the header above and the word below.
 * - Where a pointer hovers from `md` (`app.css`, `data-hero*`), the photos are
 *   black and white and the call to action hidden; the panel pointed at or
 *   focused widens, turns to colour and shows it. Without hover they are in
 *   colour with the call to action shown.
 * - The men's photo is the page's LCP element, so it alone has high priority;
 *   the women's is eager, since it shows beside it from `md`. `sizes` allows
 *   for the widened panel.
 * - The darkened lower half holds the white word and button readable (SC 1.4.3).
 * - A keyboard focus draws a two-tone frame inside the panel (white, with a
 *   black outline around it), because a single colour would vanish on a
 *   light or a dark photo (docs/08 §9.1).
 */
const WIDTHS = [480, 800, 1200, 1600]
const PANELS = [
  { audience: 'men', href: '/men', focus: 'object-[center_15%]' },
  { audience: 'women', href: '/women', focus: 'object-[center_20%]' },
] as const

const photo = (audience: string, width: number) => `/images/hero/${audience}-${width}.webp`

export function HomeHero() {
  const calls = { men: t('storefront.home.shop_men'), women: t('storefront.home.shop_women') }
  return (
    <section
      aria-label={t('storefront.home.hero_label')}
      data-hero
      className="-mx-4 -mt-2 flex flex-col md:-mx-6 md:flex-row lg:-mx-8"
    >
      {PANELS.map((panel, index) => (
        <Link
          key={panel.href}
          href={panel.href}
          data-hero-panel
          className="bg-inverse text-inverse-foreground group relative flex h-[75svh] min-h-[min(28rem,100svh)] flex-col items-center justify-end overflow-hidden px-4 pb-[9svh] outline-hidden md:h-[calc(100svh-2.25rem)] md:min-h-0 md:flex-1"
        >
          <img
            data-hero-photo
            src={photo(panel.audience, 1200)}
            srcSet={WIDTHS.map((width) => `${photo(panel.audience, width)} ${width}w`).join(', ')}
            sizes="(min-width: 768px) 63vw, 100vw"
            alt=""
            loading="eager"
            fetchPriority={index === 0 ? 'high' : undefined}
            decoding="async"
            className={`absolute inset-0 size-full object-cover ${panel.focus}`}
          />
          <span
            aria-hidden="true"
            className="from-inverse/80 via-inverse/45 absolute inset-x-0 bottom-0 h-1/2 bg-linear-to-t to-transparent"
          />
          <span
            aria-hidden="true"
            className="text-hero font-display relative block overflow-hidden pt-[0.04em] pb-[0.08em] font-bold uppercase"
          >
            <span
              className={
                index === 0
                  ? 'animate-hero-rise block'
                  : 'animate-hero-rise block [animation-delay:80ms] motion-reduce:[animation-delay:0ms]'
              }
            >
              {navigationEntry(panel.href)?.title}
            </span>
          </span>
          <span
            data-hero-cta
            className="border-inverse-foreground relative mt-4 border px-8 py-3 text-xs font-semibold tracking-[0.14em] uppercase"
          >
            {calls[panel.audience]}
          </span>
          <span
            aria-hidden="true"
            className="border-inverse-foreground outline-inverse pointer-events-none absolute inset-3 hidden border-2 outline-2 group-focus-visible:block"
          />
        </Link>
      ))}
    </section>
  )
}
