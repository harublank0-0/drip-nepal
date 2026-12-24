import { Fragment } from 'react'
import { usePage } from '@inertiajs/react'
import type { Data } from '@generated/data'
import { Link } from '@adonisjs/inertia/react'
import {
  BoxesIcon,
  HouseIcon,
  MessageCircleIcon,
  SettingsIcon,
  ShirtIcon,
  ShoppingBagIcon,
  TruckIcon,
  type LucideIcon,
} from 'lucide-react'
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
import { catalogViewable, ordersViewable } from '@shared/ui/shop_access'
import { t } from '~/lib/i18n'
import { can, type CurrentShop, type ShopPermission } from '~/lib/permissions'
import { Monogram, Wordmark } from '~/components/common/wordmark'

/*
 * The seller navigation (docs/08 §2.5, §2.7): only pages that exist, each
 * shown when the member's role holds the permission its page needs (null
 * for a page any member may open, `shop.member`). The UI hides; the server
 * decides (docs/08 §11.6). R1-S part 1a builds the overview, 1b Settings,
 * shown to the roles that may edit the profile (`shop.profile.manage`), and
 * 1c Shipping, shown to the roles that may edit the delivery settings
 * (`shop.shipping.manage`): each page itself opens for any member,
 * read-only without the permission, because it reads a `shop.member`
 * operation (`getSellerShop`, `getShopShipping`; 07 §4.5 "Page routes"),
 * but a link to a form one cannot save is noise. 2f-i adds Products, shown
 * to the roles that may view products (`shop.products.view`) while the
 * shop's status opens the catalogue (`catalogViewable`, the server's
 * `products_view` gate), and current on the list, the new product and the
 * editor. 2f-iv-a adds Stock under the same rule as Products, the stock
 * list reading `listInventory` (`shop.products.view`, `products_view`).
 * 6a adds Orders, after Stock in 08 §2.5's order, shown to the roles that
 * may view orders (`shop.orders.view`) while the shop's status opens them
 * (`ordersViewable`, the server's `orders_view` gate), current on the list
 * and an order's page; it opens the new-orders tab
 * (`status=awaiting_acceptance`, soonest deadline first), the default of 02
 * J-12 step 2. Chat part C2 adds Messages between Orders and Shipping (docs/08 §2.5
 * "Messages in the seller area"), shown exactly when the shared prop `chat.shop_unread`
 * is a number, which the server gives only to a member holding `shop.messages.reply`
 * while the shop's status opens `messages_view` and chat is on, so the sidebar repeats no
 * rule of its own; with a count of unread conversations beside it, a crimson badge that
 * is decoration, since the link's name holds the label and says the count in visually hidden
 * words ("Messages, 2 unread"; no `aria-label`, which would replace the visible label, WCAG 2.5.3)
 * and nothing shows at 0. Current on the page and on a conversation of it. The phone's sheet draws the
 * same items. Links come from route names through the typed client (docs/08
 * §2.1), with the shop's current slug.
 *
 * Each item has an icon, and the sidebar folds to those icons (docs/08 §2.7, T-UI-098). A folded
 * link is cut to its icon, so its name and its count stay in it for a screen reader; a tooltip shows
 * the same words on hover and focus, and unread messages are a dot on the icon. The icons stand
 * at the same place in both states. A line parts the pages of the day's work from the shop's set-up.
 */
type NavItem = {
  route:
    | 'seller.overview'
    | 'seller.products'
    | 'seller.inventory'
    | 'seller.orders'
    | 'seller.messages'
    | 'seller.shipping'
    | 'seller.settings'
  icon: LucideIcon
  // The page components the item is current on.
  components: string[]
  label: Parameters<typeof t>[0]
  permission: ShopPermission | null
  // Whether the shop's status opens the page; every status a member reaches when absent.
  opens?: (status: string) => boolean
  // The query string the link opens the page with, its default view.
  qs?: Record<string, string>
  // Shown when the server gives the shared prop `chat.shop_unread` a number, instead of by a permission and a status.
  byChat?: true
  // A page that sets the shop up, below the line.
  setup?: true
}

