import type { ReactNode } from 'react'
import { usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import type { Data } from '@generated/data'
import { NAVIGATION } from '@shared/catalog/navigation'
import { useStorefront } from '~/hooks/use_storefront'
import { t } from '~/lib/i18n'
import { NepalFlag } from '~/components/common/nepal_flag'
import { Wordmark } from '~/components/common/wordmark'

/*
 * The footer of the storefront and account pages (docs/08 §2.7 "Storefront
 * footer", §1.1): a band of the flag's blue in both themes (`--footer`, 08
 * §5.2), with one sentence about the marketplace, the audience pages, help
 * (the configured support contact, hidden when none is set, then "Track an
 * order") and the legal documents, in that order on every page so help keeps
 * its place (WCAG 2.2 SC 3.2.6). Below them the brand and the payment fact, and
 * last the wordmark in the display face at the width of the page, standing on
 * the band's bottom edge: decoration, so hidden from screen readers. The
 * sign-in pages keep the compact `SiteFooter`, whose legal links open in a new
 * tab. On the blue band the focus indicator is the band's own ink.
 * Inside a store of its own (store part S3b) the first sentence names the store and that DripNepal
 * runs it, the shop column is the store's pages, and the giant wordmark, the marketplace's, is
 * left out. Help and the legal documents are DripNepal's on both, since it runs the checkout.
 */
const LINK =
  'focus-visible:outline-footer-foreground rounded-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2'

const AUDIENCE_PAGES = NAVIGATION.filter((entry) => entry.categorySlug === null)

function Column({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3">
      <h2 className="text-footer-muted-foreground text-sm font-medium">{title}</h2>
      <ul className="flex flex-col gap-2 text-sm">{children}</ul>
    </div>
  )
}

export function StorefrontFooter() {
  const { support } = usePage<Data.SharedProps>().props
  const { store, paths } = useStorefront()
  const help = support.email ? `mailto:${support.email}` : support.whatsapp
  const pages = store
    ? [
        { path: paths.home, label: t('storefront.store.all_products') },
        { path: paths.cart, label: t('storefront.store.cart') },
      ]
    : AUDIENCE_PAGES
  return (
    <footer className="bg-footer text-footer-foreground border-footer-border overflow-hidden border-t">
      <div className="mx-auto max-w-7xl px-4 pt-12 md:px-6 md:pt-16 lg:px-8">
        <div className="grid grid-cols-2 gap-x-6 gap-y-10 md:grid-cols-4">
          <p className="text-footer-muted-foreground col-span-2 max-w-xs text-sm md:col-span-1">
            {store
              ? t('storefront.store.powered_by', { shop: store.name, brand: t('common.brand') })
              : t('common.footer.tagline')}
          </p>
          <nav
            aria-label={t('common.footer.nav_label')}
            className="col-span-2 grid grid-cols-2 gap-x-6 gap-y-10 md:col-span-3 md:grid-cols-3"
          >
            <Column title={t('common.footer.shop')}>
              {pages.map((page) => (
                <li key={page.path}>
                  <Link href={page.path} className={LINK}>
                    {page.label}
                  </Link>
                </li>
              ))}
            </Column>
            <Column title={t('common.footer.help')}>
              {help && (
                <li>
                  <a href={help} className={LINK}>
                    {t('common.support.contact')}
                  </a>
                </li>
              )}
              <li>
                <Link href={paths.track()} className={LINK}>
                  {t('common.footer.track')}
                </Link>
              </li>
            </Column>
            <Column title={t('common.footer.legal')}>
              <li>
                <Link
                  route="legal.document"
                  routeParams={{ documentSlug: 'terms' }}
                  className={LINK}
                >
                  {t('common.footer.terms')}
                </Link>
              </li>
              <li>
                <Link
                  route="legal.document"
                  routeParams={{ documentSlug: 'privacy' }}
                  className={LINK}
                >
                  {t('common.footer.privacy')}
                </Link>
              </li>
            </Column>
          </nav>
        </div>
        <div className="border-footer-border text-footer-muted-foreground mt-12 flex flex-wrap justify-between gap-x-6 gap-y-1 border-t py-4 text-sm">
          <p>{t('common.footer.copyright', { brand: t('common.brand') })}</p>
          <p>{t('common.notice.cod')}</p>
        </div>
        {/* The flag stands on the word's baseline, about as tall as its capitals. */}
        {store ? null : (
          <span
            aria-hidden="true"
            className="text-giant flex items-baseline justify-between gap-[0.08em] pb-4 md:pb-6"
          >
            {/* Crimson on the blue needs the white edge to read, as on the flag. */}
            <Wordmark
              className="whitespace-nowrap"
              secondClassName="text-logo font-semibold [-webkit-text-stroke:0.03em_var(--footer-foreground)] [paint-order:stroke_fill]"
            />
            <NepalFlag className="h-[0.86em] w-auto shrink-0" />
          </span>
        )}
      </div>
    </footer>
  )
}
