import { Link } from '@adonisjs/inertia/react'
import { EllipsisIcon } from 'lucide-react'
import { toast } from 'sonner'
import { formatDateTime } from '@shared/format/date'
import { formatWorkspaceNPR } from '@shared/format/money'
import { listedTotalMinor } from '@shared/ui/listed_total'
import { shopOrderActions, shownShipmentStatus } from '@shared/ui/shop_order_actions'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'
import { Button } from '~/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'
import { StatusBadge } from '~/components/common/status_badge'
import { dataTableColumns, type DataTableColumns } from '~/components/seller/data_table/columns'
import { DayAndClock } from '~/components/seller/data_table/day_and_clock'
import { LinePhoto } from '~/components/seller/line_photo'
import { AcceptRowButton } from '~/components/seller/shop_order_actions'

/*
 * The columns of the order queue, `/seller/{shopSlug}/orders` (docs/08 §2.5, §6.3, §7.2, §7.5;
 * 02 J-12 steps 2 and 4), for the shared data table (`inertia/components/seller/data_table/`). The shop
 * order's number is the row's header and its link, to its page; no row click handler. A phone
 * shows the order, its status and its total, which fit 320 px; the deadline and "Accept" sit
 * under the status there, since the columns that hold them do not show.
 *
 * With `canProcess` (the caller has `shop.orders.process` and the shop's status opens the
 * `orders_process` gate), a row that awaits acceptance has an "Accept" button, the row shortcut of
 * 08 §2.5, named with the order's number; rejecting is on the order's page. A press only asks the
 * page (`onAccept`) to open its one acceptance dialog (`useRowAccept`): the dialog is the page's,
 * not the table's, because a refusal reads the list again and the table may then be gone (a list
 * that empties shows the empty state instead), and the dialog must still say why (08 §7.3). The
 * "..." menu holds what a role that may only look can do too.
 *
 * Each row shows what `listShopOrders` answers and nothing worked out here: the number, the photo
 * and the title of its first line, when it was placed, its status with the "Late" chip beside it (a flag, never a state,
 * 08 §7.5), the deadline while it awaits acceptance, the units, the total, the COD payment's
 * status, the shipment's status, and the masked recipient (07 §5.2 rule 1: the list never carries
 * contact details). Times are Kathmandu time (`formatDateTime`).
 */
type Money = { amount_minor: number; currency: string }

export type RecipientMasked = {
  name_initial: string | null
  district: string
  phone_last4: string | null
}

export type ShopOrderListItem = {
  number: string
  order_number: string
  status: string
  placed_at: string
  acceptance_due_at: string
  late: boolean
  item_count: number
  lead_item: {
    title: string
    variant_label: string
    photo: { src: string; srcset: string } | null
  }
  // As placed; `not_supplied` is what rejected units took off it.
  total: Money
  not_supplied: Money | null
  payment: { method: string; status: string }
  shipment_status: string | null
  recipient_masked: RecipientMasked
}

// The masked recipient as one line: "S. · Kathmandu · •••• 4567", leaving out a redacted part.
export function maskedRecipientText(masked: RecipientMasked) {
  const parts = [
    masked.name_initial === null
      ? null
      : t('seller.orders.masked_initial', { initial: masked.name_initial }),
    masked.district,
    masked.phone_last4 === null
      ? null
      : t('seller.orders.masked_phone', { last4: masked.phone_last4 }),
  ]
  return parts.filter((part): part is string => part !== null).join(t('seller.orders.separator'))
}

// The order's first line, by which the shop knows it at a glance, and how many more units it has.
export function leadItemText({
  lead_item: lead,
  item_count: units,
}: Pick<ShopOrderListItem, 'lead_item' | 'item_count'>) {
  return units > 1
    ? t('seller.orders.item_and_more', { title: lead.title, count: units - 1 })
    : lead.title
}

export function LateChip() {
  return (
    <span className="border-warning bg-warning-subtle text-foreground inline-flex items-center rounded-md border px-1.5 text-xs font-medium">
      {t('seller.orders.late')}
    </span>
  )
}

