import { Head } from '@inertiajs/react'
import { BanknoteIcon, PackageSearchIcon, TruckIcon } from 'lucide-react'
import type { InertiaProps } from '~/types'
import { urlFor } from '~/client'
import { t } from '~/lib/i18n'
import { Button } from '~/components/ui/button'
import { PageSeo } from '~/components/seo/page_seo'
import { SocialMeta } from '~/components/seo/social_meta'
import type { ListingCard } from '~/components/catalog/product_card'
import { ArrivalsGrid, CategoryTiles, SECTION_HEADING } from '~/components/catalog/home_sections'
import { HomeHero } from '~/components/catalog/home_hero'

/*
 * `/`, the storefront home (docs/08 §2.2, §3.1 "Home", §6.2; R1-S part
 * 3d-iii-b-2; redesign 2, home): entry and discovery, in the display face
 * (`font-display`) and the page's black and white. Top to bottom:
 * the page's `h1` (screen readers only: the hero's giant words are display
 * type, not headings); the hero, two full-bleed panels with fixed campaign
 * photos, men and women, under the header (`HomeHero`); a strip of three facts about
 * buying here; the newest listed products on the 4:5 plate; the top-level
 * categories as tiles; and a rounded black panel, "How buying works", three
 * numbered steps. With few products the rows collapse:
 * without any new arrival, or without any category, that section is left out
 * rather than showing a gap. Staff whose
 * role may open the admin pages get a link to them (`admin_link`, decided by
 * the server). Featured shops wait for other vendors.
 *
 * The new arrivals are at most eight, in two columns on a phone and four from
 * `lg`, so every row is full; with three columns between `sm` and `lg` the
 * last two are hidden by the CSS, not left as a short row. The men's hero
 * photo is the page's LCP element (08 §10.4), so no card is high priority
 * and every card loads lazily.
 */
type Props = InertiaProps<{
  admin_link: boolean
  new_arrivals: ListingCard[]
  categories: { slug: string; name: string }[]
  seo: { canonical: string }
}>

export default function Home({ admin_link, new_arrivals, categories, seo }: Props) {
  const facts = [
    {
      icon: BanknoteIcon,
      title: t('storefront.home.fact_pay'),
      body: t('storefront.home.fact_pay_body'),
    },
    {
      icon: TruckIcon,
      title: t('storefront.home.fact_delivery'),
      body: t('storefront.home.fact_delivery_body'),
    },
    {
      icon: PackageSearchIcon,
      title: t('storefront.home.fact_track'),
      body: t('storefront.home.fact_track_body'),
    },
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
      <HomeHero />
      <div className="-mx-4 border-b px-4 md:-mx-6 md:px-6 lg:-mx-8 lg:px-8">
        <ul className="mx-auto grid max-w-7xl gap-4 py-6 text-sm sm:grid-cols-3 sm:gap-6 md:py-7">
          {facts.map((fact) => (
            <li key={fact.title} className="flex items-start gap-3 sm:justify-center">
              <fact.icon aria-hidden="true" className="mt-0.5 size-5 shrink-0" strokeWidth={1.5} />
              <div>
                <p className="font-semibold">{fact.title}</p>
                <p className="text-muted-foreground">{fact.body}</p>
              </div>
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
        <div className="mx-auto flex max-w-7xl flex-col gap-14 pt-12 pb-14 md:gap-24 md:pt-20 md:pb-24">
          {new_arrivals.length > 0 ? (
            <section aria-labelledby="home-new-arrivals" className="flex flex-col gap-6 md:gap-8">
              <h2 id="home-new-arrivals" className={SECTION_HEADING}>
                {t('storefront.home.new_arrivals')}
              </h2>
              <ArrivalsGrid cards={new_arrivals} />
            </section>
          ) : null}
          {categories.length > 0 ? (
            <section aria-labelledby="home-categories" className="flex flex-col gap-6 md:gap-8">
              <h2 id="home-categories" className={SECTION_HEADING}>
                {t('storefront.home.categories')}
              </h2>
              <CategoryTiles
                tiles={categories.map((category) => ({
                  key: category.slug,
                  name: category.name,
                  href: `/c/${category.slug}`,
                }))}
              />
            </section>
          ) : null}
        </div>
      ) : null}
      <section aria-labelledby="home-how" className="mx-auto max-w-7xl md:pb-12">
        <div className="bg-inverse text-inverse-foreground dark:bg-card rounded-2xl px-5 py-10 md:px-12 md:py-16">
          <h2 id="home-how" className={SECTION_HEADING}>
            {t('storefront.home.how_heading')}
          </h2>
          <ol className="mt-8 grid gap-8 md:mt-12 md:grid-cols-3 md:gap-12">
            {steps.map((step, index) => (
              <li key={step.title}>
                {/* Read aloud too: Safari drops the list role of a list without markers, and
                    the project's lint keeps `role="list"` off lists, so the digit carries the order. */}
                <span className="border-inverse-foreground/40 flex size-9 items-center justify-center rounded-full border text-sm font-semibold tabular-nums">
                  {index + 1}
                </span>
                <p className="mt-4 text-lg font-semibold">{step.title}</p>
                <p className="text-inverse-muted-foreground mt-1.5 max-w-prose">{step.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>
    </>
  )
}
