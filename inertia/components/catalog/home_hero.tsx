import { Link } from '@adonisjs/inertia/react'
import { ArrowRightIcon } from 'lucide-react'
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
 * - Layout: side by side at every width, so on a phone both choices and the
 *   top of the page below fit one screen; from `md` the window less the notice
 *   bar high. They run to the window's edges: the section undoes the
 *   layout's gutters and the `main` padding above it. Each photo's focus keeps
 *   the face clear of the header above and the word below.
 * - The photos are in colour and the calls to action always shown. Where a
 *   pointer hovers from `md` (`app.css`, `data-hero*`), the panel pointed at or
 *   focused widens a little and its photo brightens.
 * - The men's photo is the page's LCP element, so it alone has high priority;
 *   the women's is eager, since it shows beside it. `sizes` allows for the
 *   widened panel, and on a phone for a photo scaled to the panel's height.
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
      className="-mx-4 -mt-2 flex md:-mx-6 lg:-mx-8"
    >
      {PANELS.map((panel, index) => (
        <Link
          key={panel.href}
          href={panel.href}
          data-hero-panel
          className="bg-inverse text-inverse-foreground group relative flex h-[74svh] max-h-[44rem] min-h-[min(26rem,100svh)] min-w-0 flex-1 flex-col items-center justify-end overflow-hidden px-2 pb-8 outline-hidden md:h-[calc(100svh-2.25rem)] md:max-h-[60rem] md:pb-[8svh]"
        >
          <img
            data-hero-photo
            src={photo(panel.audience, 1200)}
            srcSet={WIDTHS.map((width) => `${photo(panel.audience, width)} ${width}w`).join(', ')}
            sizes="(min-width: 768px) 63vw, 50vh"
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
            className="text-hero font-brand relative block overflow-hidden pt-[0.04em] pb-[0.08em] font-bold uppercase"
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
            className="bg-inverse-foreground text-inverse relative mt-4 inline-flex min-h-11 items-center gap-2 rounded-full px-5 text-sm font-semibold whitespace-nowrap md:mt-5 md:px-7"
          >
            {calls[panel.audience]}
            <ArrowRightIcon aria-hidden="true" className="hidden size-4 sm:block" />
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
