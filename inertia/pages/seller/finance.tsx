import { useMemo } from 'react'
import { Head, usePage } from '@inertiajs/react'
import { DownloadIcon } from 'lucide-react'
import { isCollectedState } from '@shared/orders/cash_state'
import { emptyList } from '@shared/ui/empty_list'
import { SALES_CHANNEL_KEYS } from '@shared/ui/sales_period'
import {
  CASH_TABS,
  cashSorts,
  defaultCashSort,
  hasCashFilters,
  onCashTab,
  shopCashFilterQuery,
  shopCashTableQuery,
  withoutCashFilters,
  type CashSort,
  type CashTab,
  type ShopCashTableState,
} from '@shared/ui/shop_cash_table'
import { orderSearchTerm } from '@shared/ui/shop_order_table'
import type { InertiaProps } from '~/types'
import { urlFor } from '~/client'
import { useTableVisits } from '~/hooks/use_table_visits'
import { t } from '~/lib/i18n'
import { EmptyState } from '~/components/common/empty_state'
import { DataTable } from '~/components/seller/data_table/data_table'
import {
  ActiveFilters,
  dayRangeText,
  TableChoiceFilter,
  TableDateFilter,
  TableSortMenu,
  type ActiveFilter,
} from '~/components/seller/data_table/table_filters'
import { TableFooter, type TableMeta } from '~/components/seller/data_table/table_footer'
import { TableSearch } from '~/components/seller/data_table/table_search'
import { TableTabs } from '~/components/seller/data_table/table_tabs'
import { CashFigures, type CashTotals } from '~/components/seller/finance/cash_figures'
import { cashOrderColumns, type CashOrderRow } from '~/components/seller/finance/cash_orders_table'
import { CASH_LABEL } from '~/components/seller/finance/cash_text'
import { Settlement } from '~/components/seller/finance/settlement'
import { CHANNEL_LABEL } from '~/components/seller/today/day_text'
import { Button } from '~/components/ui/button'

/*
 * `/seller/{shopSlug}/finance` (docs/08 §2.5 `/finance` row, §7.2; 01 FR-SHOP-017; docs/12 §9,
 * workspace part V6b), rendered in the browser in the seller layout: the cash on delivery of the
 * shop's orders, what it comes to by where it stands, and the shared data table over the orders
 * themselves. Its props are one page of them with the totals (`cash`) and the filters the server read
 * from the address (`filters`). The file has the rows of the same filters.
 *
 * What a courier has passed on, the charges, the fees and the payouts are recorded nowhere yet, and
 * the page says so (`Settlement`). The balance and the statement join it with the ledger (M7).
 */
type Props = InertiaProps<{
  cash: {
    items: CashOrderRow[]
    totals: CashTotals
    // Every order with cash, on whatever day it was collected: the tab `all`, which has no days.
    orders: number
    meta: TableMeta
    csv_too_long: boolean
  }
  filters: ShopCashTableState
}>

const SORT_LABEL: Record<CashSort, Parameters<typeof t>[0]> = {
  collected_desc: 'seller.finance.sort_collected_desc',
  collected_asc: 'seller.finance.sort_collected_asc',
  created_desc: 'seller.orders.sort_created_desc',
  created_asc: 'seller.orders.sort_created_asc',
}

const totalText = ({ total }: TableMeta) => t('seller.finance.orders', { count: total })

