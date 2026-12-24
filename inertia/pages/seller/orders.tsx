import { useMemo } from 'react'
import { Head, usePage } from '@inertiajs/react'
import { toast } from 'sonner'
import { emptyList } from '@shared/ui/empty_list'
import { PARCEL_STEPS, type ParcelStep } from '@shared/orders/parcel_step'
import { ordersProcessable } from '@shared/ui/shop_access'
import {
  defaultOrderSort,
  hasOrderFilters,
  onOrderTab,
  orderSorts,
  ORDER_TABS,
  orderSearchTerm,
  orderTabOf,
  shopOrderTableQuery,
  withoutOrderFilters,
  type OrderSort,
  type OrderTab,
  type ShopOrderTableState,
} from '@shared/ui/shop_order_table'
import type { InertiaProps } from '~/types'
import { urlFor } from '~/client'
import { useTableVisits } from '~/hooks/use_table_visits'
import { useHiddenColumns } from '~/lib/hidden_columns'
import { t } from '~/lib/i18n'
import { focusPageHeading } from '~/lib/page_heading'
import { can } from '~/lib/permissions'
import { EmptyState } from '~/components/common/empty_state'
import { DataTable } from '~/components/seller/data_table/data_table'
import {
  ActiveFilters,
  dayRangeText,
  TableChoiceFilter,
  TableColumnsMenu,
  TableDateFilter,
  TableSortMenu,
  TableToggleFilter,
  type ActiveFilter,
} from '~/components/seller/data_table/table_filters'
import { TableFooter, type TableMeta } from '~/components/seller/data_table/table_footer'
import { TableSearch } from '~/components/seller/data_table/table_search'
import { TableTabs, type CappedCount } from '~/components/seller/data_table/table_tabs'
import { useRowAccept } from '~/components/seller/shop_order_actions'
import { CHANNEL_LABEL } from '~/components/seller/today/day_text'
import {
  HIDEABLE_ORDER_COLUMNS,
  hideableOrderColumns,
  shopOrderColumns,
  type ShopOrderListItem,
} from '~/components/seller/shop_orders_table'
import { Button } from '~/components/ui/button'

/*
 * `/seller/{shopSlug}/orders` (docs/08 §2.5 `/orders` row, §7.2; 02 J-12 steps 2 and 4 and its
 * "Empty" row), rendered in the browser in the seller layout: the shared data table over
 * `listShopOrders`. Its props are one page of that list with its counts (`orders`) and the filters
 * the server read from the address (`filters`), so the controls show the list's real state
 * (app/controllers/seller/orders/orders_controller.ts). The sidebar's "Orders" opens the
 * new-orders tab (`status=awaiting_acceptance`, soonest deadline first), J-12's default.
 *
 * The one action on a row that changes an order is "Accept", for a role with `shop.orders.process`
 * while the shop's status opens the `orders_process` gate (`ordersProcessable`); rejecting is on
 * the order's page. With no order at all the page says orders appear at checkout, and shows no
 * controls, since there is nothing to filter; on the new-orders tab with none waiting it says so and
 * offers "All orders"; with filters that match nothing it offers to clear them; on a later page
 * whose orders have left it, it offers the first page (`emptyList`).
 */
type Props = InertiaProps<{
  orders: {
    items: ShopOrderListItem[]
    meta: TableMeta & { status_counts: Record<OrderTab, CappedCount> }
  }
  filters: ShopOrderTableState
}>

// What is left to do with a parcel, in the shop's words (06 §6.3 `parcel`).
const PARCEL_LABEL: Record<ParcelStep, Parameters<typeof t>[0]> = {
  to_pack: 'seller.orders.parcel.to_pack',
  ready_for_pickup: 'seller.orders.parcel.ready_for_pickup',
  booking_problem: 'seller.orders.parcel.booking_problem',
  on_the_way: 'seller.orders.parcel.on_the_way',
  delivery_failed: 'seller.orders.parcel.delivery_failed',
  returning: 'seller.orders.parcel.returning',
}

// The shop's own words for the tabs: "New" for the orders that wait for its answer.
const TAB_LABEL: Record<OrderTab, Parameters<typeof t>[0]> = {
  all: 'seller.orders.tab_all',
  awaiting_acceptance: 'seller.orders.tab_new',
  accepted: 'status.shop_order.accepted',
  completed: 'status.shop_order.completed',
  cancelled: 'status.shop_order.cancelled',
  rejected: 'status.shop_order.rejected',
}