const ITEMS: NavItem[] = [
  {
    route: 'seller.overview',
    icon: HouseIcon,
    components: ['seller/overview'],
    label: 'seller.nav.overview',
    permission: null,
  },
  {
    route: 'seller.products',
    icon: ShirtIcon,
    components: ['seller/products', 'seller/product_new', 'seller/product_edit'],
    label: 'seller.nav.products',
    permission: 'shop.products.view',
    opens: catalogViewable,
  },
  {
    route: 'seller.inventory',
    icon: BoxesIcon,
    components: ['seller/inventory', 'seller/stock_history'],
    label: 'seller.nav.inventory',
    permission: 'shop.products.view',
    opens: catalogViewable,
  },
  {
    route: 'seller.orders',
    icon: ShoppingBagIcon,
    components: ['seller/orders', 'seller/order'],
    label: 'seller.nav.orders',
    permission: 'shop.orders.view',
    opens: ordersViewable,
    qs: { status: 'awaiting_acceptance' },
  },
  {
    route: 'seller.messages',
    icon: MessageCircleIcon,
    components: ['seller/messages'],
    label: 'seller.nav.messages',
    permission: null,
    byChat: true,
  },
  {
    route: 'seller.shipping',
    icon: TruckIcon,
    components: ['seller/shipping'],
    label: 'seller.nav.shipping',
    permission: 'shop.shipping.manage',
    setup: true,
  },
  {
    route: 'seller.settings',
    icon: SettingsIcon,
    components: ['seller/settings'],
    label: 'seller.nav.settings',
    permission: 'shop.profile.manage',
    setup: true,
  },
]

// The skip link's target (docs/08 §9.1).
export const SELLER_NAV_ID = 'seller-navigation'

export function SellerSidebar({ shop }: { shop: CurrentShop }) {
  const { component, props } = usePage<Data.SharedProps>()
  const unread = props.chat.shop_unread
  const items = ITEMS.filter((item) =>
    item.byChat
      ? unread !== null
      : (item.permission === null || can(shop, item.permission)) &&
        (item.opens === undefined || item.opens(shop.status))
  )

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
                    {group.map((item) => {
                      const current = item.components.includes(component)
                      // The item's own page is the current page; a page below it marks it as current.
                      const page = component === item.components[0]
                      const count = item.byChat && unread !== null ? unread : 0
                      const unreadWords = count > 0 ? t('seller.nav.unread_count', { count }) : ''
                      return (
                        <SidebarMenuItem key={item.route}>
                          <SidebarMenuButton
                            asChild
                            isActive={current}
                            tooltip={t(item.label) + unreadWords}
                            // The tooltip repeats the link's name, so it is not its description too.
                            aria-describedby={undefined}
                            className="data-active:border-foreground h-10 gap-3 rounded-none border-l-2 border-transparent group-data-[collapsible=icon]:size-10! max-md:h-11 forced-colors:border-[Canvas] forced-colors:data-active:border-[CanvasText] [&_svg]:size-5"
                          >
                            <Link
                              route={item.route}
                              routeParams={{ shopSlug: shop.slug }}
                              qs={item.qs}
                              aria-current={page ? 'page' : current ? 'true' : undefined}
                            >
                              <item.icon
                                aria-hidden="true"
                                strokeWidth={1.75}
                                className="text-muted-foreground group-hover/menu-button:text-foreground group-data-[active=true]/menu-button:text-foreground"
                              />
                              <span className="truncate">{t(item.label)}</span>
                              {count > 0 ? (
                                <>
                                  <span className="sr-only">{unreadWords}</span>
                                  <span
                                    aria-hidden="true"
                                    className="bg-primary text-primary-foreground ms-auto min-w-5 rounded-full px-1.5 text-center text-xs font-semibold tabular-nums forced-color-adjust-none forced-colors:bg-[Highlight] forced-colors:text-[HighlightText]"
                                  >
                                    {count}
                                  </span>
                                  <span
                                    aria-hidden="true"
                                    className="bg-primary ring-sidebar absolute top-1.5 left-6 hidden size-2.5 rounded-full ring-2 forced-color-adjust-none group-data-[collapsible=icon]:block forced-colors:bg-[Highlight]"
                                  />
                                </>
                              ) : null}
                            </Link>
                          </SidebarMenuButton>
                        </SidebarMenuItem>
                      )
                    })}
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
