import { useMemo } from 'react'
import { Head, usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { emptyList } from '@shared/ui/empty_list'
import { catalogEditable } from '@shared/ui/shop_access'
import {
  DEFAULT_PRODUCT_SORT,
  onlyArchived,
  onProductTab,
  PRODUCT_SORTS,
  productTabOf,
  shopProductTableQuery,
  shownProductTabs,
  type ProductSort,
  type ProductTab,
  type ShopProductTableState,
} from '@shared/ui/shop_product_table'
import type { InertiaProps } from '~/types'
import { urlFor } from '~/client'
import { useTableVisits } from '~/hooks/use_table_visits'
import { useHiddenColumns } from '~/lib/hidden_columns'
import { t } from '~/lib/i18n'
import { can } from '~/lib/permissions'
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
import { useRowMoves } from '~/components/seller/product_row_moves'
import {
  HIDEABLE_PRODUCT_COLUMNS,
  hideableProductColumns,
  productColumns,
  type ProductListItem,
} from '~/components/seller/products_table'
import { Button } from '~/components/ui/button'

/*
 * `/seller/{shopSlug}/products` (docs/08 §2.5 `/products` row, §7.2; 02 J-10 entry point), rendered
 * in the browser in the seller layout: the shared data table over `listShopProducts`. Its props are
 * one page of that list with its counts (`products`), the filters the server read from the address
 * (`filters`), so the controls show the list's real state, and the public photos' base URL
 * (app/controllers/seller/catalog/products_controller.ts).
 *
 * "Add product" shows for a role with `shop.products.edit` while the shop may change its catalogue
 * (`catalogEditable`, the server's own gate), and so do the moves of each row's menu
 * (`useRowMoves`). With no product at all the page says how to start, and shows no controls, since
 * there is nothing to filter; with nothing but archived products it says that and opens their tab;
 * with filters that match nothing it offers to clear them (02 J-10 "Empty"); on a later page whose
 * products have left it, it offers the first page (`emptyList`, 08 §8.2).
 */
type Props = InertiaProps<{
  products: {
    items: ProductListItem[]
    meta: TableMeta & { status_counts: Record<ProductTab, CappedCount> }
  }
  filters: ShopProductTableState
  media_base: string
}>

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

const totalText = ({ total, total_is_capped: isCapped }: TableMeta) =>
  t(isCapped ? 'seller.products.total_capped' : 'seller.products.total', { count: total })

export default function SellerProducts({
  products,
  filters,
  media_base: mediaBase,
  current_shop: current,
}: Props) {
  // A later page carries a cursor in its address; 08 §7.2 offers the way back.
  const onLaterPage = usePage().url.includes('cursor=')
  const shopSlug = current?.slug ?? ''
  const { busy, controls, region, href, change, turn, reload, toControls } =
    useTableVisits<ShopProductTableState>({
      path: urlFor('seller.products', { shopSlug }),
      state: filters,
      query: shopProductTableQuery,
      only: ['products', 'filters'],
      shown: (props) => totalText((props.products as Props['products']).meta),
    })
  const { mayMove, rowsOf, notices, dialog } = useRowMoves({ shop: current, reload })
  const columns = useMemo(
    () => productColumns({ shopSlug, mediaBase, withMenu: mayMove }),
    [shopSlug, mediaBase, mayMove]
  )
  const [hidden, hide] = useHiddenColumns('products', HIDEABLE_PRODUCT_COLUMNS)
  if (!current) return null

  const { items, meta } = products
  const canAdd = can(current, 'shop.products.edit') && catalogEditable(current.status)
  const empty =
    items.length > 0
      ? null
      : emptyList({
          laterPage: onLaterPage,
          filtered: filters.q !== null || filters.status !== null,
          onlyArchived: onlyArchived(meta.status_counts),
        })

  // A control that goes with its filter hands its focus to the controls, which stay.
  const changeAndLeave = (update: (state: ShopProductTableState) => ShopProductTableState) => {
    toControls()
    change(update)
  }
  const clearSearch = () => changeAndLeave((state) => ({ ...state, q: null }))
  const openTab = (tab: ProductTab) => changeAndLeave((state) => onProductTab(state, tab))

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
    if (empty === 'only_archived') {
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
    if (empty === 'first_use') {
      return (
        <EmptyState
          heading={t('seller.products.empty_heading')}
          body={
            canAdd ? t('seller.products.empty_body') : t('seller.products.empty_body_read_only')
          }
        />
      )
    }
    return (
      <EmptyState
        heading={t('seller.products.no_match_heading')}
        body={t('seller.products.no_match_body')}
      >
        <Button
          type="button"
          variant="outline"
          onClick={filters.q === null ? () => openTab('all') : clearSearch}
        >
          {filters.q === null ? t('seller.products.all_products') : t('seller.table.clear_filters')}
        </Button>
      </EmptyState>
    )
  }

  return (
    <>
      <Head title={t('seller.products.page_title', { name: current.name })} />
      <div className="@container/table space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2">
            <h1
              tabIndex={-1}
              className="font-heading text-2xl font-semibold tracking-tight outline-none md:text-3xl"
            >
              {t('seller.products.heading')}
            </h1>
            <p className="text-muted-foreground max-w-prose">{t('seller.products.intro')}</p>
          </div>
          {canAdd && (
            <Button asChild className="h-11 text-base md:text-sm">
              <Link route="seller.products.new" routeParams={{ shopSlug }}>
                {t('seller.products.add')}
              </Link>
            </Button>
          )}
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
              label={t('seller.products.tabs_label')}
              current={productTabOf(filters.status)}
              tabs={shownProductTabs(meta.status_counts, filters.status).map((key) => ({
                key,
                label: t(TAB_LABEL[key]),
                count: meta.status_counts[key],
                href: href((state) => onProductTab(state, key)),
              }))}
              onSelect={(key) => change((state) => onProductTab(state, key))}
            />
            <div className="flex flex-wrap items-center gap-2">
              <TableSearch
                label={t('seller.products.search_by')}
                term={filters.q}
                onSearch={(q, dropped) => change((state) => ({ ...state, q }), dropped)}
              />
              <TableSortMenu
                sort={filters.sort}
                options={PRODUCT_SORTS.map((value) => ({ value, label: t(SORT_LABEL[value]) }))}
                onChange={(sort) => change((state) => ({ ...state, sort }))}
              />
              <div className="ms-auto">
                <TableColumnsMenu
                  columns={hideableProductColumns()}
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
                        remove: clearSearch,
                      },
                    ]
              }
              onClear={clearSearch}
            />
          </div>
        )}
        {notices}
        {empty ? (
          emptyState()
        ) : (
          <>
            <DataTable
              label={t('seller.products.table_label')}
              columns={columns}
              rows={rowsOf(items)}
              rowId={(row) => row.product.id}
              sort={filters.sort}
              onSort={(sort) =>
                change((state) => ({ ...state, sort: sort ?? DEFAULT_PRODUCT_SORT }))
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
      {dialog}
    </>
  )
}