const SORT_LABEL: Record<OrderSort, Parameters<typeof t>[0]> = {
  due_asc: 'seller.orders.sort_due_asc',
  due_desc: 'seller.orders.sort_due_desc',
  created_desc: 'seller.orders.sort_created_desc',
  created_asc: 'seller.orders.sort_created_asc',
  total_desc: 'seller.orders.sort_total_desc',
  total_asc: 'seller.orders.sort_total_asc',
}

const totalText = ({ total, total_is_capped: isCapped }: TableMeta) =>
  t(isCapped ? 'seller.orders.total_capped' : 'seller.orders.total', { count: total })

export default function SellerOrders({ orders, filters, current_shop: current }: Props) {
  // A later page carries a cursor in its address; 08 §7.2 offers the way back.
  const onLaterPage = usePage().url.includes('cursor=')
  const shopSlug = current?.slug ?? ''
  const { busy, controls, region, href, change, turn, reload, toControls } =
    useTableVisits<ShopOrderTableState>({
      path: urlFor('seller.orders', { shopSlug }),
      state: filters,
      query: shopOrderTableQuery,
      only: ['orders', 'filters'],
      shown: (props) => totalText((props.orders as Props['orders']).meta),
    })
  // The rows' acceptance dialog is this page's: it must outlive the table, which a refusal that
  // reads the list again can replace with the empty state (08 §7.3). After an acceptance a toast
  // says so, the list is read again and focus goes to the heading, since the row may have left it.
  const accept = useRowAccept({
    shopSlug,
    onDone: (number) => {
      toast.success(t('seller.order.accepted_done', { number }))
      reload(focusPageHeading)
    },
    reload,
  })
  const canProcess =
    current !== null &&
    can(current, 'shop.orders.process') &&
    ordersProcessable(current.status, current.suspension_mode)
  // The deadline has a column where every row has one to meet.
  const dueInColumn = filters.status === 'awaiting_acceptance'
  const onAccept = accept.press
  const columns = useMemo(
    () => shopOrderColumns({ shopSlug, canProcess, dueInColumn, onAccept }),
    [shopSlug, canProcess, dueInColumn, onAccept]
  )
  const [hidden, hide] = useHiddenColumns('orders', HIDEABLE_ORDER_COLUMNS)
  if (!current) return null

  const { items, meta } = orders
  const filtered = hasOrderFilters(filters)
  const empty =
    items.length > 0
      ? null
      : emptyList({ laterPage: onLaterPage, filtered: filtered || filters.status !== null })

  // A control that goes with its filter hands its focus to the controls, which stay.
  const changeAndLeave = (update: (state: ShopOrderTableState) => ShopOrderTableState) => {
    toControls()
    change(update)
  }

  const dates = dayRangeText(filters)
  const active: (ActiveFilter | null)[] = [
    filters.q === null
      ? null
      : {
          key: 'q',
          label: t('seller.table.search_for', { term: filters.q }),
          remove: () => changeAndLeave((state) => ({ ...state, q: null })),
        },
    filters.late === null
      ? null
      : {
          key: 'late',
          label: t(filters.late ? 'seller.orders.filter_late' : 'seller.orders.filter_on_time'),
          remove: () => changeAndLeave((state) => ({ ...state, late: null })),
        },
    filters.parcel === null
      ? null
      : {
          key: 'parcel',
          label: t(PARCEL_LABEL[filters.parcel]),
          remove: () => changeAndLeave((state) => ({ ...state, parcel: null })),
        },
    filters.cod_missing
      ? {
          key: 'cod_missing',
          label: t('seller.orders.filter_cod_missing'),
          remove: () => changeAndLeave((state) => ({ ...state, cod_missing: false })),
        }
      : null,
    // These two have no control here: the figures of the first page open the list with them.
    filters.sold
      ? {
          key: 'sold',
          label: t('seller.orders.filter_sold'),
          remove: () => changeAndLeave((state) => ({ ...state, sold: false })),
        }
      : null,
    filters.channel === null
      ? null
      : {
          key: 'channel',
          label: t(CHANNEL_LABEL[filters.channel]),
          remove: () => changeAndLeave((state) => ({ ...state, channel: null })),
        },
    dates === null
      ? null
      : {
          key: 'dates',
          label: dates,
          remove: () => changeAndLeave((state) => ({ ...state, from: null, to: null })),
        },
  ]

  const emptyState = () => {
    if (empty === 'later_page') {
      return (
        <EmptyState heading={t('seller.list.later_heading')} body={t('seller.list.later_body')}>
          <Button type="button" variant="outline" onClick={() => turn(null)}>
            {t('seller.table.first_page')}
          </Button>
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
    if (dueInColumn && !filtered) {
      return (
        <EmptyState
          heading={t('seller.orders.empty_new_heading')}
          body={t('seller.orders.empty_new_body')}
        >
          <Button
            type="button"
            variant="outline"
            onClick={() => changeAndLeave((state) => onOrderTab(state, 'all'))}
          >
            {t('seller.orders.all_orders')}
          </Button>
        </EmptyState>
      )
    }
    return (
      <EmptyState
        heading={t('seller.orders.no_match_heading')}
        body={t('seller.orders.no_match_body')}
      >
        <Button
          type="button"
          variant="outline"
          onClick={() =>
            changeAndLeave((state) =>
              withoutOrderFilters(filtered ? state : onOrderTab(state, 'all'))
            )
          }
        >
          {filtered ? t('seller.table.clear_filters') : t('seller.orders.all_orders')}
        </Button>
      </EmptyState>
    )
  }

  return (
    <>
      <Head title={t('seller.orders.page_title', { name: current.name })} />
      <div className="@container/table space-y-6">
        <header className="space-y-2">
          <h1
            tabIndex={-1}
            className="font-heading text-2xl font-semibold tracking-tight outline-none md:text-3xl"
          >
            {t('seller.orders.heading')}
          </h1>
          <p className="text-muted-foreground max-w-prose">{t('seller.orders.intro')}</p>
        </header>
        {empty !== 'first_use' && (
          <div
            ref={controls}
            role="group"
            aria-label={t('seller.table.controls')}
            tabIndex={-1}
            className="space-y-4 outline-none"
          >
            <TableTabs
              label={t('seller.orders.tabs_label')}
              current={orderTabOf(filters.status)}
              tabs={ORDER_TABS.map((key) => ({
                key,
                label: t(TAB_LABEL[key]),
                count: meta.status_counts[key],
                href: href((state) => onOrderTab(state, key)),
              }))}
              onSelect={(key) => change((state) => onOrderTab(state, key))}
            />
            <div className="flex flex-wrap items-center gap-2">
              <TableSearch
                label={t('seller.orders.search')}
                placeholder={t('seller.orders.search_short')}
                term={filters.q}
                termOf={orderSearchTerm}
                onSearch={(q, dropped) => change((state) => ({ ...state, q }), dropped)}
              />
              <TableChoiceFilter<'late' | 'on_time'>
                label={t('seller.orders.filter_delivery')}
                value={filters.late === null ? null : filters.late ? 'late' : 'on_time'}
                options={[
                  { value: 'late', label: t('seller.orders.filter_late') },
                  { value: 'on_time', label: t('seller.orders.filter_on_time') },
                ]}
                onChange={(value) =>
                  change((state) => ({
                    ...state,
                    late: value === null ? null : value === 'late',
                  }))
                }
              />
              <TableChoiceFilter
                label={t('seller.orders.filter_parcel')}
                value={filters.parcel}
                options={PARCEL_STEPS.map((value) => ({ value, label: t(PARCEL_LABEL[value]) }))}
                onChange={(parcel) => change((state) => ({ ...state, parcel }))}
              />
              <TableToggleFilter
                label={t('seller.orders.filter_cod_missing')}
                on={filters.cod_missing}
                onChange={(on) => change((state) => ({ ...state, cod_missing: on }))}
              />
              <TableDateFilter
                range={filters}
                onChange={({ from, to }) => change((state) => ({ ...state, from, to }))}
              />
              <TableSortMenu
                sort={filters.sort}
                options={orderSorts(filters.status).map((value) => ({
                  value,
                  label: t(SORT_LABEL[value]),
                }))}
                onChange={(sort) => change((state) => ({ ...state, sort }))}
              />
              <div className="ms-auto">
                <TableColumnsMenu
                  columns={hideableOrderColumns(dueInColumn)}
                  hidden={hidden}
                  onChange={hide}
                />
              </div>
            </div>
            <ActiveFilters
              filters={active.filter((filter) => filter !== null)}
              onClear={() => changeAndLeave(withoutOrderFilters)}
            />
          </div>
        )}
        {empty ? (
          emptyState()
        ) : (
          <>
            <DataTable
              label={t('seller.orders.table_label')}
              columns={columns}
              rows={items}
              rowId={(item) => item.number}
              sort={filters.sort}
              onSort={(sort) =>
                change((state) => ({
                  ...state,
                  sort: sort ?? defaultOrderSort(state.status),
                }))
              }
              hidden={hidden}
              busy={busy}
              region={region}
            />
            <TableFooter
              meta={meta}
              total={totalText(meta)}
              onLimit={(limit) => change((state) => ({ ...state, limit }))}
              onTurn={turn}
            />
          </>
        )}
      </div>
      {accept.dialog}
    </>
  )
}
