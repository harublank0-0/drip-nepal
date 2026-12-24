import { useMemo } from 'react'
import { Head, usePage } from '@inertiajs/react'
import { orderSearchTerm } from '@shared/ui/shop_order_table'
import {
  defaultParcelSort,
  onParcelTab,
  PARCEL_SORTS,
  PARCEL_TABS,
  shopParcelTableQuery,
  type ParcelSort,
  type ParcelTab,
  type ShopParcelTableState,
} from '@shared/ui/shop_parcel_table'
import type { InertiaProps } from '~/types'
import { urlFor } from '~/client'
import { useTableVisits } from '~/hooks/use_table_visits'
import { useHiddenColumns } from '~/lib/hidden_columns'
import { t } from '~/lib/i18n'
import { EmptyState } from '~/components/common/empty_state'
import { DataTable } from '~/components/seller/data_table/data_table'
import {
  ActiveFilters,
  TableColumnsMenu,
  TableSortMenu,
} from '~/components/seller/data_table/table_filters'
import { TableFooter, type TableMeta } from '~/components/seller/data_table/table_footer'
import { TableSearch } from '~/components/seller/data_table/table_search'
import { TableTabs, type CappedCount } from '~/components/seller/data_table/table_tabs'
import {
  HIDEABLE_PARCEL_COLUMNS,
  hideableParcelColumns,
  shopParcelColumns,
  type ShopParcelRow,
} from '~/components/seller/shop_parcels_table'
import { Button } from '~/components/ui/button'

/*
 * `/seller/{shopSlug}/delivery` (docs/08 §2.5 `/delivery` row, §7.2; 01 FR-SHOP-017; docs/12 §9,
 * workspace part V4a), rendered in the browser in the seller layout: the shared data table over
 * `listShopParcels`. Its props are one page of that list with its counts (`parcels`) and the filters
 * the server read from the address (`filters`), so the controls show the list's real state
 * (app/controllers/seller/orders/delivery_controller.ts).
 *
 * It opens on the parcels in progress, the one that has waited longest for news first. A tab holds
 * the parcels at one step, under the names the orders page uses; the one for bookings gone wrong is
 * there only while it holds any. Nothing on a row changes an order: its page does.
 */
type Props = InertiaProps<{
  parcels: {
    items: ShopParcelRow[]
    meta: TableMeta & { step_counts: Record<ParcelTab, CappedCount> }
  }
  filters: ShopParcelTableState
}>

const TAB_LABEL: Record<ParcelTab, Parameters<typeof t>[0]> = {
  all: 'seller.delivery.tab.all',
  to_pack: 'seller.orders.parcel.to_pack',
  ready_for_pickup: 'seller.orders.parcel.ready_for_pickup',
  booking_problem: 'seller.orders.parcel.booking_problem',
  on_the_way: 'seller.orders.parcel.on_the_way',
  delivery_failed: 'seller.orders.parcel.delivery_failed',
  returning: 'seller.delivery.tab.returning',
  delivered: 'seller.delivery.tab.delivered',
  returned: 'seller.delivery.tab.returned',
}

const SORT_LABEL: Record<ParcelSort, Parameters<typeof t>[0]> = {
  updated_asc: 'seller.delivery.sort_updated_asc',
  updated_desc: 'seller.delivery.sort_updated_desc',
}

const totalText = ({ total, total_is_capped: isCapped }: TableMeta) =>
  t(isCapped ? 'seller.delivery.total_capped' : 'seller.delivery.total', { count: total })