export default function SellerFinance({ cash, filters, current_shop: current }: Props) {
  // A later page carries a cursor in its address; 08 §7.2 offers the way back.
  const onLaterPage = usePage().url.includes('cursor=')
  const shopSlug = current?.slug ?? ''
  const { busy, controls, region, href, change, turn, toControls } =
    useTableVisits<ShopCashTableState>({
      path: urlFor('seller.finance', { shopSlug }),
      state: filters,
      query: shopCashTableQuery,
      only: ['cash', 'filters'],
      shown: (props) => totalText((props.cash as Props['cash']).meta),
    })
  const collectedOnly = isCollectedState(filters.state)
  const columns = useMemo(
    () => cashOrderColumns(shopSlug, { collectedOnly }),
    [shopSlug, collectedOnly]
  )
  if (!current) return null

  const { items, totals, orders: every, meta } = cash
  const tab: CashTab = filters.state ?? 'all'
  const filtered = hasCashFilters(filters)
  const empty =
    items.length > 0 ? null : emptyList({ laterPage: onLaterPage, filtered: filtered || every > 0 })

  // A control that goes with its filter hands its focus to the controls, which stay.
  const changeAndLeave = (update: (state: ShopCashTableState) => ShopCashTableState) => {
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
          label: t('seller.finance.collected_in', { dates }),
          remove: () => changeAndLeave((state) => ({ ...state, from: null, to: null })),
        },
  ]

  const emptyState = () => {
    if (empty === 'later_page') {
      return (
        <EmptyState heading={t('seller.list.later_heading')} body={t('seller.list.later_body')}>
          <Button
            type="button"
            variant="outline"
            className="h-11 md:h-9"
            onClick={() => turn(null)}
          >
            {t('seller.table.first_page')}
          </Button>
        </EmptyState>
      )
    }
    if (empty === 'first_use') {
      return (
        <EmptyState
          heading={t('seller.finance.empty_heading')}
          body={t('seller.finance.empty_body')}
        />
      )
    }
    return (
      <EmptyState
        heading={t('seller.finance.no_match_heading')}
        body={t(filtered ? 'seller.finance.no_match_body' : 'seller.finance.empty_state_body')}
      >
        <Button
          type="button"
          variant="outline"
          className="h-11 md:h-9"
          onClick={() =>
            changeAndLeave((state) =>
              filtered ? withoutCashFilters(state) : onCashTab(state, 'all')
            )
          }
        >
          {t(filtered ? 'seller.table.clear_filters' : 'seller.finance.all_orders')}
        </Button>
      </EmptyState>
    )
  }

  return (
    <>
      <Head title={t('seller.finance.page_title', { name: current.name })} />
      <div className="@container/table space-y-6">
        <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <div className="space-y-2">
            <h1
              tabIndex={-1}
              className="font-heading text-2xl font-semibold tracking-tight outline-none md:text-3xl"
            >
              {t('seller.finance.heading')}
            </h1>
            <p className="text-muted-foreground max-w-prose">{t('seller.finance.intro')}</p>
          </div>
          {empty !== 'first_use' && (
            <Download shopSlug={shopSlug} filters={filters} tooLong={cash.csv_too_long} />
          )}
        </header>
        {empty !== 'first_use' && (
          <>
            <CashFigures shopSlug={shopSlug} filters={filters} totals={totals} />
            <div
              ref={controls}
              role="group"
              aria-label={t('seller.table.controls')}
              tabIndex={-1}
              className="space-y-4 outline-none"
            >
              <TableTabs
                label={t('seller.finance.tabs_label')}
                current={tab}
                tabs={CASH_TABS.map((key) => ({
                  key,
                  label: t(key === 'all' ? 'seller.finance.tab_all' : CASH_LABEL[key]),
                  count: {
                    count: key === 'all' ? every : totals[key].orders,
                    is_capped: false,
                  },
                  href: href((state) => onCashTab(state, key)),
                }))}
                onSelect={(key) => change((state) => onCashTab(state, key))}
              />
              <div className="flex flex-wrap items-center gap-2">
                <TableSearch
                  label={t('seller.orders.search')}
                  placeholder={t('seller.orders.search_short')}
                  term={filters.q}
                  termOf={orderSearchTerm}
                  onSearch={(q, dropped) => change((state) => ({ ...state, q }), dropped)}
                />
                <TableChoiceFilter
                  label={t('seller.finance.filter_channel')}
                  value={filters.channel}
                  options={SALES_CHANNEL_KEYS.map((value) => ({
                    value,
                    label: t(CHANNEL_LABEL[value]),
                  }))}
                  onChange={(channel) => change((state) => ({ ...state, channel }))}
                />
                {collectedOnly && (
                  <TableDateFilter
                    range={filters}
                    onChange={({ from, to }) => change((state) => ({ ...state, from, to }))}
                  />
                )}
                <TableSortMenu
                  sort={filters.sort}
                  options={cashSorts(filters.state).map((value) => ({
                    value,
                    label: t(SORT_LABEL[value]),
                  }))}
                  onChange={(sort) => change((state) => ({ ...state, sort }))}
                />
              </div>
              <ActiveFilters
                filters={active.filter((filter) => filter !== null)}
                onClear={() => changeAndLeave(withoutCashFilters)}
              />
            </div>
          </>
        )}
        {empty ? (
          emptyState()
        ) : (
          <>
            <DataTable
              label={t('seller.finance.table_label')}
              columns={columns}
              rows={items}
              rowId={(order) => order.number}
              sort={filters.sort}
              onSort={(sort) =>
                change((state) => ({ ...state, sort: sort ?? defaultCashSort(state.state) }))
              }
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
        <Settlement />
      </div>
    </>
  )
}

// A plain link: the browser saves the file, with the name the server gives it.
function Download({
  shopSlug,
  filters,
  tooLong,
}: {
  shopSlug: string
  filters: ShopCashTableState
  tooLong: boolean
}) {
  if (tooLong) {
    return (
      <p className="text-muted-foreground max-w-60 text-sm">{t('seller.finance.csv_too_long')}</p>
    )
  }
  const query = new URLSearchParams(shopCashFilterQuery(filters)).toString()
  const path = urlFor('exportShopCash', { shopSlug })
  return (
    <Button asChild variant="outline" className="h-11 md:h-9">
      <a href={query === '' ? path : `${path}?${query}`} download>
        <DownloadIcon aria-hidden="true" />
        {t('seller.reports.csv')}
      </a>
    </Button>
  )
}
