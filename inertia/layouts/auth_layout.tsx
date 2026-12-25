import type { ReactNode } from 'react'
import { usePage } from '@inertiajs/react'
import { BrandPanel } from '~/components/auth/brand_panel'
import { SkipLink } from '~/components/common/skip_link'
import { SiteHeader } from '~/components/common/site_header'
import { SiteFooter } from '~/components/common/site_footer'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'

/*
 * The auth surface (docs/08 §2.3; docs/09 §13.1): sign-up and email
 * verification in M1, then sign-in, password reset and MFA. The split page
 * the shop had before the E4 baseline, back since 2026-12-25 (08 note 216):
 * from `lg` the brand's panel stands beside the form (`BrandPanel`), and the
 * form sits in a rounded, raised card; on a phone the form comes first, on
 * the page itself, under a slim bar with the brand and the way back to the
 * shop. Staff's `/mfa` has no panel, which speaks to customers. Then the
 * footer with help and the legal links (08 §2.7). Server-rendered
 * (ADR-0003). The skip link targets `<main id="main">` (08 §9.1).
 *
 * After a client-side visit (the sign-up form moving to `/verify-email`),
 * focus moves to the new page's `<h1>` (`useHeadingFocus`, 08 §9.1). The
 * footer's legal links open in a new tab here, as the form's do, so
 * reading them never discards what the user typed.
 */
// Pages of someone who has an account already: the panel welcomes them back.
const RETURNING = ['auth/login', 'auth/forgot_password', 'auth/reset_password']

export default function AuthLayout({ children }: { children: ReactNode }) {
  const { component } = usePage()
  const panel = component !== 'auth/mfa'
  return (
    <div className="flex min-h-svh">
      <SkipLink href="#main">{t('common.layout.skip_main')}</SkipLink>
      {panel ? <BrandPanel returning={RETURNING.includes(component)} /> : null}
      <div className="flex min-w-0 flex-1 flex-col">
        <SiteHeader backToShop brandClassName={panel ? 'lg:hidden' : undefined} />
        <main
          id="main"
          tabIndex={-1}
          className="flex flex-1 items-start justify-center px-5 pt-6 pb-12 outline-none sm:pt-10 lg:items-center lg:px-8"
        >
          {/* Keyed by page, so the card rises again when the form changes, not when it is sent. */}
          <div
            key={component}
            className={cn(
              'animate-card-rise w-full max-w-[29rem]',
              'sm:bg-card sm:text-card-foreground sm:rounded-3xl sm:border sm:p-10 sm:shadow-xl'
            )}
          >
            {children}
          </div>
        </main>
        <SiteFooter />
      </div>
    </div>
  )
}
