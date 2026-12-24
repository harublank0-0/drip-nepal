import { formatDateTime, formatDayAndClock } from '@shared/format/date'
import { formatWorkspaceNPR } from '@shared/format/money'
import type { CashState } from '@shared/orders/cash_state'
import { t } from '~/lib/i18n'
import { dataTableColumns, type DataTableColumns } from '~/components/seller/data_table/columns'
import { CASH_LABEL } from '~/components/seller/finance/cash_text'
import { OrderLink } from '~/components/seller/shop_orders_table'
import type { Money } from '~/components/seller/today/day_text'

/*
 * The columns of the seller's Cash page, `/seller/{shopSlug}/finance` (docs/08 §2.5, §4.3; 01
 * FR-SHOP-017), for the shared data table: the order, which is the row's header and its link, where
 * its cash stands and since when, the courier with its tracking number, when it was placed and the
 * amount. On the tabs of collected cash the time of the collection has a column that sorts.
 *
 * A phone shows the order, where the cash stands and the amount; the day it was placed, the time of
 * the collection and the courier sit under them there.
 */
export type CashOrderRow = {
  number: string
  order_number: string
  placed_at: string
  state: CashState
  amount: Money
  courier_name: string | null
  tracking_number: string | null
  tracking_url: string | null
  collected_at: string | null
}

const Time = ({ iso }: { iso: string }) => <time dateTime={iso}>{formatDateTime(iso)}</time>

function Courier({ order }: { order: CashOrderRow }) {
  const { courier_name: name, tracking_number: number, tracking_url: url } = order
  if (name === null && number === null) return null
  return (
    <>
      {name !== null && <span className="block max-w-44 whitespace-normal">{name}</span>}
      {number !== null &&
        (url === null ? (
          <span className="block text-xs break-all">{number}</span>
        ) : (
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-link block text-xs break-all underline underline-offset-4"
          >
            {number}
            <span className="sr-only">{t('seller.order.new_tab')}</span>
          </a>
        ))}
    </>
  )
}

const column = dataTableColumns<CashOrderRow>()

// `created` and `collected` have the names their sorts use (`cashSorts`).
export function cashOrderColumns(
  shopSlug: string,
  { collectedOnly }: { collectedOnly: boolean }
): DataTableColumns<CashOrderRow> {
  return [
    column.display({
      id: 'order',
      meta: { label: t('seller.finance.column.order'), phone: true, rowHeader: true },
      cell: ({ row: { original: order } }) => (
        <>
          <OrderLink shopSlug={shopSlug} item={order} />
          <span className="text-muted-foreground block text-xs @2xl/table:hidden">
            {formatDayAndClock(order.placed_at).day}
          </span>
        </>
      ),
    }),
    column.display({
      id: 'state',
      meta: { label: t('seller.finance.column.state'), phone: true },
      cell: ({ row: { original: order } }) => (
        <>
          <span className="block whitespace-normal">{t(CASH_LABEL[order.state])}</span>
          {order.collected_at !== null && (
            <span
              className={
                collectedOnly
                  ? 'text-muted-foreground block text-xs whitespace-normal @2xl/table:hidden'
                  : 'text-muted-foreground block text-xs whitespace-normal'
              }
            >
              <Time iso={order.collected_at} />
            </span>
          )}
          <span className="text-muted-foreground block text-xs @2xl/table:hidden">
            <Courier order={order} />
          </span>
        </>
      ),
    }),
    ...(collectedOnly
      ? [
          column.accessor('collected_at', {
            id: 'collected',
            sortDescFirst: true,
            meta: { label: t('seller.finance.column.collected') },
            cell: ({ row: { original: order } }) =>
              order.collected_at === null ? null : <Time iso={order.collected_at} />,
          }),
        ]
      : []),
    column.display({
      id: 'courier',
      meta: { label: t('seller.finance.column.courier') },
      cell: ({ row: { original: order } }) => <Courier order={order} />,
    }),
    column.accessor('placed_at', {
      id: 'created',
      sortDescFirst: true,
      meta: { label: t('seller.finance.column.placed') },
      cell: ({ row: { original: order } }) => <Time iso={order.placed_at} />,
    }),
    column.display({
      id: 'amount',
      meta: { label: t('seller.finance.column.amount'), phone: true, end: true },
      cell: ({ row: { original: order } }) => (
        <span className="font-medium">{formatWorkspaceNPR(order.amount.amount_minor)}</span>
      ),
    }),
  ]
}
