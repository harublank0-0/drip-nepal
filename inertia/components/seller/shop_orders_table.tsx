import { Link } from '@adonisjs/inertia/react'
import { router } from '@inertiajs/react'
import { toast } from 'sonner'
import { formatDateTime } from '@shared/format/date'
import { formatNPR } from '@shared/format/money'
import { shopOrderActions, shownShipmentStatus } from '@shared/ui/shop_order_actions'
import { t } from '~/lib/i18n'
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '~/components/ui/table'
import { StatusBadge } from '~/components/common/status_badge'
import {
  AcceptRowButton,
  focusPageHeading,
  useRowAccept,
} from '~/components/seller/shop_order_actions'

/*
 * The order queue of `/seller/{shopSlug}/orders` (docs/08 §2.5, §6.3, §7.2, §7.5;
 * 02 J-12 steps 2 and 4; R1-S parts 6a and 6b-i): a table from `md`, with a caption
 * and column headers, inside a labelled region that is its own scroll container and
 * is keyboard-focusable, and one card per shop order below `md`, with the same
 * fields. The shop order's number is the row's header (`<th scope="row">`) and its
 * only link, to its page; no row click handler.
 *
 * With `canProcess` (the caller has `shop.orders.process` and the shop's status
 * opens the `orders_process` gate), a row that awaits acceptance has an "Accept"
 * button, the row shortcut of 08 §2.5, named with the order's number; rejecting
 * is on the order's page. The table has an "Actions" column, its header read by
 * screen readers only, when a row on the page has the button, and a card has its
 * own button row. One acceptance dialog serves the whole list and lives outside its
 * rows, so a refusal that reads the list again, and takes the row away, still shows
 * why. After an acceptance a toast says so, the list is read again and focus goes to
 * the page's heading, since the row may have left the filtered list (08 §7.3 rule 1).
 *
 * Each row shows what `listShopOrders` answers and nothing worked out here: the
 * number and its order's, when it was placed, its status with the "Late" chip
 * beside it (a flag, never a state, 08 §7.5), the deadline while it awaits
 * acceptance, the units, the total, the COD payment's status, the shipment's
 * status, and the masked recipient (07 §5.2 rule 1: the list never carries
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
  total: Money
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

export function LateChip() {
  return (
    <span className="border-warning bg-warning-subtle text-foreground inline-flex items-center rounded-md border px-1.5 text-xs font-medium">
      {t('seller.orders.late')}
    </span>
  )
}

// The status and late chips; on the desktop table, the acceptance deadline under them.
function StatusCell({ item, withDue = false }: { item: ShopOrderListItem; withDue?: boolean }) {
  return (
    <>
      <span className="flex flex-wrap items-center gap-1.5">
        <StatusBadge entity="shop_order" state={item.status} />
        {item.late && <LateChip />}
      </span>
      {withDue && item.status === 'awaiting_acceptance' && (
        <time
          dateTime={item.acceptance_due_at}
          className="text-muted-foreground mt-1 block text-xs"
        >
          {t('seller.orders.accept_by_at', { time: formatDateTime(item.acceptance_due_at) })}
        </time>
      )}
    </>
  )
}

// The masked recipient on two lines for the desktop table: the place, then the phone.
function MaskedRecipientLines({ masked }: { masked: RecipientMasked }) {
  const place = maskedRecipientText({ ...masked, phone_last4: null })
  return (
    <>
      <span className="block whitespace-nowrap">{place}</span>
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

// The acceptance deadline; the cards show it only while the shop order awaits acceptance.
function DueCell({ item }: { item: ShopOrderListItem }) {
  return <time dateTime={item.acceptance_due_at}>{formatDateTime(item.acceptance_due_at)}</time>
}

function OrderLink({ shopSlug, item }: { shopSlug: string; item: ShopOrderListItem }) {
  return (
    <Link
      route="seller.order"
      routeParams={{ shopSlug, shopOrderNumber: item.number }}
      className="text-link font-medium underline-offset-4 hover:underline"
    >
      {item.number}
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

// An acceptance from a row: a toast, the list read again, then the heading, since the row may have left it.
function accepted(number: string) {
  toast.success(t('seller.order.accepted_done', { number }))
  router.reload({ onFinish: focusPageHeading })
}

export function ShopOrdersTable({
  shopSlug,
  orders,
  canProcess,
}: {
  shopSlug: string
  orders: ShopOrderListItem[]
  // The caller has `shop.orders.process` and the shop's status opens the `orders_process` gate.
  canProcess: boolean
}) {
  const withActions = orders.some((item) => offersAccept(item, canProcess))
  // One acceptance dialog for the whole list, outside its rows (`useRowAccept`).
  const accept = useRowAccept({ shopSlug, onDone: accepted })
  return (
    <>
      <div
        role="region"
        aria-label={t('seller.orders.table_label')}
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrolling table region is keyboard-focusable (docs/08 §6.3)
        tabIndex={0}
        className="hidden overflow-x-auto rounded-md border md:block"
      >
        {/* ui/table's Table adds its own scroll container, so the table element is written here. */}
        <table className="w-full caption-bottom text-sm">
          <caption className="sr-only">{t('seller.orders.table_label')}</caption>
          <TableHeader className="bg-muted/50">
            <TableRow>
              <TableHead scope="col">{t('seller.orders.column.order')}</TableHead>
              <TableHead scope="col">{t('seller.orders.column.placed')}</TableHead>
              <TableHead scope="col">{t('seller.orders.column.status')}</TableHead>
              <TableHead scope="col" className="text-end">
                {t('seller.orders.column.total')}
              </TableHead>
              <TableHead scope="col">{t('seller.orders.column.payment')}</TableHead>
              <TableHead scope="col">{t('seller.orders.column.shipment')}</TableHead>
              <TableHead scope="col">{t('seller.orders.column.deliver_to')}</TableHead>
              {withActions && (
                <TableHead scope="col">
                  <span className="sr-only">{t('seller.orders.column.actions')}</span>
                </TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {orders.map((item) => (
              <TableRow key={item.number}>
                {/* The shop order's number names its row (WCAG 1.3.1). */}
                <TableHead scope="row" className="h-auto py-2 font-normal">
                  <OrderLink shopSlug={shopSlug} item={item} />
                  <p className="text-muted-foreground text-xs">
                    {t('seller.orders.order_of', { number: item.order_number })}
                  </p>
                </TableHead>
                <TableCell>
                  <time dateTime={item.placed_at}>{formatDateTime(item.placed_at)}</time>
                </TableCell>
                <TableCell>
                  <StatusCell item={item} withDue />
                </TableCell>
                <TableCell className="text-end tabular-nums">
                  {formatNPR(item.total.amount_minor)}
                  <span className="text-muted-foreground block text-xs">
                    {t('seller.orders.item_count', { count: item.item_count })}
                  </span>
                </TableCell>
                <TableCell>
                  <PaymentBadge payment={item.payment} />
                </TableCell>
                <TableCell>
                  <ShipmentCell status={shownShipmentStatus(item.status, item.shipment_status)} />
                </TableCell>
                <TableCell>
                  <MaskedRecipientLines masked={item.recipient_masked} />
                </TableCell>
                {withActions && (
                  <TableCell>
                    {offersAccept(item, canProcess) && (
                      <AcceptRowButton number={item.number} onPress={accept.press} />
                    )}
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </table>
      </div>

      <ul className="space-y-3 md:hidden" aria-label={t('seller.orders.table_label')}>
        {orders.map((item) => (
          <li key={item.number} className="space-y-2 rounded-md border p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <OrderLink shopSlug={shopSlug} item={item} />
                <p className="text-muted-foreground text-xs">
                  {t('seller.orders.order_of', { number: item.order_number })}
                </p>
              </div>
              <StatusCell item={item} />
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              <dt className="text-muted-foreground">{t('seller.orders.column.placed')}</dt>
              <dd>
                <time dateTime={item.placed_at}>{formatDateTime(item.placed_at)}</time>
              </dd>
              {item.status === 'awaiting_acceptance' && (
                <>
                  <dt className="text-muted-foreground">{t('seller.orders.column.accept_by')}</dt>
                  <dd>
                    <DueCell item={item} />
                  </dd>
                </>
              )}
              <dt className="text-muted-foreground">{t('seller.orders.column.items')}</dt>
              <dd className="tabular-nums">{item.item_count}</dd>
              <dt className="text-muted-foreground">{t('seller.orders.column.total')}</dt>
              <dd className="tabular-nums">{formatNPR(item.total.amount_minor)}</dd>
              <dt className="text-muted-foreground">{t('seller.orders.column.payment')}</dt>
              <dd>
                <PaymentBadge payment={item.payment} />
              </dd>
              <dt className="text-muted-foreground">{t('seller.orders.column.shipment')}</dt>
              <dd>
                <ShipmentCell status={shownShipmentStatus(item.status, item.shipment_status)} />
              </dd>
              <dt className="text-muted-foreground">{t('seller.orders.column.deliver_to')}</dt>
              <dd className="break-words">{maskedRecipientText(item.recipient_masked)}</dd>
            </dl>
            {offersAccept(item, canProcess) && (
              <div className="pt-1">
                <AcceptRowButton number={item.number} onPress={accept.press} />
              </div>
            )}
          </li>
        ))}
      </ul>
      {accept.dialog}
    </>
  )
}
