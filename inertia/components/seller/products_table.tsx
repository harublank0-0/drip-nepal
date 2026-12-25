import type { ReactNode } from 'react'
import { Link } from '@adonisjs/inertia/react'
import { formatWorkspaceNPR } from '@shared/format/money'
import { t } from '~/lib/i18n'
import { StatusBadge } from '~/components/common/status_badge'
import { dataTableColumns, type DataTableColumns } from '~/components/seller/data_table/columns'
import { DayAndClock } from '~/components/seller/data_table/day_and_clock'
import { PhotoThumb } from '~/components/seller/photo_thumb'

/*
 * The columns of the products table, `/seller/{shopSlug}/products` (docs/08 §2.5, §6.3, §7.2), for
 * the shared data table (`inertia/components/seller/data_table/`). The title is the row's header and
 * its link, to the product editor; no row click handler. The photo beside it says nothing the title
 * does not, so it has no alternative text.
 *
 * Each row shows what `listShopProducts` answers: the first ready photo, the status, the price
 * range of the active variants, the units they can still sell and how many there are, and the
 * last change (Kathmandu time). A phone shows the product, its status and its menu, which fit 320
 * px, with the price and the stock under the title.
 */
type Money = { amount_minor: number; currency: string }

export type ProductListItem = {
  id: string
  public_id: string
  title: string
  status: string
  version: number
  variant_count: number
  price_min: Money | null
  price_max: Money | null
  available: number
  primary_image_keys: Record<string, string> | null
  updated_at: string
}

// A row as the table draws it: the product, and its "..." menu when it has one (`useRowMoves`).
// The menu travels with the row, so the columns are made once and an open menu stays open.
export type ProductRow = { product: ProductListItem; menu: ReactNode }

// "NPR 999", or both ends of the range. A variant costs nothing until it is priced, which it must be
// before the product can go live, so a zero says what is missing instead of a price.
function PriceText({ product: { price_min: min, price_max: max } }: { product: ProductListItem }) {
  if (min === null || max === null || max.amount_minor === 0) {
    return <span className="text-muted-foreground">{t('seller.products.no_price')}</span>
  }
  if (min.amount_minor === 0) {
    return <span className="text-muted-foreground">{t('seller.products.some_prices_missing')}</span>
  }
  if (min.amount_minor === max.amount_minor) return formatWorkspaceNPR(min.amount_minor)
  return t('seller.products.price_range', {
    min: formatWorkspaceNPR(min.amount_minor),
    max: formatWorkspaceNPR(max.amount_minor),
  })
}

const stockText = ({ available, variant_count: variants }: ProductListItem) => {
  if (variants === 0) return t('seller.products.no_variants')
  return available === 0
    ? t('seller.products.out_of_stock')
    : t('seller.products.available', { count: available })
}

// Archiving a product archives its variants (05 §6.10), so an archived one has neither a price nor a
// stock to show: a dash, read "not for sale".
function NotForSale() {
  return (
    <>
      <span aria-hidden="true">{t('seller.products.not_for_sale_mark')}</span>
      <span className="sr-only">{t('seller.products.not_for_sale')}</span>
    </>
  )
}

function ProductCell({
  shopSlug,
  mediaBase,
  product,
}: {
  shopSlug: string
  mediaBase: string
  product: ProductListItem
}) {
  return (
    <div className="flex items-start gap-3">
      <PhotoThumb
        keys={product.primary_image_keys}
        mediaBase={mediaBase}
        alt=""
        sizes="40px"
        className="size-10 shrink-0 rounded-md object-cover @max-xs/table:hidden"
      />
      <div className="min-w-0 @2xl/table:min-w-40">
        <Link
          route="seller.products.edit"
          routeParams={{ shopSlug, productId: product.id }}
          className="text-link font-medium wrap-anywhere whitespace-normal underline underline-offset-4"
        >
          {product.title}
        </Link>
        <p className="text-muted-foreground hidden text-xs @2xl/table:block">{product.public_id}</p>
        {product.status !== 'archived' && (
          <p className="mt-1 text-xs @2xl/table:hidden">
            <PriceText product={product} />
            <span className="text-muted-foreground block">{stockText(product)}</span>
          </p>
        )}
      </div>
    </div>
  )
}

/*
 * The columns by the names the sorts use (06 §6.3): `title` and `updated`, each with the direction
 * its first press asks for. The price and the stock are worked out from the variants, so the
 * server sorts by neither.
 */
const column = dataTableColumns<ProductRow>()

export function productColumns({
  shopSlug,
  mediaBase,
  withMenu,
}: {
  shopSlug: string
  // The public bucket's base URL, for the photos.
  mediaBase: string
  // The caller may move products, so rows have menus.
  withMenu: boolean
}): DataTableColumns<ProductRow> {
  const menu = column.display({
    id: 'actions',
    meta: {
      label: t('seller.products.column.actions'),
      labelHidden: true,
      phone: true,
      pinned: true,
    },
    cell: ({ row }) => <div className="flex justify-end">{row.original.menu}</div>,
  })
  return [
    column.accessor((row) => row.product.title, {
      id: 'title',
      sortDescFirst: false,
      meta: { label: t('seller.products.column.title'), phone: true, rowHeader: true },
      cell: ({ row }) => (
        <ProductCell shopSlug={shopSlug} mediaBase={mediaBase} product={row.original.product} />
      ),
    }),
    column.display({
      id: 'status',
      meta: { label: t('seller.products.column.status'), phone: true },
      cell: ({ row }) => <StatusBadge entity="product" state={row.original.product.status} wraps />,
    }),
    column.display({
      id: 'price',
      meta: { label: t('seller.products.column.price'), end: true },
      // On a tablet a range takes two lines, like the stock beside it, so every column fits.
      cell: ({ row: { original } }) =>
        original.product.status === 'archived' ? (
          <NotForSale />
        ) : (
          <span className="@max-3xl/table:whitespace-normal">
            <PriceText product={original.product} />
          </span>
        ),
    }),
    column.display({
      id: 'stock',
      meta: { label: t('seller.products.column.stock'), end: true },
      cell: ({
        row: {
          original: { product },
        },
      }) =>
        product.status === 'archived' ? (
          <NotForSale />
        ) : (
          <>
            {stockText(product)}
            {product.variant_count > 0 && (
              <span className="text-muted-foreground block text-xs">
                {t('seller.products.variant_count', { count: product.variant_count })}
              </span>
            )}
          </>
        ),
    }),
    column.accessor((row) => row.product.updated_at, {
      id: 'updated',
      sortDescFirst: true,
      meta: { label: t('seller.products.column.updated') },
      cell: ({ row }) => <DayAndClock iso={row.original.product.updated_at} />,
    }),
    ...(withMenu ? [menu] : []),
  ]
}

/*
 * The columns a member may hide, in the table's order. The product and its status always show:
 * they are what a phone shows, and a row without them says nothing. A product has no main number
 * as an order has its total, so the price can go too.
 */
export const HIDEABLE_PRODUCT_COLUMNS = ['price', 'stock', 'updated'] as const

const HIDEABLE_LABEL: Record<(typeof HIDEABLE_PRODUCT_COLUMNS)[number], Parameters<typeof t>[0]> = {
  price: 'seller.products.column.price',
  stock: 'seller.products.column.stock',
  updated: 'seller.products.column.updated',
}

export const hideableProductColumns = () =>
  HIDEABLE_PRODUCT_COLUMNS.map((id) => ({ id, label: t(HIDEABLE_LABEL[id]) }))