// The status and late chips, and the acceptance deadline under them where no column shows it.
function StatusCell({ item, dueInColumn }: { item: ShopOrderListItem; dueInColumn: boolean }) {
  return (
    <>
      <span className="flex flex-wrap items-center gap-1.5">
        <StatusBadge entity="shop_order" state={item.status} wraps />
        {item.late && <LateChip />}
      </span>
      {item.status === 'awaiting_acceptance' && (
        <time
          dateTime={item.acceptance_due_at}
          className={cn(
            'text-muted-foreground mt-1 block text-xs',
            dueInColumn && '@2xl/table:hidden'
          )}
        >
          {t('seller.orders.accept_by_at', { time: formatDateTime(item.acceptance_due_at) })}
        </time>
      )}
    </>
  )
}

// The masked recipient on two lines: the place, which wraps rather than widen the table, then the phone.
export function MaskedRecipientLines({ masked }: { masked: RecipientMasked }) {
  const place = maskedRecipientText({ ...masked, phone_last4: null })
  return (
    <>
      <span className="block whitespace-normal">{place}</span>
      {masked.phone_last4 !== null && (
        <span className="block whitespace-nowrap">
          {t('seller.orders.masked_phone', { last4: masked.phone_last4 })}
        </span>
      )}
    </>
  )
}

// Every R1-S order is cash on delivery; a gateway state (R1.1) the map does not know shows its raw name.
export function PaymentBadge({ payment }: { payment: { status: string } }) {
  return <StatusBadge entity="cod_payment" state={payment.status} />
}

function ShipmentCell({ status }: { status: string | null }) {
  if (status === null) return <span>{t('seller.orders.no_shipment')}</span>
  return <StatusBadge entity="shipment" state={status} />
}

export function OrderLink({
  shopSlug,
  item,
}: {
  shopSlug: string
  item: Pick<ShopOrderListItem, 'number' | 'order_number'>
}) {
  return (
    <Link
      route="seller.order"
      routeParams={{ shopSlug, shopOrderNumber: item.number }}
      className="text-link font-medium underline underline-offset-4"
    >
      {/* On a narrow phone the number breaks once, before the package's own part ("-1"). */}
      <span className="whitespace-nowrap">{item.order_number}</span>
      <wbr />
      <span className="whitespace-nowrap">{item.number.slice(item.order_number.length)}</span>
    </Link>
  )
}

// Whether the row offers "Accept": the order awaits acceptance and the caller may process orders.
function offersAccept(item: ShopOrderListItem, canProcess: boolean) {
  const actions = shopOrderActions(
    { status: item.status, shipmentStatus: item.shipment_status },
    canProcess
  )
  return actions.includes('accept')
}

async function copyNumber(number: string) {
  try {
    await navigator.clipboard.writeText(number)
    toast.success(t('seller.orders.number_copied'))
  } catch {
    toast.error(t('seller.orders.number_copy_failed'))
  }
}

