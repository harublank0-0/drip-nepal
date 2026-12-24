import type { ReactNode } from 'react'
import { Link } from '@adonisjs/inertia/react'
import { formatDateTime } from '@shared/format/date'
import { isRunningLow, isSoldOut } from '@shared/ui/shop_stock_table'
import { movementDelta } from '@shared/ui/stock'
import { t } from '~/lib/i18n'
import { StatusBadge } from '~/components/common/status_badge'
import { dataTableColumns, type DataTableColumns } from '~/components/seller/data_table/columns'
import type { TableGroup } from '~/components/seller/data_table/data_table'
import { REASON_LABEL, type StockVariant } from '~/components/seller/stock_dialogs'

/*
 * The rows and columns of the stock table, `/seller/{shopSlug}/inventory` (docs/08 §2.5, §6.3,
 * §7.2; 02 J-11 step 1), for the shared data table (`inertia/components/seller/data_table/`): one
 * group per product, headed by its title, which links to the product editor, then its variants,
 * the active ones first and the archived ones that still hold stock after them, marked "Archived"
 * (docs/05 §5.9). A product with no variant to show says how to add one (02 J-11 "Empty").
 *
 * A variant's name is its row's header and links to its stock history. A sold-out one says "Out of
 * stock" beside its 0, since the filter of that name lists every variant of the products it finds.
 * A phone shows the variant, what is available and its menu, which fit 320 px, with the SKU and
 * the two numbers behind "available" under the name; the last change is a tap away, on the history.
 */
export type InventoryVariant = StockVariant & {
  is_default: boolean
  status: 'active' | 'archived'
  available: number
  version: number
  last_movement: {
    kind: string
    reason_code: string
    on_hand_delta: number
    reserved_delta: number
    created_at: string
  } | null
}

export type InventoryProduct = {
  product_id: string
  public_id: string
  title: string
  status: string
  updated_at: string
  variants: InventoryVariant[]
}

// A row as the table draws it: the variant, and its "..." menu when it has one (`useStockActions`).
export type StockRow = { variant: InventoryVariant; menu: ReactNode }

const KIND_LABEL: Record<string, Parameters<typeof t>[0]> = {
  reserve: 'seller.stock.kind.reserve',
  release: 'seller.stock.kind.release',
  commit: 'seller.stock.kind.commit',
  ship: 'seller.stock.kind.ship',
  return_restock: 'seller.stock.kind.return_restock',
  rto_restock: 'seller.stock.kind.rto_restock',
  stocktake: 'seller.stock.kind.stocktake',
  correction: 'seller.stock.kind.correction',
}

// What a movement was: its kind, or an adjustment's reason (the stock history shares it).
export function movementWhat(movement: { kind: string; reason_code: string }) {
  return movement.kind === 'adjustment'
    ? REASON_LABEL[movement.reason_code]
      ? t(REASON_LABEL[movement.reason_code])
      : movement.reason_code
    : KIND_LABEL[movement.kind]
      ? t(KIND_LABEL[movement.kind])
      : movement.kind
}

// "Received stock, +5 on hand", from the kind or an adjustment's reason; no number when none moved.
function changeText(movement: NonNullable<InventoryVariant['last_movement']>) {
  const what = movementWhat(movement)
  const moved = movementDelta(movement)
  if (!moved) return what
  const signed = moved.delta > 0 ? `+${moved.delta}` : `${moved.delta}`
  return moved.column === 'on_hand'
    ? t('seller.stock.change_on_hand', { what, delta: signed })
    : t('seller.stock.change_reserved', { what, delta: signed })
}

function LastChange({ variant }: { variant: InventoryVariant }) {
  const movement = variant.last_movement
  if (!movement) return <span className="text-muted-foreground">{t('seller.stock.no_change')}</span>
  return (
    <>
      {changeText(movement)}
      <span className="text-muted-foreground block text-xs">
        {formatDateTime(movement.created_at)}
      </span>
    </>
  )
}

