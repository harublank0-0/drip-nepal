import { Link } from '@adonisjs/inertia/react'
import { navigationEntry } from '@shared/catalog/navigation'
import { t } from '~/lib/i18n'

export type HeroPanelData = {
  href: string
  image: { src: string; srcset: string } | null
}

export type HeroData = { men: HeroPanelData; women: HeroPanelData }

/*
 * The home page's hero (docs/08 §6.2 Home, §10.4; redesign 2, home): the two
 * audience panels, men and women, each one link to the audience page. The
 * link's name is its call to action ("Shop men"); the photo is decoration
 * (`alt=""`) and the giant word is display type, `aria-hidden`, not a
 * heading. The photo is the newest listing of the audience, or, without one,
 * the panel is the black of the page's inverse ink with the same word.
 *
 * - Layout: the panels are stacked on a phone, side by side from `md`, each
 *   4:5; from `lg` they take a fixed height, the window less the notice bar
 *   and the header, at most 56 rem. They run to the window's edges: the
 *   section undoes the layout's gutters and the `main` padding above it.
 * - The men's photo is the page's LCP element, so it alone has high priority;
 *   the women's is eager, since it shows beside it from `md`, and below it on
 *   a phone. `sizes` is 60 % of the window from `lg` (a tall panel crops a
 *   4:5 photo wider than its half), half from `md`, all of it below.
 * - The lower two thirds of a photo darken (75 % black at the foot, 55 % at
 *   65 % of the gradient's height, above the word's top even on a short laptop
 *   window, where the word reaches higher) so the white
 *   word holds 3:1 and the call to action 4.5:1 on a light studio photo
 *   (SC 1.4.3).
 * - Motion is CSS only: the words rise from a clip once on load (the
 *   women's 80 ms later), and where a pointer hovers (`app.css`,
 *   `data-hero*`) the hero dims and the panel under it grows. The
 *   reduced-motion rule of `app.css` ends both at once.
 * - A keyboard focus draws a two-tone frame inside the panel (white, with a
 *   black outline around it), because a single colour would vanish on a
 *   light or a dark photo (docs/08 §9.1).
 */
export function HomeHero({ hero }: { hero: HeroData }) {
  return (
    <section
      aria-label={t('storefront.home.hero_label')}
      data-hero
      className="-mx-4 -mt-2 grid md:-mx-6 md:grid-cols-2 lg:-mx-8"
    >
      <HeroPanel panel={hero.men} cta={t('storefront.home.shop_men')} lcp />
      <HeroPanel panel={hero.women} cta={t('storefront.home.shop_women')} late />
    </section>
  )
}

function HeroPanel({
  panel,
  cta,
  lcp = false,
  late = false,
}: {
  panel: HeroPanelData
  cta: string
  // The page's LCP element: high priority.
  lcp?: boolean
  // The word's reveal starts 80 ms after the first's.
  late?: boolean
}) {
  const word = navigationEntry(panel.href)?.title ?? ''
  return (
    <Link
      href={panel.href}
      data-hero-panel
      className="group bg-inverse text-inverse-foreground relative flex aspect-[4/5] flex-col justify-end overflow-hidden p-4 outline-hidden md:p-6 lg:aspect-auto lg:h-[min(calc(100svh-var(--header-h)-2.25rem),56rem)] lg:min-h-[28rem] lg:p-8"
    >
      {panel.image ? (
        <>
          <img
            data-hero-photo
            src={panel.image.src}
            srcSet={panel.image.srcset}
            sizes="(min-width: 1024px) 60vw, (min-width: 768px) 50vw, 100vw"
            alt=""
            loading="eager"
            fetchPriority={lcp ? 'high' : undefined}
            decoding="async"
            className="absolute inset-0 size-full object-cover"
          />
          <span
            aria-hidden="true"
            className="from-inverse/75 via-inverse/55 absolute inset-x-0 bottom-0 h-2/3 bg-linear-to-t via-65% to-transparent"
          />
        </>
      ) : null}
      <span
        aria-hidden="true"
        className="text-hero font-display relative -mt-[0.04em] -mb-[0.08em] block overflow-hidden pt-[0.04em] pb-[0.08em] font-semibold uppercase"
      >
        <span
          className={
            late
              ? 'animate-hero-rise block [animation-delay:80ms] motion-reduce:[animation-delay:0ms]'
              : 'animate-hero-rise block'
          }
        >
          {word}
        </span>
      </span>
      <span className="relative mt-3 text-base font-semibold underline underline-offset-[5px]">
        {cta}
      </span>
      <span
        aria-hidden="true"
        className="border-inverse-foreground outline-inverse pointer-events-none absolute inset-3 hidden border-2 outline-2 group-focus-visible:block"
      />
    </Link>
  )
}
