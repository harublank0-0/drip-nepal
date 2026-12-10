import type { ReactNode } from 'react'
import { usePage } from '@inertiajs/react'
import type { Data } from '@generated/data'
import { ExternalLinkIcon } from 'lucide-react'
import { urlFor } from '~/client'
import { t } from '~/lib/i18n'

/*
 * The compact footer of the sign-in pages (docs/08 §2.7): help first, then
 * "Track an order", then the terms of use and the privacy notice, in that
 * order so help keeps its place (WCAG 2.2 SC 3.2.6). Help is the support
 * contact the operator configured (config/storefront.ts), hidden when none is
 * set. The tracking and legal links open in a new tab, marked as the sign-up
 * form's are, so reading them never discards a form in progress. The
 * storefront and account pages have the black `StorefrontFooter` instead.
 */
const LINK = 'underline-offset-4 hover:text-foreground hover:underline'

const LEGAL = [
  { slug: 'terms', label: () => t('common.footer.terms') },
  { slug: 'privacy', label: () => t('common.footer.privacy') },
] as const

// A link that opens in a new tab, marked so for a screen reader and by an icon.
function NewTabLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      className={`${LINK} inline-flex items-center gap-1`}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
    >
      {children}
      <ExternalLinkIcon aria-hidden="true" className="size-3.5" />
      <span className="sr-only">{t('common.new_tab')}</span>
    </a>
  )
}

export function SiteFooter() {
  const { support } = usePage<Data.SharedProps>().props
  const help = support.email ? `mailto:${support.email}` : support.whatsapp
  return (
    <footer className="text-muted-foreground border-t px-4 py-6 text-sm md:px-6 lg:px-8">
      <nav aria-label={t('common.footer.label')}>
        <ul className="flex flex-wrap gap-x-6 gap-y-3">
          {help && (
            <li>
              <a className={LINK} href={help}>
                {t('common.support.contact')}
              </a>
            </li>
          )}
          <li>
            <NewTabLink href={urlFor('track.form')}>{t('common.footer.track')}</NewTabLink>
          </li>
          {LEGAL.map(({ slug, label }) => (
            <li key={slug}>
              <NewTabLink href={urlFor('legal.document', { documentSlug: slug })}>
                {label()}
              </NewTabLink>
            </li>
          ))}
        </ul>
      </nav>
    </footer>
  )
}
