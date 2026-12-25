import { Link } from '@adonisjs/inertia/react'
import { EllipsisIcon } from 'lucide-react'
import { toast } from 'sonner'
import { formatDateTime } from '@shared/format/date'
import { formatWorkspaceNPR } from '@shared/format/money'
import type { OrderEventSource } from '@shared/orders/event_source'
import { orderNextStep } from '@shared/ui/order_next_step'
import { t } from '~/lib/i18n'
import { Button } from '~/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'
import { StatusBadge } from '~/components/common/status_badge'
import { dataTableColumns, type DataTableColumns } from '~/components/seller/data_table/columns'
import { EVENT_BY } from '~/components/seller/event_source_label'
import { LinePhoto } from '~/components/seller/line_photo'
import { NEXT_STEP_LABEL } from '~/components/seller/next_step_label'
import {
  LateChip,
  leadItemText,
  MaskedRecipientLines,
  OrderLink,
  PaymentBadge,
  type RecipientMasked,
} from '~/components/seller/shop_orders_table'

/*
 * The columns of the delivery queue, `/seller/{shopSlug}/delivery` (docs/08 §2.5, §4.3; 01
 * FR-SHOP-017), for the shared data table. Each row is a parcel as `listShopParcels` answers it:
 * the order it belongs to, which is the row's header and its link; where the parcel stands; what
 * was last recorded, when, and by whom, so a step the courier reported is told from one the shop
 * entered itself; the courier and its tracking number; the cash it brings in; and what comes next.
 * The courier supplies no expected delivery date: "Due by" is the end of the estimate the customer
 * was shown at checkout, and "Late" says that it has passed.
 *
 * A phone shows the parcel, its status and the cash; the last news and the next step sit under the
 * status there. The next step is words: the order's page, one press away, offers the action itself
 * and the server decides it.
 */
export type ShopParcelRow = {
  number: string
  order_number: string
  order_status: string
  status: string
  item_count: number
  lead_item: {
    title: string
    variant_label: string
    photo: { src: string; srcset: string } | null
  }
  courier_name: string | null
  tracking_number: string | null
  tracking_url: string | null
  cancel_requested_at: string | null
  last_event: { event: string; by: OrderEventSource } | null
  updated_at: string
  // Null once the parcel arrived or its order ended.
  deliver_by: string | null
  late: boolean
  payment: { method: string; status: string }
  cash: { amount_minor: number; currency: string }
  recipient_masked: RecipientMasked
}

type TextKey = Parameters<typeof t>[0]

// By `shipment_events.event` (04a §11.6).
const EVENT_LABEL: Record<string, TextKey> = {
  packed: 'seller.order.event.shipment_packed',
  booking_requested: 'seller.delivery.event.booking_requested',
  booked: 'seller.order.event.shipment_booked',
  booking_failed: 'seller.delivery.event.booking_failed',
  needs_reconciliation: 'seller.delivery.event.needs_reconciliation',
  shipped: 'seller.order.event.shipment_shipped',
  picked_up: 'seller.delivery.event.picked_up',
  in_transit: 'seller.delivery.event.in_transit',
  out_for_delivery: 'seller.order.event.shipment_out_for_delivery',
  delivered: 'seller.order.event.shipment_delivered',
  delivery_failed: 'seller.order.event.shipment_delivery_failed',
  reattempt: 'seller.order.event.shipment_reattempt',
  returning: 'seller.order.event.shipment_returning',
  returned_to_origin: 'seller.order.event.shipment_returned_to_origin',
}

// What was last recorded; a parcel nothing was recorded for waits since its order was accepted.
function lastNews({ last_event: last }: ShopParcelRow) {
  if (last === null) return t('seller.order.event.shop_order_accepted')
  return t(
    Object.hasOwn(EVENT_LABEL, last.event) ? EVENT_LABEL[last.event] : 'seller.order.event.other'
  )
}

function nextText(parcel: ShopParcelRow) {
  // Asked for, not answered: until the courier does, the parcel must not be handed over.
  if (parcel.cancel_requested_at !== null) return t('seller.delivery.await_cancel')
  const next = orderNextStep({
    status: parcel.order_status,
    shipment_status: parcel.status,
    payment: parcel.payment,
  })
  return next === null ? null : t(NEXT_STEP_LABEL[next])
}

function NextStep({ parcel }: { parcel: ShopParcelRow }) {
  const text = nextText(parcel)
  if (text === null) {
    return <span className="text-muted-foreground">{t('seller.orders.next.none')}</span>
  }
  return <span className="font-medium">{text}</span>
}

// Who recorded it; an order is accepted by the shop.
const newsBy = ({ last_event: last }: ShopParcelRow) => t(EVENT_BY[last?.by ?? 'shop'])

function News({ parcel }: { parcel: ShopParcelRow }) {
  return (
    <>
      <span className="block max-w-44 whitespace-normal">{lastNews(parcel)}</span>
      <span className="text-muted-foreground block text-xs">
        <time dateTime={parcel.updated_at}>{formatDateTime(parcel.updated_at)}</time>
      </span>
      <span className="text-muted-foreground block text-xs">{newsBy(parcel)}</span>
    </>
  )
}

function StatusCell({ parcel }: { parcel: ShopParcelRow }) {
  return (
    <>
      <span className="flex flex-wrap items-center gap-1.5">
        <StatusBadge entity="shipment" state={parcel.status} wraps />
        {parcel.late && <LateChip />}
      </span>
      {parcel.deliver_by !== null && (
        <p className="text-muted-foreground mt-1 max-w-40 text-xs whitespace-normal">
          {t('seller.delivery.due_by')}{' '}
          <time dateTime={parcel.deliver_by}>{formatDateTime(parcel.deliver_by)}</time>
        </p>
      )}
      <div className="mt-1.5 space-y-1 text-xs @2xl/table:hidden">
        <p>
          <NextStep parcel={parcel} />
        </p>
        <p className="text-muted-foreground">
          {t('seller.delivery.news_line', {
            what: lastNews(parcel),
            when: formatDateTime(parcel.updated_at),
            by: newsBy(parcel),
          })}
        </p>
      </div>
    </>
  )
}

