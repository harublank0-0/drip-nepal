import { usePage } from '@inertiajs/react'
import type { Data } from '@generated/data'
import {
  BanknoteIcon,
  BoxesIcon,
  ChartColumnIcon,
  HouseIcon,
  MapPinnedIcon,
  MessageCircleIcon,
  SettingsIcon,
  ShirtIcon,
  ShoppingBagIcon,
  TruckIcon,
  type LucideIcon,
} from 'lucide-react'
import { catalogViewable, ordersViewable } from '@shared/ui/shop_access'
import { t } from '~/lib/i18n'
import { can, type CurrentShop, type ShopPermission } from '~/lib/permissions'

/*
 * The pages of the seller's navigation (docs/08 §2.5, §2.7), in the order of the day's work, then
 * the two that set the shop up: only pages that exist, each shown when the member's role holds the
 * permission its page needs (null for a page any member may open) and the shop's status opens it.
 * The UI hides; the server decides (docs/08 §11.6). Shipping and Settings open for any member,
 * read-only without the permission, but a link to a form one cannot save is noise. Orders opens
 * the new-orders tab, the default of 02 J-12 step 2. Messages is shown exactly when the shared prop
 * `chat.shop_unread` is a number, so the navigation repeats no rule of its own.
 *
 * The sidebar shows them all (`SellerSidebar`), and the phone's bottom bar the ones used many
 * times a day (`SellerBar`). Links come from route names through the typed client, with the shop's
 * current slug.
 */
type NavItem = {
  route:
    | 'seller.overview'
    | 'seller.products'
    | 'seller.inventory'
    | 'seller.orders'
    | 'seller.delivery'
    | 'seller.reports'
    | 'seller.finance'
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
  // Also in the phone's bottom bar.
  bar?: true
}

const ITEMS: NavItem[] = [
  {
    route: 'seller.overview',
    icon: HouseIcon,
    components: ['seller/overview'],
    label: 'seller.nav.overview',
    permission: null,
    bar: true,
  },
  {
    route: 'seller.orders',
    icon: ShoppingBagIcon,
    components: ['seller/orders', 'seller/order'],
    label: 'seller.nav.orders',
    permission: 'shop.orders.view',
    opens: ordersViewable,
    qs: { status: 'awaiting_acceptance' },
    bar: true,
  },
  {
    route: 'seller.delivery',
    icon: TruckIcon,
    components: ['seller/delivery'],
    label: 'seller.nav.delivery',
    permission: 'shop.orders.view',
    opens: ordersViewable,
    bar: true,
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
    route: 'seller.reports',
    icon: ChartColumnIcon,
    components: ['seller/reports'],
    label: 'seller.nav.reports',
    permission: 'shop.finance.view',
    opens: ordersViewable,
  },
  {
    route: 'seller.finance',
    icon: BanknoteIcon,
    components: ['seller/finance'],
    label: 'seller.nav.finance',
    permission: 'shop.finance.view',
    opens: ordersViewable,
  },
  {
    route: 'seller.messages',
    icon: MessageCircleIcon,
    components: ['seller/messages'],
    label: 'seller.nav.messages',
    permission: null,
    byChat: true,
    bar: true,
  },
  {
    route: 'seller.shipping',
    icon: MapPinnedIcon,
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

export type SellerNavItem = NavItem & {
  // The page shown is this one, or one below it.
  current: boolean
  ariaCurrent: 'page' | 'true' | undefined
  // The unread conversations of Messages, 0 on every other item, and the words that say them.
  count: number
  countWords: string
}

export function useSellerNav(shop: CurrentShop): SellerNavItem[] {
  const { component, props } = usePage<Data.SharedProps>()
  const unread = props.chat.shop_unread
  return ITEMS.filter((item) =>
    item.byChat
      ? unread !== null
      : (item.permission === null || can(shop, item.permission)) &&
        (item.opens === undefined || item.opens(shop.status))
  ).map((item) => {
    const current = item.components.includes(component)
    const count = item.byChat && unread !== null ? unread : 0
    return {
      ...item,
      current,
      ariaCurrent: component === item.components[0] ? 'page' : current ? 'true' : undefined,
      count,
      countWords: count > 0 ? t('seller.nav.unread_count', { count }) : '',
    }
  })
}
