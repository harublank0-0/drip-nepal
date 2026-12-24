import { useMemo } from 'react'
import { Head, usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { emptyList } from '@shared/ui/empty_list'
import { catalogEditable } from '@shared/ui/shop_access'
import {
  DEFAULT_PRODUCT_SORT,
  onlyArchived,
  shopProductTableQuery,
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
import { TableColumnsMenu } from '~/components/seller/data_table/table_filters'
import { TableFooter } from '~/components/seller/data_table/table_footer'
import {
  ProductListControls,
  ProductListEmpty,
  productTotalText,
  type ProductListMeta,
} from '~/components/seller/product_list_controls'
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
 * products have left it, it offers the first page (`emptyList`, 08 §8.2). The tabs, the search, the
 * sorts and these states are the stock page's too (`product_list_controls.tsx`).
 */
type Props = InertiaProps<{
  products: { items: ProductListItem[]; meta: ProductListMeta }
  filters: ShopProductTableState
  media_base: string
}>

const withoutSearch = (state: ShopProductTableState) => ({ ...state, q: null })

export default function SellerProducts({
  products,
  filters,
  media_base: mediaBase,
  current_shop: current,
}: Props) {
  // A later page carries a cursor in its address; 08 §7.2 offers the way back.
  const onLaterPage = usePage().url.includes('cursor=')
  const shopSlug = current?.slug ?? ''
  const visits = useTableVisits<ShopProductTableState>({
    path: urlFor('seller.products', { shopSlug }),
    state: filters,
    query: shopProductTableQuery,
    only: ['products', 'filters'],
    shown: (props) => productTotalText((props.products as Props['products']).meta),
  })
  const { busy, region, change, turn, reload } = visits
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
          <ProductListControls
            state={filters}
            meta={meta}
            visits={visits}
            cleared={withoutSearch}
            columns={
              <TableColumnsMenu
                columns={hideableProductColumns()}
                hidden={hidden}
                onChange={hide}
              />
            }
          />
        )}
        {notices}
        {empty ? (
          <ProductListEmpty
            why={empty}
            visits={visits}
            narrowed={filters.q !== null}
            cleared={withoutSearch}
            firstUse={
              <EmptyState
                heading={t('seller.products.empty_heading')}
                body={
                  canAdd
                    ? t('seller.products.empty_body')
                    : t('seller.products.empty_body_read_only')
                }
              />
            }
          />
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
              total={productTotalText(meta)}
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