function RowMenu({ shopSlug, item }: { shopSlug: string; item: ShopOrderListItem }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-lg"
          aria-label={t('seller.orders.actions_for', { number: item.number })}
        >
          <EllipsisIcon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48 animate-none!">
        <DropdownMenuItem asChild className="min-h-8">
          <Link route="seller.order" routeParams={{ shopSlug, shopOrderNumber: item.number }}>
            {t('seller.orders.open')}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem className="min-h-8" onSelect={() => void copyNumber(item.number)}>
          {t('seller.orders.copy_number')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/*
 * The columns by the names the sorts use (06 §6.3): `created`, `total` and `due`, each with the
 * direction its first press asks for. The deadline is a column on the new-orders tab only, where every
 * row has one to meet and the server sorts by it (`dueInColumn`).
 */
const column = dataTableColumns<ShopOrderListItem>()

export function shopOrderColumns({
  shopSlug,
  canProcess,
  dueInColumn,
  onAccept,
}: {
  shopSlug: string
  // The caller has `shop.orders.process` and the shop's status opens the `orders_process` gate.
  canProcess: boolean
  dueInColumn: boolean
  // A row's Accept button was pressed: the page opens its one acceptance dialog (`useRowAccept`).
  onAccept: (number: string, button: HTMLElement) => void
}): DataTableColumns<ShopOrderListItem> {
  const due = column.accessor('acceptance_due_at', {
    id: 'due',
    sortDescFirst: false,
    meta: { label: t('seller.orders.column.accept_by') },
    cell: ({ row: { original: item } }) => <DayAndClock iso={item.acceptance_due_at} />,
  })
  return [
    column.display({
      id: 'order',
      meta: { label: t('seller.orders.column.order'), phone: true, rowHeader: true },
      cell: ({ row: { original: item } }) => (
        <div className="flex items-center gap-3">
          <LinePhoto photo={item.lead_item.photo} className="hidden w-10 @2xl/table:block" />
          <div className="min-w-0">
            <OrderLink shopSlug={shopSlug} item={item} />
            <p className="text-muted-foreground line-clamp-2 max-w-52 text-xs whitespace-normal">
              {leadItemText(item)}
            </p>
          </div>
        </div>
      ),
    }),
    column.accessor('placed_at', {
      id: 'created',
      sortDescFirst: true,
      meta: { label: t('seller.orders.column.placed') },
      cell: ({ row: { original: item } }) => <DayAndClock iso={item.placed_at} />,
    }),
    ...(dueInColumn ? [due] : []),
    column.display({
      id: 'status',
      meta: { label: t('seller.orders.column.status'), phone: true },
      cell: ({ row: { original: item } }) => (
        <>
          <StatusCell item={item} dueInColumn={dueInColumn} />
          {offersAccept(item, canProcess) && (
            <div className="mt-2 @2xl/table:hidden">
              <AcceptRowButton number={item.number} onPress={onAccept} />
            </div>
          )}
        </>
      ),
    }),
    column.accessor((item) => listedTotalMinor(item.total, item.not_supplied), {
      id: 'total',
      sortDescFirst: true,
      meta: { label: t('seller.orders.column.total'), phone: true, end: true },
      cell: ({ getValue, row: { original: item } }) => (
        <>
          {formatWorkspaceNPR(getValue())}
          <span className="text-muted-foreground block text-xs">
            {t('seller.orders.item_count', { count: item.item_count })}
          </span>
        </>
      ),
    }),
    column.display({
      id: 'payment',
      meta: { label: t('seller.orders.column.payment') },
      cell: ({ row: { original: item } }) => <PaymentBadge payment={item.payment} />,
    }),
    column.display({
      id: 'shipment',
      meta: { label: t('seller.orders.column.shipment') },
      cell: ({ row: { original: item } }) => (
        <ShipmentCell status={shownShipmentStatus(item.status, item.shipment_status)} />
      ),
    }),
    column.display({
      id: 'deliver_to',
      meta: { label: t('seller.orders.column.deliver_to') },
      cell: ({ row: { original: item } }) => (
        <MaskedRecipientLines masked={item.recipient_masked} />
      ),
    }),
    column.display({
      id: 'actions',
      meta: { label: t('seller.orders.column.actions'), labelHidden: true, pinned: true },
      cell: ({ row: { original: item } }) => (
        <div className="flex items-center justify-end gap-1">
          {offersAccept(item, canProcess) && (
            <AcceptRowButton number={item.number} onPress={onAccept} />
          )}
          <RowMenu shopSlug={shopSlug} item={item} />
        </div>
      ),
    }),
  ]
}

/*
 * The columns a member may hide, in the table's order. The order, its status and its total always
 * show: they are what a phone shows, and a row without them says nothing.
 */
export const HIDEABLE_ORDER_COLUMNS = [
  'created',
  'due',
  'payment',
  'shipment',
  'deliver_to',
] as const

const HIDEABLE_LABEL: Record<(typeof HIDEABLE_ORDER_COLUMNS)[number], Parameters<typeof t>[0]> = {
  created: 'seller.orders.column.placed',
  due: 'seller.orders.column.accept_by',
  payment: 'seller.orders.column.payment',
  shipment: 'seller.orders.column.shipment',
  deliver_to: 'seller.orders.column.deliver_to',
}

export const hideableOrderColumns = (dueInColumn: boolean) =>
  HIDEABLE_ORDER_COLUMNS.filter((id) => id !== 'due' || dueInColumn).map((id) => ({
    id,
    label: t(HIDEABLE_LABEL[id]),
  }))
