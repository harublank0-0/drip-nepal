import { Fragment } from 'react'
import { Link } from '@adonisjs/inertia/react'
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarSeparator,
} from '~/components/ui/sidebar'
import { t } from '~/lib/i18n'
import type { CurrentShop } from '~/lib/permissions'
import { Monogram, Wordmark } from '~/components/common/wordmark'
import { useSellerNav } from '~/components/seller/seller_nav'

/*
 * The seller's sidebar (docs/08 §2.5, §2.7): every page of `useSellerNav`. A line parts the pages of
 * the day's work from the shop's set-up. Unread messages are a clay badge, decoration: the
 * link's name holds the label and says the count in visually hidden words ("Messages, 2 unread"; no
 * `aria-label`, which would replace the visible label, WCAG 2.5.3), and nothing shows at 0. The
 * phone's sheet draws the same items.
 *
 * Each item has an icon, and the sidebar folds to those icons (T-UI-098). A folded
 * link is cut to its icon, so its name and its count stay in it for a screen reader; a tooltip shows
 * the same words on hover and focus, and unread messages are a dot on the icon. The icons stand
 * at the same place in both states.
 */

// The skip link's target (docs/08 §9.1).
export const SELLER_NAV_ID = 'seller-navigation'

export function SellerSidebar({ shop }: { shop: CurrentShop }) {
  const items = useSellerNav(shop)
  const groups = [items.filter((item) => !item.setup), items.filter((item) => item.setup)].filter(
    (group) => group.length > 0
  )

  return (
    <Sidebar collapsible="icon">
      {/* As high as the page's top bar, so one line runs under both. */}
      <SidebarHeader className="border-sidebar-border h-14 shrink-0 flex-row items-center gap-2 overflow-hidden border-b px-4.5 py-0 whitespace-nowrap group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0">
        <span className="sr-only">{t('seller.layout.brand')}</span>
        <Wordmark className="text-2xl leading-none tracking-wider group-data-[collapsible=icon]:hidden" />
        <span
          aria-hidden="true"
          className="text-muted-foreground text-xs group-data-[collapsible=icon]:hidden"
        >
          {t('seller.layout.surface')}
        </span>
        <Monogram className="hidden text-2xl leading-none tracking-wider group-data-[collapsible=icon]:inline" />
      </SidebarHeader>
      <SidebarContent className="group-data-[collapsible=icon]:overflow-auto">
        <nav id={SELLER_NAV_ID} aria-label={t('seller.layout.navigation')} tabIndex={-1}>
          {groups.map((group, index) => (
            <Fragment key={group[0].route}>
              {index > 0 && <SidebarSeparator className="data-horizontal:w-auto" />}
              <SidebarGroup>
                <SidebarGroupContent>
                  <SidebarMenu className="gap-0.5">
                    {group.map((item) => (
                      <SidebarMenuItem key={item.route}>
                        <SidebarMenuButton
                          asChild
                          isActive={item.current}
                          tooltip={t(item.label) + item.countWords}
                          // The tooltip repeats the link's name, so it is not its description too.
                          aria-describedby={undefined}
                          className="data-active:border-brand h-10 gap-3 rounded-none border-l-2 border-transparent group-data-[collapsible=icon]:size-10! max-md:h-11 forced-colors:border-[Canvas] forced-colors:data-active:border-[CanvasText] [&_svg]:size-5"
                        >
                          <Link
                            route={item.route}
                            routeParams={{ shopSlug: shop.slug }}
                            qs={item.qs}
                            aria-current={item.ariaCurrent}
                          >
                            <item.icon
                              aria-hidden="true"
                              strokeWidth={1.75}
                              className="text-muted-foreground group-hover/menu-button:text-foreground group-data-[active=true]/menu-button:text-foreground"
                            />
                            <span className="truncate">{t(item.label)}</span>
                            {item.count > 0 ? (
                              <>
                                <span className="sr-only">{item.countWords}</span>
                                <span
                                  aria-hidden="true"
                                  className="bg-brand text-brand-foreground ms-auto min-w-5 rounded-full px-1.5 text-center text-xs font-semibold tabular-nums forced-color-adjust-none forced-colors:bg-[Highlight] forced-colors:text-[HighlightText]"
                                >
                                  {item.count}
                                </span>
                                <span
                                  aria-hidden="true"
                                  className="bg-brand ring-sidebar absolute top-1.5 left-6 hidden size-2.5 rounded-full ring-2 forced-color-adjust-none group-data-[collapsible=icon]:block forced-colors:bg-[Highlight]"
                                />
                              </>
                            ) : null}
                          </Link>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    ))}
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            </Fragment>
          ))}
        </nav>
      </SidebarContent>
    </Sidebar>
  )
}
