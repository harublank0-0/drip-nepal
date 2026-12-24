import { useMemo } from 'react'
import { Head, usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { emptyList } from '@shared/ui/empty_list'
import { DEFAULT_PRODUCT_SORT, onlyArchived } from '@shared/ui/shop_product_table'
import {
  clearedStockFilters,
  onStockLevel,
  shopStockTableQuery,
  type ShopStockTableState,
  type StockLevelFilter,
} from '@shared/ui/shop_stock_table'
import type { InertiaProps } from '~/types'
import { urlFor } from '~/client'
import { useTableVisits } from '~/hooks/use_table_visits'
import { useHiddenColumns } from '~/lib/hidden_columns'
import { t } from '~/lib/i18n'
import { EmptyState } from '~/components/common/empty_state'
import { DataTable } from '~/components/seller/data_table/data_table'
import { TableColumnsMenu, TableToggleFilter } from '~/components/seller/data_table/table_filters'
import { TableFooter } from '~/components/seller/data_table/table_footer'
import {
  HIDEABLE_STOCK_COLUMNS,
  hideableStockColumns,
  stockColumns,
  stockGroups,
  type InventoryProduct,
} from '~/components/seller/inventory_table'
import { LowStockSetting } from '~/components/seller/low_stock_setting'
import {
  ProductListControls,
  ProductListEmpty,
  productTotalText,
  type ProductListMeta,
} from '~/components/seller/product_list_controls'
import { useStockActions } from '~/components/seller/stock_row_actions'

/*
 * `/seller/{shopSlug}/inventory`, the stock page (docs/08 §2.5 `/inventory` row, §7.2; 02 J-11),
 * rendered in the browser in the seller layout: the shared data table over `listInventory`, with
 * the variants grouped under their product. Its props are one page of that list with its counts
 * (`inventory`) and the filters the server read from the address (`filters`), so the controls show
 * the list's real state (app/controllers/seller/inventory).
 *
 * It lists the shop's products as the products page does, so the tabs, the search, the sorts and
 * the empty states are the same (`product_list_controls.tsx`), and "Running low" and "Out of stock" are
 * its own: the products with such a variant, each with all its variants. The page and its total count
 * products. Each variant's changes are in its row's menu (`useStockActions`), and what counts as
 * running low is the shop's to choose (`LowStockSetting`).
 */
type Props = InertiaProps<{
  inventory: {
    items: InventoryProduct[]
    meta: ProductListMeta & { low_stock_threshold: number }
  }
  media_base: string
  filters: ShopStockTableState
}>

const LEVEL_LABEL = {
  low_stock: 'seller.stock.running_low',
  out_of_stock: 'seller.stock.out_of_stock',
} as const

export default function SellerInventory({
  inventory,
  media_base: mediaBase,
  filters,
  current_shop: current,
}: Props) {
  const onLaterPage = usePage().url.includes('cursor=')
  const shopSlug = current?.slug ?? ''
  const { items, meta } = inventory
  const threshold = meta.low_stock_threshold
  const visits = useTableVisits<ShopStockTableState>({
    path: urlFor('seller.inventory', { shopSlug }),
    state: filters,
    query: shopStockTableQuery,
    only: ['inventory', 'filters'],
    shown: (props) => productTotalText((props.inventory as Props['inventory']).meta),
  })
  const { busy, region, change, turn, reload } = visits
  const { mayChange, menuOf, dialog } = useStockActions({ shop: current, products: items, reload })
  const columns = useMemo(
    () => stockColumns({ shopSlug, threshold, withMenu: mayChange }),
    [shopSlug, threshold, mayChange]
  )
  const [hidden, hide] = useHiddenColumns('inventory', HIDEABLE_STOCK_COLUMNS)
  if (!current) return null

  const level: StockLevelFilter | null = filters.out_of_stock
    ? 'out_of_stock'
    : filters.low_stock
      ? 'low_stock'
      : null
  const narrowed = filters.q !== null || level !== null
  const empty =
    items.length > 0
      ? null
      : emptyList({
          laterPage: onLaterPage,
          filtered: narrowed || filters.status !== null,
          onlyArchived: onlyArchived(meta.status_counts),
        })

  return (
    <>
      <Head title={t('seller.stock.page_title', { name: current.name })} />
      <div className="@container/table space-y-6">
        <header className="space-y-2">
          <h1
            tabIndex={-1}
            className="font-heading text-2xl font-semibold tracking-tight outline-none md:text-3xl"
          >
            {t('seller.stock.heading')}
          </h1>
          <p className="text-muted-foreground max-w-prose">{t('seller.stock.intro')}</p>
          <LowStockSetting
            shopSlug={shopSlug}
            threshold={threshold}
            mayChange={mayChange}
            onChanged={() => reload()}
          />
        </header>
        {empty !== 'first_use' && (
          <ProductListControls
            state={filters}
            meta={meta}
            visits={visits}
            cleared={clearedStockFilters}
            // Only the title has a header here: no column shows the product's own change.
            sortMenu="always"
            filters={
              <>
                {(['low_stock', 'out_of_stock'] as const).map((key) => (
                  <TableToggleFilter
                    key={key}
                    label={t(LEVEL_LABEL[key])}
                    on={level === key}
                    onChange={(on) => change((state) => onStockLevel(state, on ? key : null))}
                  />
                ))}
              </>
            }
            active={
              level === null
                ? []
                : [
                    {
                      key: level,
                      label: t(LEVEL_LABEL[level]),
                      without: (state) => onStockLevel(state, null),
                    },
                  ]
            }
            columns={
              <TableColumnsMenu columns={hideableStockColumns()} hidden={hidden} onChange={hide} />
            }
          />
        )}
        {empty ? (
          <ProductListEmpty
            why={empty}
            visits={visits}
            narrowed={narrowed}
            cleared={clearedStockFilters}
            noMatch={
              level === null || filters.q !== null
                ? undefined
                : level === 'out_of_stock'
                  ? {
                      heading: t('seller.stock.none_sold_out_heading'),
                      body: t('seller.stock.none_sold_out_body'),
                    }
                  : {
                      heading: t('seller.stock.none_low_heading'),
                      body: t('seller.stock.none_low_body', { count: threshold }),
                    }
            }
            firstUse={
              <EmptyState
                heading={t('seller.stock.empty_heading')}
                body={t('seller.stock.empty_body')}
              >
                <Link
                  route="seller.products"
                  routeParams={{ shopSlug }}
                  className="text-link inline-block py-3 underline underline-offset-4 md:py-1"
                >
                  {t('seller.stock.to_products')}
                </Link>
              </EmptyState>
            }
          />
        ) : (
          <>
            <DataTable
              label={t('seller.stock.table_label')}
              columns={columns}
              groups={stockGroups({ shopSlug, mediaBase }, items, menuOf)}
              rowId={(row) => row.variant.variant_id}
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
              sizeLabel={t('seller.stock.page_size')}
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
