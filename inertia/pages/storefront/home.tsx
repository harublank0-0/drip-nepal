import { Head } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { ChevronRightIcon } from 'lucide-react'
import type { InertiaProps } from '~/types'
import { homeCardPlacement } from '@shared/ui/home_grid'
import { urlFor } from '~/client'
import { t } from '~/lib/i18n'
import { Button } from '~/components/ui/button'
import { PageSeo } from '~/components/seo/page_seo'
import { SocialMeta } from '~/components/seo/social_meta'
import { ProductCard, type ListingCard } from '~/components/catalog/product_card'

/*
 * `/`, the storefront home (docs/08 §2.2, §3.1 "Home", §6.2; R1-S part
 * 3d-iii-b-2; redesign stage 1): entry and discovery. A masthead (the one
 * place the brand serif is used at display size) with the way into the two
 * audience pages, then the newest listed products on the 4:5 plate, then the
 * top-level categories as a plain index. There is no hero photograph: the
 * page has no editorial image to show, and a stand-in would be placeholder
 * content, so the first screen is type and the first row of real products.
 * With few products the rows collapse: without any, the new arrivals row is
 * left out rather than showing a gap. Staff whose role may open the admin
 * pages get a link to them (`admin_link`, decided by the server). Featured
 * shops wait for other vendors.
 *
 * The new arrivals are at most eight, in two columns on a phone and four
 * from `lg`, so every row is full; with three columns between `sm` and `lg`
 * the last two are hidden by the CSS, not left as a short row. The first
 * card's photo is the page's LCP element (`priority`, 08 §10.4); the first
 * four load eagerly.
 */
// The cards' displayed width in the home grid, which has no sidebar (08 §10.4):
// the grid classes below, the page gutters of the layout (16, 24, 32 px) and
// `max-w-7xl` (1280 px from 1344 px up).
const HOME_CARD_SIZES =
  '(min-width: 1344px) 302px, (min-width: 1024px) calc((100vw - 136px) / 4), (min-width: 768px) calc((100vw - 96px) / 3), (min-width: 640px) calc((100vw - 64px) / 3), calc((100vw - 44px) / 2)'
type Props = InertiaProps<{
  admin_link: boolean
  new_arrivals: ListingCard[]
  categories: { slug: string; name: string }[]
  seo: { canonical: string }
}>

export default function Home({ admin_link, new_arrivals, categories, seo }: Props) {
  return (
    <>
      <Head title={t('storefront.home.title')} />
      <SocialMeta title={t('storefront.home.title')} description={t('storefront.home.body')} />
      <PageSeo canonical={seo.canonical} noindex={false} />
      <div className="mx-auto flex max-w-7xl flex-col gap-12 py-8 md:gap-16 md:py-12">
        <section className="flex flex-col gap-6 md:grid md:grid-cols-12 md:items-end md:gap-x-8">
          <h1
            tabIndex={-1}
            className="font-brand text-3xl leading-tight font-medium tracking-tight text-balance outline-none md:col-span-7 md:text-5xl"
          >
            {t('storefront.home.title')}
          </h1>
          <div className="flex flex-col gap-6 md:col-span-5">
            <p className="text-muted-foreground max-w-prose text-base md:text-lg">
              {t('storefront.home.body')}
            </p>
            <div className="grid grid-cols-2 gap-3 sm:flex sm:flex-wrap">
              <Button
                asChild
                variant="outline"
                className="border-foreground dark:border-foreground h-11 text-base"
              >
                <Link href="/men">{t('storefront.home.shop_men')}</Link>
              </Button>
              <Button
                asChild
                variant="outline"
                className="border-foreground dark:border-foreground h-11 text-base"
              >
                <Link href="/women">{t('storefront.home.shop_women')}</Link>
              </Button>
              {admin_link && (
                <Button asChild variant="ghost" className="col-span-2 h-11 text-base sm:col-span-1">
                  <a href={urlFor('admin.logistics')}>{t('storefront.home.admin')}</a>
                </Button>
              )}
            </div>
          </div>
        </section>
        {new_arrivals.length > 0 ? (
          <section aria-labelledby="home-new-arrivals" className="flex flex-col gap-5">
            <h2
              id="home-new-arrivals"
              className="font-heading text-xl font-semibold tracking-tight md:text-2xl"
            >
              {t('storefront.home.new_arrivals')}
            </h2>
            <ul className="grid grid-cols-2 gap-x-3 gap-y-8 sm:grid-cols-3 sm:gap-x-4 md:gap-x-6 md:gap-y-10 lg:grid-cols-4">
              {new_arrivals.map((card, index) => {
                const place = homeCardPlacement(index)
                return (
                  <li
                    key={card.public_id}
                    className={place.hiddenInThreeColumns ? 'sm:max-lg:hidden' : undefined}
                  >
                    <ProductCard
                      card={card}
                      eager={place.eager}
                      priority={place.priority}
                      sizes={HOME_CARD_SIZES}
                    />
                  </li>
                )
              })}
            </ul>
          </section>
        ) : null}
        {categories.length > 0 ? (
          <section aria-labelledby="home-categories" className="flex flex-col gap-5">
            <h2
              id="home-categories"
              className="font-heading text-xl font-semibold tracking-tight md:text-2xl"
            >
              {t('storefront.home.categories')}
            </h2>
            <ul className="grid grid-cols-1 border-t sm:grid-cols-2 sm:gap-x-8 lg:grid-cols-4">
              {categories.map((category) => (
                <li key={category.slug}>
                  <Link
                    href={`/c/${category.slug}`}
                    className="hover:bg-muted focus-visible:ring-ring flex min-h-13 items-center justify-between gap-3 border-b px-1 py-3 text-base font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset"
                  >
                    {category.name}
                    <ChevronRightIcon aria-hidden="true" className="text-muted-foreground size-4" />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </>
  )
}
