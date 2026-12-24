import type { ReactNode } from 'react'
import type { EmptyList } from '@shared/ui/empty_list'
import {
  onProductTab,
  PRODUCT_SORTS,
  productTabOf,
  shownProductTabs,
  type ProductSort,
  type ProductTab,
  type ShopProductTableState,
} from '@shared/ui/shop_product_table'
import type { TableVisits } from '~/hooks/use_table_visits'
import { t } from '~/lib/i18n'
import { EmptyState } from '~/components/common/empty_state'
import {
  ActiveFilters,
  TableSortMenu,
  type ActiveFilter,
} from '~/components/seller/data_table/table_filters'
import type { TableMeta } from '~/components/seller/data_table/table_footer'
import { TableSearch } from '~/components/seller/data_table/table_search'
import { TableTabs, type CappedCount } from '~/components/seller/data_table/table_tabs'
import { Button } from '~/components/ui/button'

/*
 * What the products and stock pages have in common (docs/08 §2.5, §7.2): both list the shop's
 * products, by the same tabs, search and sorts (06 §6.3), so they say the same things about them.
 * Above the table, `ProductListControls`; instead of it, when the list is empty,
 * `ProductListEmpty`. Each page adds its own filter, its own words for a shop's first product, and
 * its table.
 */
export type ProductListMeta = TableMeta & { status_counts: Record<ProductTab, CappedCount> }

const TAB_LABEL: Record<ProductTab, Parameters<typeof t>[0]> = {
  all: 'seller.products.tab_all',
  published: 'status.product.published',
  draft: 'status.product.draft',
  unpublished: 'status.product.unpublished',
  pending_review: 'status.product.pending_review',
  rejected: 'status.product.rejected',
  blocked: 'status.product.blocked',
  archived: 'status.product.archived',
}

const SORT_LABEL: Record<ProductSort, Parameters<typeof t>[0]> = {
  updated_desc: 'seller.products.sort_updated_desc',
  updated_asc: 'seller.products.sort_updated_asc',
  title_asc: 'seller.products.sort_title_asc',
  title_desc: 'seller.products.sort_title_desc',
}

export const productTotalText = ({ total, total_is_capped: isCapped }: TableMeta) =>
  t(isCapped ? 'seller.products.total_capped' : 'seller.products.total', { count: total })

type ListVisits<State> = Pick<TableVisits<State>, 'controls' | 'href' | 'change' | 'toControls'>

// A control that goes with its filter hands its focus to the controls, which stay.
function changeAndLeave<State>(visits: ListVisits<State>, update: (state: State) => State) {
  visits.toControls()
  visits.change(update)
}

export function ProductListControls<State extends ShopProductTableState>({
  state,
  meta,
  visits,
  filters,
  active = [],
  cleared,
  sortMenu = 'narrow',
  columns,
}: {
  state: State
  meta: ProductListMeta
  visits: ListVisits<State>
  // The page's own filters, after the search.
  filters?: ReactNode
  // Those of them in use.
  active?: (Omit<ActiveFilter, 'remove'> & { without: (state: State) => State })[]
  // The state with no filter but the tab.
  cleared: (state: State) => State
  // Where the "Sort" menu shows: only beside a narrow table, or also where the headers leave a sort out.
  sortMenu?: 'narrow' | 'always'
  // The columns menu.
  columns: ReactNode
}) {
  const { controls, href, change } = visits
  const inUse: ActiveFilter[] = active.map(({ without, ...filter }) => ({
    ...filter,
    remove: () => changeAndLeave(visits, without),
  }))
  if (state.q !== null) {
    inUse.push({
      key: 'q',
      label: t('seller.table.search_for', { term: state.q }),
      remove: () => changeAndLeave(visits, (asked) => ({ ...asked, q: null })),
    })
  }
  return (
    <div
      ref={controls}
      role="group"
      aria-label={t('seller.table.controls')}
      tabIndex={-1}
      className="space-y-4 outline-none"
    >
      <TableTabs
        label={t('seller.products.tabs_label')}
        current={productTabOf(state.status)}
        tabs={shownProductTabs(meta.status_counts, state.status).map((key) => ({
          key,
          label: t(TAB_LABEL[key]),
          count: meta.status_counts[key],
          href: href((asked) => onProductTab(asked, key)),
        }))}
        onSelect={(key) => change((asked) => onProductTab(asked, key))}
      />
      <div className="flex flex-wrap items-center gap-2">
        <TableSearch
          label={t('seller.products.search_by')}
          term={state.q}
          onSearch={(q, dropped) => change((asked) => ({ ...asked, q }), dropped)}
        />
        {filters}
        <TableSortMenu
          always={sortMenu === 'always'}
          sort={state.sort}
          options={PRODUCT_SORTS.map((value) => ({ value, label: t(SORT_LABEL[value]) }))}
          onChange={(sort) => change((asked) => ({ ...asked, sort }))}
        />
        <div className="ms-auto">{columns}</div>
      </div>
      <ActiveFilters filters={inUse} onClear={() => changeAndLeave(visits, cleared)} />
    </div>
  )
}

export function ProductListEmpty<State extends ShopProductTableState>({
  why,
  visits,
  narrowed,
  cleared,
  noMatch,
  firstUse,
}: {
  why: EmptyList
  visits: ListVisits<State> & Pick<TableVisits<State>, 'turn'>
  // A filter besides the tab is in use, so clearing it may bring rows.
  narrowed: boolean
  cleared: (state: State) => State
  // The page's own words for filters that match nothing.
  noMatch?: { heading: string; body: string }
  firstUse: ReactNode
}) {
  const openTab = (tab: ProductTab) => changeAndLeave(visits, (state) => onProductTab(state, tab))
  if (why === 'first_use') return firstUse
  if (why === 'later_page') {
    return (
      <EmptyState heading={t('seller.list.later_heading')} body={t('seller.list.later_body')}>
        <Button type="button" variant="outline" onClick={() => visits.turn(null)}>
          {t('seller.table.first_page')}
        </Button>
      </EmptyState>
    )
  }
  if (why === 'only_archived') {
    return (
      <EmptyState
        heading={t('seller.products.only_archived_heading')}
        body={t('seller.products.only_archived_body')}
      >
        <Button type="button" variant="outline" onClick={() => openTab('archived')}>
          {t('seller.products.show_archived')}
        </Button>
      </EmptyState>
    )
  }
  return (
    <EmptyState
      heading={noMatch?.heading ?? t('seller.products.no_match_heading')}
      body={noMatch?.body ?? t('seller.products.no_match_body')}
    >
      <Button
        type="button"
        variant="outline"
        onClick={narrowed ? () => changeAndLeave(visits, cleared) : () => openTab('all')}
      >
        {narrowed ? t('seller.table.clear_filters') : t('seller.products.all_products')}
      </Button>
    </EmptyState>
  )
}
