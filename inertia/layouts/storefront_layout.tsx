import type { ReactNode } from 'react'
import { SiteBanner } from '~/components/common/site_banner'
import { SkipLink } from '~/components/common/skip_link'
import { StorefrontHeader } from '~/components/common/storefront_header'
import { NoticeBar } from '~/components/common/notice_bar'
import { StorefrontFooter } from '~/components/common/storefront_footer'
import { t } from '~/lib/i18n'

/*
 * The storefront surface (docs/08 §2.2, §6.2), server-rendered (ADR-0003).
 * The black notice bar (cash on delivery, "Track an order") and the
 * storefront header (08 §2.7: navigation, brand, search, account, cart) head
 * every page, then the kill-switch banner while checkout is off
 * (`SiteBanner`, 08 §2.7; R1-S part 4b), then the page and the black
 * storefront footer with the audience pages, help and the legal links. The skip link targets `<main
 * id="main">`, and after a client-side visit focus moves to the new page's
 * `<h1>` (`useHeadingFocus`, 08 §9.1).
 */
export default function StorefrontLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-svh flex-col">
      <SkipLink href="#main">{t('common.layout.skip_main')}</SkipLink>
      <NoticeBar />
      <StorefrontHeader />
      <SiteBanner />
      <main id="main" tabIndex={-1} className="flex-1 px-4 pt-2 pb-12 outline-none md:px-6 lg:px-8">
        {children}
      </main>
      <StorefrontFooter />
      {/* Room after the footer for the phone's sticky buy bar while it shows (08 §6.1 item 4). */}
      <div aria-hidden="true" className="h-bottom-bar md:hidden" />
    </div>
  )
}