function Courier({ parcel }: { parcel: ShopParcelRow }) {
  if (parcel.courier_name === null && parcel.tracking_number === null) {
    return <span className="text-muted-foreground">{t('seller.delivery.no_courier')}</span>
  }
  return (
    <>
      {parcel.courier_name !== null && (
        <span className="block max-w-44 whitespace-normal">{parcel.courier_name}</span>
      )}
      {parcel.tracking_number !== null &&
        (parcel.tracking_url === null ? (
          <span className="block text-xs break-all">{parcel.tracking_number}</span>
        ) : (
          <a
            href={parcel.tracking_url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-link block text-xs break-all underline underline-offset-4"
          >
            {parcel.tracking_number}
            <span className="sr-only">{t('seller.order.new_tab')}</span>
          </a>
        ))}
    </>
  )
}

async function copy(text: string, done: TextKey) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(t(done))
  } catch {
    toast.error(t('seller.orders.number_copy_failed'))
  }
}

function RowMenu({ shopSlug, parcel }: { shopSlug: string; parcel: ShopParcelRow }) {
  const { number, tracking_number: tracking } = parcel
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-lg"
          aria-label={t('seller.orders.actions_for', { number })}
        >
          <EllipsisIcon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52 animate-none!">
        <DropdownMenuItem asChild className="min-h-8">
          <Link route="seller.order" routeParams={{ shopSlug, shopOrderNumber: number }}>
            {t('seller.orders.open')}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem
          className="min-h-8"
          onSelect={() => void copy(number, 'seller.orders.number_copied')}
        >
          {t('seller.orders.copy_number')}
        </DropdownMenuItem>
        {tracking !== null && (
          <DropdownMenuItem
            className="min-h-8"
            onSelect={() => void copy(tracking, 'seller.delivery.tracking_copied')}
          >
            {t('seller.delivery.copy_tracking')}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const column = dataTableColumns<ShopParcelRow>()

// `updated` has the name its sorts use (06 §6.3); its first press puts the longest wait first.
export function shopParcelColumns(shopSlug: string): DataTableColumns<ShopParcelRow> {
  return [
    column.display({
      id: 'parcel',
      meta: { label: t('seller.delivery.column.parcel'), phone: true, rowHeader: true },
      cell: ({ row: { original: parcel } }) => (
        <div className="flex items-center gap-3">
          <LinePhoto photo={parcel.lead_item.photo} className="hidden w-10 @2xl/table:block" />
          <div className="min-w-0">
            <OrderLink shopSlug={shopSlug} item={parcel} />
            <p className="text-muted-foreground line-clamp-2 max-w-52 text-xs whitespace-normal">
              {leadItemText(parcel)}
            </p>
          </div>
        </div>
      ),
    }),
    column.display({
      id: 'status',
      meta: { label: t('seller.delivery.column.status'), phone: true },
      cell: ({ row: { original: parcel } }) => <StatusCell parcel={parcel} />,
    }),
    column.display({
      id: 'next',
      meta: { label: t('seller.delivery.column.next') },
      cell: ({ row: { original: parcel } }) => (
        <span className="block max-w-40 whitespace-normal">
          <NextStep parcel={parcel} />
        </span>
      ),
    }),
    column.accessor('updated_at', {
      id: 'updated',
      sortDescFirst: false,
      meta: { label: t('seller.delivery.column.updated') },
      cell: ({ row: { original: parcel } }) => <News parcel={parcel} />,
    }),
    column.display({
      id: 'courier',
      meta: { label: t('seller.delivery.column.courier') },
      cell: ({ row: { original: parcel } }) => <Courier parcel={parcel} />,
    }),
    column.display({
      id: 'cash',
      meta: { label: t('seller.delivery.column.cash'), phone: true, end: true },
      cell: ({ row: { original: parcel } }) => (
        <>
          <span className="block">{formatWorkspaceNPR(parcel.cash.amount_minor)}</span>
          <PaymentBadge payment={parcel.payment} />
        </>
      ),
    }),
    column.display({
      id: 'deliver_to',
      meta: { label: t('seller.orders.column.deliver_to') },
      cell: ({ row: { original: parcel } }) => (
        <MaskedRecipientLines masked={parcel.recipient_masked} />
      ),
    }),
    column.display({
      id: 'actions',
      meta: { label: t('seller.orders.column.actions'), labelHidden: true, pinned: true },
      cell: ({ row: { original: parcel } }) => (
        <div className="flex justify-end">
          <RowMenu shopSlug={shopSlug} parcel={parcel} />
        </div>
      ),
    }),
  ]
}

// The columns a member may hide, in the table's order; the parcel, its status, what comes next and
// the cash always show.
export const HIDEABLE_PARCEL_COLUMNS = ['updated', 'courier', 'deliver_to'] as const

const HIDEABLE_LABEL: Record<(typeof HIDEABLE_PARCEL_COLUMNS)[number], TextKey> = {
  updated: 'seller.delivery.column.updated',
  courier: 'seller.delivery.column.courier',
  deliver_to: 'seller.orders.column.deliver_to',
}

export const hideableParcelColumns = () =>
  HIDEABLE_PARCEL_COLUMNS.map((id) => ({ id, label: t(HIDEABLE_LABEL[id]) }))
