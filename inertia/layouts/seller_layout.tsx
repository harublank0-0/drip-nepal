import type { CSSProperties, ReactNode } from 'react'
import { Head, usePage } from '@inertiajs/react'
import type { Data } from '@generated/data'
import { TooltipProvider } from '~/components/ui/tooltip'
import { SidebarInset, SidebarProvider } from '~/components/ui/sidebar'
import { SellerSidebar, SELLER_NAV_ID } from '~/components/seller/seller_sidebar'
import { ShopSwitcher } from '~/components/seller/shop_switcher'
import { SkipLink } from '~/components/common/skip_link'
import { SidebarToggle } from '~/components/common/sidebar_toggle'
import { SignOutButton } from '~/components/common/sign_out_button'
import { ThemeMenu } from '~/components/common/theme_menu'
import { ControlDensityProvider } from '~/components/forms/control_size'
import { useShopInbox } from '~/hooks/use_shop_inbox'
import { t } from '~/lib/i18n'
import { useSidebarOpen } from '~/lib/sidebar_open'

/*
 * The seller surface (docs/08 §2.5, §2.7, §6.3, §9.1), rendered in the
 * browser (ADR-0003). Below `md` the sidebar is a sheet behind the menu
 * button; from `md` it is shown, and the menu button folds it to its icons
 * and opens it again (`useSidebarOpen` keeps the choice in this browser).
 * The top bar holds the shop switcher (`seller_shops`, with one shop just
 * its name) and the signed-in user's sign-out. The page is one `main`
 * landmark (the sidebar inset) with the skip links' target, holding the
 * top bar and the scrolling pane, Inertia's scroll region so Back restores
 * its position; after a client-side visit focus moves to the page's `<h1>`
 * (`useHeadingFocus`). `current_shop` is set on every seller page, because
 * `seller_context` resolved the shop before the page rendered. The sidebar's
 * tooltips are the only ones in the app, so `TooltipProvider` is here and not
 * in the root layout, which every storefront page carries. Form controls take
 * the dashboards' dense size from `md` (`ControlDensityProvider`, §6.4).
 *
 * Chat part C2 (docs/08 §2.5 "Messages in the seller area"): while the shared prop
 * `chat.shop_channel` names the shop's inbox channel, the layout keeps the one live connection
 * of the tab on it, on every seller page (`useShopInbox`), and a signal or a reconnect reloads
 * `chat`, and the Messages page's own props, in the background. The count `chat.shop_unread`
 * shows in the sidebar and as "(n) " before the document title (`pageTitle`, inertia/app.tsx).
 * A page's own `<Head>` makes the title again only when its own title changes, so the empty
 * `<Head>` below, keyed by the count, makes it again when only the count does.
 */
// The folded sidebar: a 40 px target with 8 px on each side, and the line at its edge.
const FOLDED = { '--sidebar-width-icon': 'calc(3.5rem + 1px)' } as CSSProperties

export default function SellerLayout({ children }: { children: ReactNode }) {
  const { props } = usePage<Data.SharedProps>()
  const shop = props.current_shop
  const [sidebarOpen, setSidebarOpen] = useSidebarOpen()
  useShopInbox(shop ? props.chat.shop_channel : null)
  if (!shop) return <ControlDensityProvider density="compact">{children}</ControlDensityProvider>
  return (
    <ControlDensityProvider density="compact">
      <TooltipProvider>
        <Head key={props.chat.shop_unread ?? 'none'} />
        <SidebarProvider
          open={sidebarOpen}
          onOpenChange={setSidebarOpen}
          style={FOLDED}
          className="h-svh"
        >
          <SkipLink href="#main">{t('seller.layout.skip_main')}</SkipLink>
          {/* The navigation is in the page only from `md`; below it, it is a closed sheet. */}
          <SkipLink href={`#${SELLER_NAV_ID}`} className="max-md:hidden">
            {t('seller.layout.skip_navigation')}
          </SkipLink>
          <SellerSidebar shop={shop} />
          <SidebarInset id="main" tabIndex={-1} className="overflow-hidden outline-none">
            <div className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
              <SidebarToggle label={t('seller.layout.menu')} />
              <ShopSwitcher current={shop} shops={props.seller_shops ?? []} />
              {props.user && (
                <>
                  <span className="text-muted-foreground ms-auto truncate text-sm max-sm:hidden">
                    {t('seller.layout.signed_in_as', { email: props.user.email ?? '' })}
                  </span>
                  {/* The email is hidden below `sm`, so the theme menu takes the push to the end there. */}
                  <ThemeMenu className="ms-auto shrink-0 sm:ms-0" />
                  {/* `logOut`, then history cleared and `/login` (docs/07 §3.11). */}
                  <SignOutButton className="shrink-0" />
                </>
              )}
            </div>
            {/* eslint-disable-next-line react/no-unknown-property -- Inertia 3 restores scroll by the `scroll-region` attribute (docs/08 §6.3) */}
            <div scroll-region="" className="flex-1 scroll-pb-28 overflow-auto p-4 md:p-6">
              {children}
            </div>
          </SidebarInset>
        </SidebarProvider>
      </TooltipProvider>
    </ControlDensityProvider>
  )
}
