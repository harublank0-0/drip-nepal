import { useMemo, useState } from 'react'
import { Head, usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { toast } from 'sonner'
import { stockChangesOffered } from '@shared/ui/stock'
import { DEFAULT_PAGE_SIZE, type TableQuery } from '@shared/ui/table_state'
import type { InertiaProps } from '~/types'
import { urlFor } from '~/client'
import { useHeldAdjustment } from '~/hooks/use_held_adjustment'
import { useTableVisits } from '~/hooks/use_table_visits'
import { t } from '~/lib/i18n'
import { BackToList } from '~/components/seller/data_table/back_to_list'
import { focusPageHeading } from '~/lib/page_heading'
import { can } from '~/lib/permissions'
import { Button } from '~/components/ui/button'
import { StatusBadge } from '~/components/common/status_badge'
import { DataTable } from '~/components/seller/data_table/data_table'
import { TableFooter, type TableMeta } from '~/components/seller/data_table/table_footer'
import {
  AdjustStockDialog,
  CountStockDialog,
  type StockVariant,
} from '~/components/seller/stock_dialogs'
import { stockHistoryColumns, type StockMovement } from '~/components/seller/stock_history_table'

/*
 * `/seller/{shopSlug}/inventory/{variantId}`, a variant's stock and its
 * history (docs/08 §2.5; 02 J-11 step 4; R1-S part 2f-iv-b), rendered in the
 * browser in the seller layout. Its props are the variant with its product
 * and its stock now (`variant`), one page of its movements, newest first,
 * with how many there are (`movements`), and the page size (`filters`)
 * (app/controllers/seller/inventory). The movements are the shared data
 * table's rows (stock_history_table.tsx), with its Previous and Next.
 *
 * The stock list's variant names and the product editor's stock counts
 * link here (02 J-11 "Entry points"). A role with `shop.inventory.adjust`
 * in an `active` shop gets "Adjust stock" and "Count stock", the stock
 * list's dialogs; an archived variant's stock may still be changed (05
 * §5.9). After a save a toast gives the new on-hand number and the page is
 * read again; the dialog returns focus to the button that opened it (08
 * §7.3 rule 1).
 */
type Props = InertiaProps<{
  variant: StockVariant & {
    is_default: boolean
    status: 'active' | 'archived'
    available: number
    version: number
    product: { product_id: string; public_id: string; title: string; status: string }
  }
  movements: { items: StockMovement[]; meta: TableMeta }
  filters: HistoryState
}>

const ACTION_IDS = { adjust: 'stock-history-adjust', count: 'stock-history-count' } as const

type HistoryState = { limit: number }

const historyQuery = ({ limit }: HistoryState): TableQuery =>
  limit === DEFAULT_PAGE_SIZE ? {} : { limit: String(limit) }

const changesText = ({ total, total_is_capped: isCapped }: TableMeta) =>
  t(isCapped ? 'seller.stock.changes_capped' : 'seller.stock.changes', { count: total })

export default function SellerStockHistory({
  variant,
  movements,
  filters,
  current_shop: current,
}: Props) {
  const onLaterPage = usePage().url.includes('cursor=')
  const [dialog, setDialog] = useState<'adjust' | 'count' | null>(null)
  const [open, setOpen] = useState(false)
  // Each opening mounts a fresh dialog, so it starts empty.
  const [opening, setOpening] = useState(0)
  // The key of an adjustment whose answer was lost, for the next dialog.
  const adjustingRef = useHeldAdjustment(open, (variantId) =>
    variantId === variant.variant_id ? variant.on_hand : undefined
  )
  const { busy, region, change, turn, restart, reload } = useTableVisits<HistoryState>({
    path: urlFor('seller.inventory.history', {
      shopSlug: current?.slug ?? '',
      variantId: variant.variant_id,
    }),
    state: filters,
    query: historyQuery,
    only: ['variant', 'movements', 'filters'],
    shown: (props) => changesText((props.movements as Props['movements']).meta),
  })
  const columns = useMemo(() => stockHistoryColumns(), [])
  if (!current) return null
  const mayChange = stockChangesOffered(current.status, (permission) => can(current, permission))
  const name = variant.is_default ? t('seller.stock.default_variant') : variant.label

  function openDialog(action: 'adjust' | 'count') {
    setDialog(action)
    setOpening((previous) => previous + 1)
    setOpen(true)
  }

  const dialogProps = {
    shopSlug: current.slug,
    variant,
    open,
    onOpenChange: setOpen,
    onSaved: (saved: StockVariant, onHand: number) => {
      // A count, too, ends an adjustment that may have been saved before it.
      adjustingRef.current = null
      toast.success(t('seller.stock.saved', { sku: saved.sku, on_hand: onHand }))
      // The newest changes show: an older page goes back to the first, with the page kept, so
      // focus stays on the button the dialog returned it to.
      if (onLaterPage) restart()
      else reload()
    },
    // Stale numbers (a refusal, a timeout) are read again in place, so an open dialog keeps its state.
    onStale: () => reload(),
    onCloseAutoFocus: (event: Event) => {
      // Opened from a plain button: focus goes back to it, or to the heading when a refusal has
      // taken the button away (08 §7.3 rule 1).
      event.preventDefault()
      const button = dialog && document.getElementById(ACTION_IDS[dialog])
      if (button) button.focus()
      else focusPageHeading()
    },
  }

  return (
    <>
      <Head
        title={t('seller.stock.history_page_title', { sku: variant.sku, name: current.name })}
      />
      <div className="@container/table max-w-5xl space-y-6">
        <div className="space-y-4">
          <BackToList path={urlFor('seller.inventory', { shopSlug: current.slug })}>
            {t('seller.stock.back')}
          </BackToList>
          <header className="space-y-2">
            <h1
              tabIndex={-1}
              className="font-heading text-2xl font-semibold tracking-tight break-words outline-none md:text-3xl"
            >
              {t('seller.stock.history_heading', { sku: variant.sku })}
            </h1>
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <Link
                route="seller.products.edit"
                routeParams={{ shopSlug: current.slug, productId: variant.product.product_id }}
                className="text-link underline break-words underline-offset-4 relative after:absolute after:inset-x-0 after:-inset-y-3.5 md:after:-inset-y-1"
              >
                {variant.product.title}
              </Link>
              <span>{t('seller.stock.variant_of', { name })}</span>
              <StatusBadge entity="product" state={variant.product.status} />
              {variant.status === 'archived' && (
                <span className="text-muted-foreground rounded border px-1.5 text-xs">
                  {t('seller.stock.archived')}
                </span>
              )}
            </p>
          </header>
          <dl className="bg-card grid max-w-md grid-cols-3 gap-3 rounded-md border p-4 text-sm">
            <div>
              <dt className="text-muted-foreground">{t('seller.stock.column.on_hand')}</dt>
              <dd className="text-lg tabular-nums">{variant.on_hand}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t('seller.stock.column.reserved')}</dt>
              <dd className="text-lg tabular-nums">{variant.reserved}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t('seller.stock.column.available')}</dt>
              <dd className="text-lg font-medium tabular-nums">{variant.available}</dd>
            </div>
          </dl>
          {mayChange && (
            <div className="flex flex-wrap gap-3">
              <Button
                id={ACTION_IDS.adjust}
                type="button"
                variant="outline"
                className="h-11 text-base md:h-9 md:text-sm"
                onClick={() => openDialog('adjust')}
              >
                {t('seller.stock.adjust')}
              </Button>
              <Button
                id={ACTION_IDS.count}
                type="button"
                variant="outline"
                className="h-11 text-base md:h-9 md:text-sm"
                onClick={() => openDialog('count')}
              >
                {t('seller.stock.count')}
              </Button>
            </div>
          )}
        </div>

        <section aria-labelledby="stock-history-heading" className="space-y-3">
          <h2
            id="stock-history-heading"
            className="font-heading text-xl font-semibold tracking-tight"
          >
            {t('seller.stock.history_section')}
          </h2>
          {movements.items.length > 0 ? (
            <>
              <DataTable
                label={t('seller.stock.history_table', { sku: variant.sku })}
                columns={columns}
                rows={movements.items}
                rowId={(movement) => movement.id}
                busy={busy}
                region={region}
              />
              <TableFooter
                meta={movements.meta}
                total={changesText(movements.meta)}
                onLimit={(limit) => change((state) => ({ ...state, limit }))}
                onTurn={turn}
              />
            </>
          ) : (
            <p className="text-muted-foreground text-sm">{t('seller.stock.no_history')}</p>
          )}
        </section>
      </div>
      {dialog === 'adjust' && (
        <AdjustStockDialog key={opening} intent={adjustingRef} {...dialogProps} />
      )}
      {dialog === 'count' && <CountStockDialog key={opening} {...dialogProps} />}
    </>
  )
}