function VariantCell({ shopSlug, variant }: { shopSlug: string; variant: InventoryVariant }) {
  return (
    <div className="@2xl/table:ps-4">
      <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
        <Link
          route="seller.inventory.history"
          routeParams={{ shopSlug, variantId: variant.variant_id }}
          className="text-link wrap-anywhere whitespace-normal underline underline-offset-4"
        >
          {variant.is_default ? t('seller.stock.default_variant') : variant.label}
          <span className="sr-only"> {t('seller.stock.history_link', { sku: variant.sku })}</span>
        </Link>
        {variant.status === 'archived' && (
          <span className="text-muted-foreground rounded border px-1.5 text-xs">
            {t('seller.stock.archived')}
          </span>
        )}
      </span>
      <span className="text-muted-foreground mt-1 block text-xs @2xl/table:hidden">
        <span className="block wrap-anywhere">{variant.sku}</span>
        {t('seller.stock.held', { on_hand: variant.on_hand, reserved: variant.reserved })}
      </span>
    </div>
  )
}

function ProductHeader({ shopSlug, product }: { shopSlug: string; product: InventoryProduct }) {
  return (
    <>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Link
          route="seller.products.edit"
          routeParams={{ shopSlug, productId: product.product_id }}
          className="text-link font-medium wrap-anywhere underline underline-offset-4"
        >
          {product.title}
        </Link>
        <StatusBadge entity="product" state={product.status} />
        <span className="text-muted-foreground text-xs">{product.public_id}</span>
      </span>
      {product.variants.length === 0 && (
        <span className="text-muted-foreground mt-1 block">{t('seller.stock.no_variants')}</span>
      )}
    </>
  )
}

export const stockGroups = (
  shopSlug: string,
  products: InventoryProduct[],
  menuOf: (variant: InventoryVariant) => ReactNode
): TableGroup<StockRow>[] =>
  products.map((product) => ({
    id: product.product_id,
    header: <ProductHeader shopSlug={shopSlug} product={product} />,
    rows: product.variants.map((variant) => ({ variant, menu: menuOf(variant) })),
  }))

/*
 * The first column sorts, by the product's title, which heads each group (06 §6.3): the numbers
 * are the variants' own, and the list is sorted by product.
 */
const column = dataTableColumns<StockRow>()

export function stockColumns({
  shopSlug,
  withMenu,
}: {
  shopSlug: string
  // The caller may change stock, so rows have menus.
  withMenu: boolean
}): DataTableColumns<StockRow> {
  const number = (id: 'on_hand' | 'reserved') =>
    column.display({
      id,
      meta: { label: t(`seller.stock.column.${id}`), end: true },
      cell: ({ row }) => row.original.variant[id],
    })
  const menu = column.display({
    id: 'actions',
    meta: { label: t('seller.stock.column.actions'), labelHidden: true, phone: true, pinned: true },
    cell: ({ row }) => <div className="flex justify-end">{row.original.menu}</div>,
  })
  return [
    column.accessor((row) => row.variant.label, {
      id: 'title',
      sortDescFirst: false,
      meta: { label: t('seller.stock.column.product'), phone: true, rowHeader: true },
      cell: ({ row }) => <VariantCell shopSlug={shopSlug} variant={row.original.variant} />,
    }),
    column.display({
      id: 'sku',
      meta: { label: t('seller.stock.column.sku') },
      cell: ({ row }) => (
        <span className="text-xs wrap-anywhere whitespace-normal tabular-nums">
          {row.original.variant.sku}
        </span>
      ),
    }),
    number('on_hand'),
    number('reserved'),
    column.display({
      id: 'available',
      meta: { label: t('seller.stock.column.available'), end: true, phone: true },
      cell: ({
        row: {
          original: { variant },
        },
      }) => (
        <>
          <span className="font-medium">{variant.available}</span>
          {isSoldOut(variant) && (
            <span className="text-destructive block text-xs">{t('seller.stock.out_of_stock')}</span>
          )}
          {isRunningLow(variant) && (
            <span className="text-warning block text-xs">{t('seller.stock.running_low')}</span>
          )}
        </>
      ),
    }),
    column.display({
      id: 'last_change',
      meta: { label: t('seller.stock.column.last_change') },
      cell: ({ row }) => (
        <span className="whitespace-normal">
          <LastChange variant={row.original.variant} />
        </span>
      ),
    }),
    ...(withMenu ? [menu] : []),
  ]
}

/*
 * The columns a member may hide, in the table's order. The variant and what is available always
 * show: they are what a phone shows, and what the page is for.
 */
export const HIDEABLE_STOCK_COLUMNS = ['sku', 'on_hand', 'reserved', 'last_change'] as const

export const hideableStockColumns = () =>
  HIDEABLE_STOCK_COLUMNS.map((id) => ({ id, label: t(`seller.stock.column.${id}`) }))