export default function SellerDelivery({ parcels, filters, current_shop: current }: Props) {
  // A later page carries a cursor in its address; 08 §7.2 offers the way back.
  const onLaterPage = usePage().url.includes('cursor=')
  const shopSlug = current?.slug ?? ''
  const { busy, controls, region, href, change, turn, toControls } =
    useTableVisits<ShopParcelTableState>({
      path: urlFor('seller.delivery', { shopSlug }),
      state: filters,
      query: shopParcelTableQuery,
      only: ['parcels', 'filters'],
      shown: (props) => totalText((props.parcels as Props['parcels']).meta),
    })
  const columns = useMemo(() => shopParcelColumns(shopSlug), [shopSlug])
  const [hidden, hide] = useHiddenColumns('delivery', HIDEABLE_PARCEL_COLUMNS)
  if (!current) return null

  const { items, meta } = parcels
  const counts = meta.step_counts
  const tab: ParcelTab = filters.step ?? 'all'
  const tabs = PARCEL_TABS.filter(
    (key) => key !== 'booking_problem' || key === tab || counts[key].count > 0
  )
  // Never a parcel of any step, so there is nothing to look through either.
  const noneYet =
    filters.q === null && !onLaterPage && PARCEL_TABS.every((key) => counts[key].count === 0)

  // A control that goes with its filter hands its focus to the controls, which stay.
  const changeAndLeave = (update: (state: ShopParcelTableState) => ShopParcelTableState) => {
    toControls()
    change(update)
  }
  const dropSearch = () => changeAndLeave((state) => ({ ...state, q: null }))

  const emptyState = () => {
    if (onLaterPage) {
      return (
        <EmptyState heading={t('seller.list.later_heading')} body={t('seller.list.later_body')}>
          <Button type="button" variant="outline" onClick={() => turn(null)}>
            {t('seller.table.first_page')}
          </Button>
        </EmptyState>
      )
    }
    if (noneYet) {
      return (
        <EmptyState
          heading={t('seller.delivery.empty_heading')}
          body={t('seller.delivery.empty_body')}
        />
      )
    }
    if (filters.q !== null) {
      return (
        <EmptyState
          heading={t('seller.delivery.no_match_heading')}
          body={t('seller.delivery.no_match_body')}
        >
          <Button type="button" variant="outline" onClick={dropSearch}>
            {t('seller.table.clear_filters')}
          </Button>
        </EmptyState>
      )
    }
    if (tab === 'all') {
      return (
        <EmptyState
          heading={t('seller.delivery.done_heading')}
          body={t('seller.delivery.done_body')}
        />
      )
    }
    return (
      <EmptyState
        heading={t('seller.delivery.empty_step_heading')}
        body={t('seller.delivery.empty_step_body')}
      >
        <Button
          type="button"
          variant="outline"
          onClick={() => changeAndLeave((state) => onParcelTab(state, 'all'))}
        >
          {t('seller.delivery.all_parcels')}
        </Button>
      </EmptyState>
    )
  }

  return (
    <>
      <Head title={t('seller.delivery.page_title', { name: current.name })} />
      <div className="@container/table space-y-6">
        <header className="space-y-2">
          <h1
            tabIndex={-1}
            className="font-heading text-2xl font-semibold tracking-tight outline-none md:text-3xl"
          >
            {t('seller.delivery.heading')}
          </h1>
          <p className="text-muted-foreground max-w-prose">{t('seller.delivery.intro')}</p>
        </header>
        {!noneYet && (
          <div
            ref={controls}
            role="group"
            aria-label={t('seller.table.controls')}
            tabIndex={-1}
            className="space-y-4 outline-none"
          >
            <TableTabs
              label={t('seller.delivery.tabs_label')}
              current={tab}
              tabs={tabs.map((key) => ({
                key,
                label: t(TAB_LABEL[key]),
                count: counts[key],
                href: href((state) => onParcelTab(state, key)),
              }))}
              onSelect={(key) => change((state) => onParcelTab(state, key))}
            />
            <div className="flex flex-wrap items-center gap-2">
              <TableSearch
                label={t('seller.orders.search')}
                placeholder={t('seller.orders.search_short')}
                term={filters.q}
                termOf={orderSearchTerm}
                onSearch={(q, dropped) => change((state) => ({ ...state, q }), dropped)}
              />
              <TableSortMenu
                sort={filters.sort}
                options={PARCEL_SORTS.map((value) => ({ value, label: t(SORT_LABEL[value]) }))}
                onChange={(sort) => change((state) => ({ ...state, sort }))}
              />
              <div className="ms-auto">
                <TableColumnsMenu
                  columns={hideableParcelColumns()}
                  hidden={hidden}
                  onChange={hide}
                />
              </div>
            </div>
            <ActiveFilters
              filters={
                filters.q === null
                  ? []
                  : [
                      {
                        key: 'q',
                        label: t('seller.table.search_for', { term: filters.q }),
                        remove: dropSearch,
                      },
                    ]
              }
              onClear={dropSearch}
            />
          </div>
        )}
        {items.length === 0 ? (
          emptyState()
        ) : (
          <>
            <DataTable
              label={t('seller.delivery.table_label')}
              columns={columns}
              rows={items}
              rowId={(parcel) => parcel.number}
              sort={filters.sort}
              onSort={(sort) =>
                change((state) => ({ ...state, sort: sort ?? defaultParcelSort(state.step) }))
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
    </>
  )
}
