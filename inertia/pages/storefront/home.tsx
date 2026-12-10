import { Head } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import type { InertiaProps } from '~/types'
import { homeCardPlacement } from '@shared/ui/home_grid'
import { urlFor } from '~/client'
import { t } from '~/lib/i18n'
import { Button } from '~/components/ui/button'
import { PageSeo } from '~/components/seo/page_seo'
import { SocialMeta } from '~/components/seo/social_meta'
import { ProductCard, type ListingCard } from '~/components/catalog/product_card'
import { HomeHero, type HeroData } from '~/components/catalog/home_hero'

/*
 * `/`, the storefront home (docs/08 §2.2, §3.1 "Home", §6.2; R1-S part
 * 3d-iii-b-2; redesign 2, home): entry and discovery, in the display face
 * (`font-display`) and the page's black, white and crimson. Top to bottom:
 * the page's `h1` (screen readers only: the hero's giant words are display
 * type, not headings); the hero, two full-bleed photo panels, men and women
 * (`HomeHero`, with its motion and its sizes); a strip of three facts about
 * buying here; the newest listed products on the 4:5 plate; the top-level
 * categories as an index in big type; and a full-bleed black band, "How
 * buying works", three numbered steps. With few products the rows collapse:
 * without any new arrival, or without any category, that section is left out
 * rather than showing a gap, and a panel without a photo is black. Staff whose
 * role may open the admin pages get a link to them (`admin_link`, decided by
 * the server). Featured shops wait for other vendors.
 *
 * The hero's photos are the newest listing of each audience, and the new
 * arrivals leave those (at most two) out, so no product shows twice. The
 * new arrivals are at most eight, in two columns on a phone and four from
 * `lg`, so every row is full; with three columns between `sm` and `lg` the
 * last two are hidden by the CSS, not left as a short row. The men's hero
 * photo is the page's LCP element (08 §10.4), so no card is high priority
 * and every card loads lazily.
 */
// The cards' displayed width in the home grid, which has no sidebar (08 §10.4):
// the grid classes below, the page gutters of the layout (16, 24, 32 px) and
// `max-w-7xl` (1280 px from 1344 px up).
const HOME_CARD_SIZES =
  '(min-width: 1344px) 302px, (min-width: 1024px) calc((100vw - 136px) / 4), (min-width: 768px) calc((100vw - 96px) / 3), (min-width: 640px) calc((100vw - 64px) / 3), calc((100vw - 44px) / 2)'
// A section's heading in the display face; the hero's `h1` is the page's.
const SECTION_HEADING = 'font-display text-4xl leading-none font-semibold md:text-5xl'
type Props = InertiaProps<{
  admin_link: boolean
  hero: HeroData
  new_arrivals: ListingCard[]
  categories: { slug: string; name: string }[]
  seo: { canonical: string }
}>

export default function Home({ admin_link, hero, new_arrivals, categories, seo }: Props) {
  const facts = [
    { title: t('storefront.home.fact_pay'), body: t('storefront.home.fact_pay_body') },
    { title: t('storefront.home.fact_delivery'), body: t('storefront.home.fact_delivery_body') },
    { title: t('storefront.home.fact_track'), body: t('storefront.home.fact_track_body') },
  ]
  const steps = [
    { title: t('storefront.home.step_order'), body: t('storefront.home.step_order_body') },
    { title: t('storefront.home.step_confirm'), body: t('storefront.home.step_confirm_body') },
    { title: t('storefront.home.step_pay'), body: t('storefront.home.step_pay_body') },
  ]
  return (
    <>
      <Head title={t('storefront.home.title')} />
      <SocialMeta title={t('storefront.home.title')} description={t('storefront.home.body')} />
      <PageSeo canonical={seo.canonical} noindex={false} />
      <h1 tabIndex={-1} className="sr-only outline-none">
        {t('storefront.home.title')}
      </h1>
      <HomeHero hero={hero} />
      <div className="-mx-4 border-b px-4 md:-mx-6 md:px-6 lg:-mx-8 lg:px-8">
        <ul className="mx-auto grid max-w-7xl text-sm sm:grid-cols-3">
          {facts.map((fact) => (
            <li
              key={fact.title}
              className="border-b py-3 last:border-b-0 sm:border-b-0 sm:border-l sm:px-6 sm:py-5 sm:first:border-l-0 sm:first:pl-0 sm:last:pr-0"
            >
              <p className="font-semibold">{fact.title}</p>
              <p className="text-muted-foreground">{fact.body}</p>
            </li>
          ))}
        </ul>
      </div>
      {admin_link ? (
        <div className="mx-auto max-w-7xl pt-6">
          <Button asChild variant="outline" size="sm">
            <a href={urlFor('admin.logistics')}>{t('storefront.home.admin')}</a>
          </Button>
        </div>
      ) : null}
      {new_arrivals.length > 0 || categories.length > 0 ? (
        <div className="mx-auto flex max-w-7xl flex-col gap-14 py-14 md:gap-20 md:py-20">
          {new_arrivals.length > 0 ? (
            <section aria-labelledby="home-new-arrivals" className="flex flex-col gap-6 md:gap-8">
              <h2 id="home-new-arrivals" className={SECTION_HEADING}>
                {t('storefront.home.new_arrivals')}
              </h2>
              <ul className="grid grid-cols-2 gap-x-3 gap-y-8 sm:grid-cols-3 sm:gap-x-4 md:gap-x-6 md:gap-y-10 lg:grid-cols-4">
                {new_arrivals.map((card, index) => (
                  <li
                    key={card.public_id}
                    className={
                      homeCardPlacement(index).hiddenInThreeColumns ? 'sm:max-lg:hidden' : undefined
                    }
                  >
                    <ProductCard card={card} sizes={HOME_CARD_SIZES} />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {categories.length > 0 ? (
            <section aria-labelledby="home-categories" className="flex flex-col gap-6 md:gap-8">
              <h2 id="home-categories" className={SECTION_HEADING}>
                {t('storefront.home.categories')}
              </h2>
              <ul className="border-foreground border-t">
                {categories.map((category) => (
                  <li key={category.slug} className="border-b">
                    <Link
                      href={`/c/${category.slug}`}
                      className="font-display focus-visible:ring-ring block py-3 text-4xl leading-none font-semibold uppercase outline-hidden hover:underline hover:decoration-2 hover:underline-offset-8 focus-visible:ring-2 focus-visible:ring-inset md:py-4 md:text-7xl"
                    >
                      {category.name}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      ) : null}
      {/* The main's bottom padding is undone so the black band meets the black footer. */}
      <section
        aria-labelledby="home-how"
        className="bg-inverse text-inverse-foreground -mx-4 -mb-12 md:-mx-6 lg:-mx-8"
      >
        <div className="mx-auto max-w-7xl px-4 py-14 md:px-6 md:py-20 lg:px-8">
          <h2 id="home-how" className={SECTION_HEADING}>
            {t('storefront.home.how_heading')}
          </h2>
          <ol className="mt-10 grid gap-8 md:mt-14 md:grid-cols-3 md:gap-12">
            {steps.map((step, index) => (
              <li key={step.title} className="border-inverse-border border-t pt-5">
                {/* Read aloud too: Safari drops the list role of a list without markers, and
                    the project's lint keeps `role="list"` off lists, so the digit carries the order. */}
                <span className="font-display block text-6xl leading-none font-semibold">
                  {index + 1}
                </span>
                <p className="mt-3 text-lg font-semibold">{step.title}</p>
                <p className="text-inverse-muted-foreground mt-1.5 max-w-prose">{step.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>
    </>
  )
}
