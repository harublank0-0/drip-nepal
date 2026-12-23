import { Head, router, usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { toast } from 'sonner'
import { emptyList } from '@shared/ui/empty_list'
import { ordersProcessable } from '@shared/ui/shop_access'
import type { InertiaProps } from '~/types'
import { t } from '~/lib/i18n'
import { can } from '~/lib/permissions'
import { EmptyState } from '~/components/common/empty_state'
import { focusPageHeading, useRowAccept } from '~/components/seller/shop_order_actions'
import {
  ShopOrderFilters,
  filtersQuery,
  type ShopOrderFiltersState,
} from '~/components/seller/shop_order_filters'
import { ShopOrdersTable, type ShopOrderListItem } from '~/components/seller/shop_orders_table'
import { PhoneFilters } from '~/components/seller/phone_filters'

/*
 * `/seller/{shopSlug}/orders` (docs/08 §2.5 `/orders` row, §7.2; 02 J-12 steps 2
 * and 4 and its "Empty" row; R1-S parts 6a and 6b-i), rendered in the browser in
 * the seller layout. Its props are one cursor page of `listShopOrders` (`orders`)
 * and the filters the server read from the URL (`filters`), so the filter controls
 * show the list's real state (app/controllers/seller/orders/orders_controller.ts).
 * The sidebar's "Orders" opens the new-orders tab (`status=awaiting_acceptance`,
 * soonest deadline first), J-12's default; "All orders" is the list without a
 * status.
 *
 * The one row action is "Accept", for a role with `shop.orders.process` while the
 * shop's status opens the `orders_process` gate (`ordersProcessable`); rejecting
 * is on the order's page. With no order at all the page says orders appear at
 * checkout; on the new-orders tab with none waiting it says so and offers "All
 * orders"; with other filters that match nothing it offers to clear them; on a later
 * page whose orders have left it, it offers the first page (`emptyList`). Cursors
 * only go forward (08 §7.2): on the newest-first order "Older orders", and "Newest
 * orders" on a later page; on the new-orders tab "Next page" and "Back to the first
 * page"; each keeps the filters.
 */
type Props = InertiaProps<{
  orders: { items: ShopOrderListItem[]; meta: { limit: number; next_cursor: string | null } }
  filters: ShopOrderFiltersState
}>

export default function SellerOrders({ orders, filters, current_shop: current }: Props) {
  // A later page carries a cursor in its URL; 08 §7.2 offers the way back.
  const onLaterPage = usePage().url.includes('cursor=')
  // The rows' acceptance dialog is this page's: it must outlive the table, which a refusal that
  // reads the list again can replace with the empty state (08 §7.3). After an acceptance a toast
  // says so, the list is read again and focus goes to the heading, since the row may have left it.
  const accept = useRowAccept({
    shopSlug: current?.slug ?? '',
    onDone: (number) => {
      toast.success(t('seller.order.accepted_done', { number }))
      router.reload({ onFinish: focusPageHeading })
    },
  })
  if (!current) return null
  const query = filtersQuery(filters)
  const filtered = Object.keys(query).length > 0
  const newOrdersOnly =
    filters.status === 'awaiting_acceptance' &&
    filters.late === null &&
    filters.from === null &&
    filters.to === null
  const byNewest = filters.sort === 'created_desc'
  const next = orders.meta.next_cursor
  const canProcess =
    can(current, 'shop.orders.process') &&
    ordersProcessable(current.status, current.suspension_mode)

  const empty = orders.items.length > 0 ? null : emptyList({ laterPage: onLaterPage, filtered })
  const firstPage = byNewest ? t('seller.orders.newest') : t('seller.orders.first_page')

  function emptyState(shopSlug: string) {
    if (empty === 'later_page') {
      return (
        <EmptyState heading={t('seller.list.later_heading')} body={t('seller.list.later_body')}>
          <Link
            route="seller.orders"
            routeParams={{ shopSlug }}
            qs={query}
            className="text-link underline underline-offset-4"
          >
            {firstPage}
          </Link>
        </EmptyState>
      )
    }
    if (empty === 'first_use') {
      return (
        <EmptyState
          heading={t('seller.orders.empty_heading')}
          body={t('seller.orders.empty_body')}
        />
      )
    }
    if (newOrdersOnly) {
      return (
        <EmptyState
          heading={t('seller.orders.empty_new_heading')}
          body={t('seller.orders.empty_new_body')}
        >
          <Link
            route="seller.orders"
            routeParams={{ shopSlug }}
            className="text-link underline underline-offset-4"
          >
            {t('seller.orders.all_orders')}
          </Link>
        </EmptyState>
      )
    }
    return (
      <EmptyState
        heading={t('seller.orders.no_match_heading')}
        body={t('seller.orders.no_match_body')}
      >
        <Link
          route="seller.orders"
          routeParams={{ shopSlug }}
          className="text-link underline underline-offset-4"
        >
          {t('seller.orders.clear_filters')}
        </Link>
      </EmptyState>
    )
  }

  return (
    <>
      <Head title={t('seller.orders.page_title', { name: current.name })} />
      <div className="space-y-6">
        <header className="space-y-2">
          <h1
            tabIndex={-1}
            className="font-heading text-2xl font-semibold tracking-tight outline-none md:text-3xl"
          >
            {t('seller.orders.heading')}
          </h1>
          <p className="text-muted-foreground max-w-prose">{t('seller.orders.intro')}</p>
        </header>
        <PhoneFilters
          count={
            [filters.status, filters.late, filters.from, filters.to].filter(
              (value) => value !== null
            ).length
          }
        >
          <ShopOrderFilters shopSlug={current.slug} filters={filters} />
        </PhoneFilters>
        {empty ? (
          emptyState(current.slug)
        ) : (
          <ShopOrdersTable
            shopSlug={current.slug}
            orders={orders.items}
            canProcess={canProcess}
            onAccept={accept.press}
          />
        )}
        {!empty && (next || onLaterPage) && (
          <nav className="flex gap-4" aria-label={t('seller.orders.pages')}>
            {onLaterPage && (
              <Link
                route="seller.orders"
                routeParams={{ shopSlug: current.slug }}
                qs={query}
                className="text-link underline underline-offset-4"
              >
                {firstPage}
              </Link>
            )}
            {next && (
              <Link
                route="seller.orders"
                routeParams={{ shopSlug: current.slug }}
                qs={{ ...query, cursor: next }}
                className="text-link underline underline-offset-4"
              >
                {byNewest ? t('seller.orders.older') : t('seller.orders.next_page')}
              </Link>
            )}
          </nav>
        )}
      </div>
      {accept.dialog}
    </>
  )
}
