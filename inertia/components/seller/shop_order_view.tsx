import { MapPinIcon, PhoneIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { mapsUrl, type LocationPin } from '@shared/location/pin'
import { formatDateTime } from '@shared/format/date'
import { formatWorkspaceNPR } from '@shared/format/money'
import type { OrderEventSource } from '@shared/orders/event_source'
import { orderNextStep, type OrderNextStep } from '@shared/ui/order_next_step'
import {
  codOutcomes,
  courierActions,
  fulfillmentActions,
  mainOrderAction,
  offersItemRejection,
  offersPhoneConfirmation,
  shopOrderActions,
  shownShipmentStatus,
  type CourierAction,
  type CourierSettingsView,
  type FulfillmentAction,
  type MainOrderAction,
  type ShopOrderAction,
} from '@shared/ui/shop_order_actions'
import { urlFor } from '~/client'
import { t } from '~/lib/i18n'
import { listPlaces } from '~/lib/list_places'
import { BackToList } from '~/components/seller/data_table/back_to_list'
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '~/components/ui/table'
import { StatusBadge } from '~/components/common/status_badge'
import { EVENT_BY } from '~/components/seller/event_source_label'
import { LinePhoto } from '~/components/seller/line_photo'
import { NEXT_STEP_LABEL } from '~/components/seller/next_step_label'
import { OrderActionBar } from '~/components/seller/order_action_button'
import { OrderComments, type OrderCommentsProp } from '~/components/seller/order_comments'
import { PrintLabelButton } from '~/components/seller/parcel_label'
import { ParcelProgress } from '~/components/seller/parcel_progress'
import { OrderActionButtons, type OrderOutcome } from '~/components/seller/shop_order_actions'
import {
  CourierShipmentActions,
  CourierShipmentNote,
  type CourierOutcome,
} from '~/components/seller/courier_shipment_actions'
import {
  FulfillmentActions,
  type CashView,
  type FulfillmentOutcome,
  type ParcelLine,
} from '~/components/seller/fulfillment_actions'
import {
  LateChip,
  PaymentBadge,
  maskedRecipientText,
  type RecipientMasked,
} from '~/components/seller/shop_orders_table'

/*
 * The seller's order page content (docs/08 §2.5 `/orders/{shopOrderNumber}` row;
 * 02 J-12 steps 3 to 5, AC-J12-02; 07 §5.2; R1-S parts 6a, 6b-i and 6b-ii). The shop order
 * is the `order` prop, exactly what `getShopOrder` answers (`shopOrderSellerJson`):
 * nothing is worked out here, not a total, not the cash to collect and not whether
 * the recipient may be shown. Accepting and rejecting are the header's buttons
 * (shop_order_actions.tsx), offered by `shopOrderActions` when the page says the
 * caller may process orders (`canProcess`); the page reads the order again after
 * one and shows the toast (`onProcessed`). A guest order still `pending` also offers
 * "Record phone confirmation" (`offersPhoneConfirmation`, R1-S part 6b-ii). The Shipment
 * section offers the courier booking (R1-S part 6c-ii, `courierActions`) and the shop's own
 * shipment steps (R1-S part 6d-i, `fulfillmentActions`, fulfillment_actions.tsx).
 *
 * - A link back to the list, then the heading "Order {number}", which takes focus
 *   after a visit (`tabIndex={-1}`; the layout's heading focus, 08 §9.1), with the
 *   parent order's number and the placement time in Kathmandu (`formatDateTime`);
 *   the status badge with the "Late" chip (08 §7.5), the deadline while it awaits
 *   acceptance, and the customer check of OD-57 (`verification.status`; "Confirmed by
 *   phone" with its time once the shop recorded it), with, for a guest order still
 *   `pending` that is open and a caller who may process orders, the reminder to call
 *   before booking a courier, with the number to call; what comes next (`orderNextStep`);
 *   then the buttons "Accept order", "Record phone confirmation" and "Reject order" for the
 *   actions the order offers.
 * - The page's one main action (`mainOrderAction`), whichever part it belongs to, is the
 *   filled button, and on a phone stands in a bar at the bottom (order_action_button.tsx).
 * - What is in the parcel, who it goes to and the customer's note come first; where the page is
 *   wide they stand in a narrower column, beside the shipment and the comments.
 * - The lines (photo, title, label, quantity and unit price, how many the shop rejected, SKU,
 *   line total), then the shipping fee, the total and, while the COD payment waits
 *   for collection and the shop order is not cancelled or rejected, the cash to
 *   collect.
 * - The customer's note, as plain text, when the server sent it: it follows the
 *   recipient's rule (07 §5.2), so it is null outside the window, for a `viewer` and
 *   when there is none, and then nothing is shown, not even its heading.
 * - The shipment: how far it is (parcel_progress.tsx), its status, courier, tracking number and
 *   link (https only, the server's lock; a new tab), attempts and times; or that nothing has shipped. Above
 *   them, for a caller who may process orders, the buttons of the steps the parcel
 *   allows: on a parcel the shop ships itself, mark packed or shipped, delivered or
 *   failed, try again or send it back, correct the tracking; on either path, confirm it
 *   came back and record the cash (R1-S part 6d-ii); outlined after "Book Nepal Can
 *   Move", which stays the main action there. A
 *   manual shipment that is still `pending` or `packed` when its shop order was
 *   rejected or cancelled keeps that status in the data (05 §6.3), but is no parcel
 *   any more: the section says nothing was shipped (`shownShipmentStatus`).
 * - The recipient: name, phone and address when the server sent them; otherwise
 *   the masked form and one sentence why: the role, for a member who never sees
 *   contact (`viewer`), else the window of 07 §5.2. Under it "Print label" (parcel_label.tsx),
 *   while the parcel is with the shop.
 * - The history of this shop order's own events (none of the order's) at the foot of the
 *   shipment, closed on its last step; opened, oldest first, each a line, a time and who
 *   recorded it: a step the courier reported is told from one the shop entered.
 * - The comments (order_comments.tsx): the team's notes, and what the shop and its courier write
 *   to each other about the parcel.
 */
type Money = { amount_minor: number; currency: string }

export type SellerShopOrder = {
  number: string
  order_number: string
  status: string
  placed_at: string
  acceptance_due_at: string
  late: boolean
  // The estimate the customer was shown; `deliver_by` is its end, null once that no longer matters.
  est_min_days: number
  est_max_days: number
  deliver_by: string | null
  items: {
    id: string
    title: string
    variant_label: string
    sku: string
    quantity: number
    rejected_quantity: number
    // The units the live shipment carries; null while it lists none (R1-S part 6d-ii).
    shipped_quantity: number | null
    unit_price: Money
    line_total: Money
    photo: { src: string; srcset: string } | null
  }[]
  shipping_fee: Money
  total: Money
  // Null outside the recipient's rule (07 §5.2), as well as when the customer left none.
  customer_note: string | null
  payment: { method: string; status: string; amount_due: Money }
  shipment: {
    status: string
    courier_name: string | null
    tracking_number: string | null
    tracking_url: string | null
    attempt_count: number
    shipped_at: string | null
    delivered_at: string | null
    // The reference the courier was sent, a cancellation asked, why a booking failed (6c-ii).
    courier_reference: string | null
    cancel_requested_at: string | null
    cancel_requested_by: string | null
    cancellation_recordable: boolean
    booking_failure: { code: string | null; fields: string[] } | null
  } | null
  timeline: { type: string; at: string; by: OrderEventSource }[]
  verification: {
    status: string
    method: string | null
    verified_at: string | null
    // A guest order, which the shop confirms by phone before booking (R1-S part 6b-ii).
    phone_confirmation_required: boolean
  }
  recipient: {
    name: string
    phone: string
    address: {
      province: string
      district: string
      local_level: string
      ward_no: number
      area_tole: string
      street_landmark: string | null
      // The customer's delivery pin, when they added one (04a §11.1).
      location: LocationPin | null
    }
  } | null
  recipient_masked: RecipientMasked
}

// As the customer read it at checkout (`estimateLabel`), and when it runs out.
function deliveryEstimate(min: number, max: number, by: string) {
  const time = formatDateTime(by)
  if (min === max) return t('seller.order.estimate_exact', { days: max, time })
  return min === 0
    ? t('seller.order.estimate_within', { days: max, time })
    : t('seller.order.estimate', { min, max, time })
}

const ENDED: ReadonlySet<string> = new Set(['cancelled', 'rejected'])

// The line an event type is shown as; a type without a line of its own gets a general one.
const EVENT_LABEL: Record<string, Parameters<typeof t>[0]> = {
  'shop_order.placed': 'seller.order.event.shop_order_placed',
  'shop_order.accepted': 'seller.order.event.shop_order_accepted',
  'shop_order.items_rejected': 'seller.order.event.shop_order_items_rejected',
  'shop_order.rejected': 'seller.order.event.shop_order_rejected',
  'shop_order.cancelled': 'seller.order.event.shop_order_cancelled',
  'shop_order.cancellation_requested': 'seller.order.event.shop_order_cancellation_requested',
  'shop_order.cancellation_declined': 'seller.order.event.shop_order_cancellation_declined',
  'shipment.packed': 'seller.order.event.shipment_packed',
  'shipment.booked': 'seller.order.event.shipment_booked',
  'shipment.shipped': 'seller.order.event.shipment_shipped',
  'shipment.out_for_delivery': 'seller.order.event.shipment_out_for_delivery',
  'shipment.tracking_updated': 'seller.order.event.shipment_tracking_updated',
  'shipment.delivered': 'seller.order.event.shipment_delivered',
  'shipment.delivery_failed': 'seller.order.event.shipment_delivery_failed',
  'shipment.reattempt': 'seller.order.event.shipment_reattempt',
  'shipment.returning': 'seller.order.event.shipment_returning',
  'shipment.returned_to_origin': 'seller.order.event.shipment_returned_to_origin',
  'payment.cod_collected': 'seller.order.event.payment_cod_collected',
  'shop_order.completed': 'seller.order.event.shop_order_completed',
  'payment.cod_not_collected': 'seller.order.event.payment_cod_not_collected',
}

// What the status and the parcel's badge already say is no step of the seller's.
const NO_STEP: ReadonlySet<OrderNextStep> = new Set(['on_the_way', 'returning'])

const eventLabel = (type: string) =>
  t(Object.hasOwn(EVENT_LABEL, type) ? EVENT_LABEL[type] : 'seller.order.event.other')

const VERIFICATION_LABEL: Record<string, Parameters<typeof t>[0]> = {
  pending: 'seller.order.verification_status.pending',
  verified: 'seller.order.verification_status.verified',
  review_required: 'seller.order.verification_status.review_required',
  failed: 'seller.order.verification_status.failed',
}

function Section({ id, heading, children }: { id: string; heading: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="bg-card space-y-3 rounded-md border p-4">
      <h2 id={id} className="font-heading text-base leading-snug font-medium">
        {heading}
      </h2>
      {children}
    </section>
  )
}

function Rejected({ count }: { count: number }) {
  if (count === 0) return null
  return <p className="text-muted-foreground text-xs">{t('seller.order.rejected', { count })}</p>
}

function Items({ order }: { order: SellerShopOrder }) {
  const cashDue = order.payment.status === 'awaiting_collection' && !ENDED.has(order.status)
  // What rejected units took off the cash (05 §3.6); an order that ended is paid nothing at all.
  const rejectedMinor = ENDED.has(order.status)
    ? 0
    : order.total.amount_minor - order.payment.amount_due.amount_minor
  return (
    <Section id="order-items" heading={t('seller.order.items_heading')}>
      <div
        role="region"
        aria-label={t('seller.order.items_table', { number: order.number })}
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrolling table region is keyboard-focusable (docs/08 §6.3)
        tabIndex={0}
        className="overflow-x-auto"
      >
        <table className="w-full caption-bottom text-sm">
          <caption className="sr-only">
            {t('seller.order.items_table', { number: order.number })}
          </caption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t('seller.order.column.item')}</TableHead>
              <TableHead scope="col" className="text-end">
                {t('seller.order.column.line_total')}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {order.items.map((item) => (
              // A SKU is unique within the shop and a shop order has one line per variant.
              <TableRow key={item.sku}>
                <TableCell className="max-w-80 whitespace-normal">
                  <div className="flex items-start gap-3">
                    <LinePhoto photo={item.photo} className="w-12" />
                    <div className="min-w-0">
                      <p className="font-medium break-words">{item.title}</p>
                      {item.variant_label !== '' && (
                        <p className="text-muted-foreground break-words">{item.variant_label}</p>
                      )}
                      <p className="tabular-nums">
                        {t('seller.order.item_units', {
                          count: item.quantity,
                          price: formatWorkspaceNPR(item.unit_price.amount_minor),
                        })}
                      </p>
                      <Rejected count={item.rejected_quantity} />
                      <p className="text-muted-foreground text-xs break-words">
                        {t('seller.order.item_sku', { sku: item.sku })}
                      </p>
                    </div>
                  </div>
                </TableCell>
                <TableCell className="text-end tabular-nums">
                  {formatWorkspaceNPR(item.line_total.amount_minor)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </table>
      </div>
      <dl className="ms-auto grid max-w-xs grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">{t('seller.order.shipping_fee')}</dt>
        <dd className="text-end tabular-nums">
          {formatWorkspaceNPR(order.shipping_fee.amount_minor)}
        </dd>
        <dt className="font-medium">{t('seller.order.total')}</dt>
        <dd className="text-end font-medium tabular-nums">
          {formatWorkspaceNPR(order.total.amount_minor)}
        </dd>
        {rejectedMinor > 0 && (
          <>
            <dt className="text-muted-foreground">{t('seller.order.rejected_items')}</dt>
            <dd className="text-end tabular-nums">{formatWorkspaceNPR(-rejectedMinor)}</dd>
          </>
        )}
        {cashDue && (
          <>
            <dt className="font-medium">{t('seller.order.cash_to_collect')}</dt>
            <dd className="text-end font-semibold tabular-nums">
              {formatWorkspaceNPR(order.payment.amount_due.amount_minor)}
            </dd>
          </>
        )}
      </dl>
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <span>{t('seller.order.payment_cod')}</span>
        <PaymentBadge payment={order.payment} />
      </p>
    </Section>
  )
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="break-words tabular-nums">{children}</dd>
    </div>
  )
}

function Shipment({
  shipment,
  orderStatus,
  timeline,
  main,
  courier,
  fulfillment,
}: {
  shipment: SellerShopOrder['shipment']
  orderStatus: string
  timeline: SellerShopOrder['timeline']
  // The page's one main action, which may be one of this section's.
  main: MainOrderAction | null
  // The shop's own steps (R1-S part 6d-i); null for a member who may not process orders.
  fulfillment: {
    shopSlug: string
    number: string
    actions: FulfillmentAction[]
    lines: ParcelLine[]
    cash: CashView | null
    onDone: (outcome: FulfillmentOutcome) => void
  } | null
  // The courier lines and actions (R1-S part 6c-ii); null for a member who may not book.
  courier: {
    shopSlug: string
    number: string
    actions: CourierAction[]
    bookingOff: boolean
    codAmountMinor: number
    onDone: (outcome: CourierOutcome) => void
  } | null
}) {
  // A never-shipped manual parcel of an ended order is no parcel (`shownShipmentStatus`).
  const none = shipment === null || shownShipmentStatus(orderStatus, shipment.status) === null
  return (
    <Section id="order-shipment" heading={t('seller.order.shipment_heading')}>
      <ParcelProgress orderStatus={orderStatus} parcel={none ? null : shipment.status} />
      {!none && (
        <CourierShipmentNote
          shipment={shipment}
          bookingOff={courier?.bookingOff ?? false}
          canCancel={courier?.actions.includes('cancel_booking') ?? false}
        />
      )}
      {courier && (
        <CourierShipmentActions
          shopSlug={courier.shopSlug}
          number={courier.number}
          actions={courier.actions}
          main={main}
          failed={shipment?.status === 'booking_failed'}
          // Kept from the page as it was: an answer ends the request the dialog describes.
          customersRequest={shipment?.cancel_requested_by === 'shop_order'}
          codAmountMinor={courier.codAmountMinor}
          onDone={courier.onDone}
        />
      )}
      {fulfillment && shipment && (
        <FulfillmentActions
          shopSlug={fulfillment.shopSlug}
          number={fulfillment.number}
          actions={fulfillment.actions}
          attemptCount={shipment.attempt_count}
          tracking={{
            courier_name: shipment.courier_name,
            tracking_number: shipment.tracking_number,
            tracking_url: shipment.tracking_url,
          }}
          lines={fulfillment.lines}
          cash={fulfillment.cash}
          main={main}
          onDone={fulfillment.onDone}
        />
      )}
      {none ? (
        <p className="text-muted-foreground text-sm">
          {ENDED.has(orderStatus)
            ? t('seller.order.no_shipment_ended')
            : t('seller.order.no_shipment')}
        </p>
      ) : (
        <dl className="flex flex-wrap gap-x-8 gap-y-3 text-sm">
          <Fact name={t('seller.order.shipment_status')}>
            <StatusBadge entity="shipment" state={shipment.status} />
          </Fact>
          {shipment.courier_name !== null && (
            <Fact name={t('seller.order.courier')}>{shipment.courier_name}</Fact>
          )}
          {shipment.tracking_number !== null && (
            <Fact name={t('seller.order.tracking_number')}>
              <span className="break-all">{shipment.tracking_number}</span>
            </Fact>
          )}
          {shipment.tracking_url !== null && (
            <Fact name={t('seller.order.tracking')}>
              <a
                href={shipment.tracking_url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-link underline underline-offset-4"
              >
                {t('seller.order.tracking_link')}
                <span className="sr-only">{t('seller.order.new_tab')}</span>
              </a>
            </Fact>
          )}
          {shipment.attempt_count > 0 && (
            <Fact name={t('seller.order.attempts')}>{shipment.attempt_count}</Fact>
          )}
          {shipment.shipped_at !== null && (
            <Fact name={t('seller.order.shipped_at')}>
              <time dateTime={shipment.shipped_at}>{formatDateTime(shipment.shipped_at)}</time>
            </Fact>
          )}
          {shipment.delivered_at !== null && (
            <Fact name={t('seller.order.delivered_at')}>
              <time dateTime={shipment.delivered_at}>{formatDateTime(shipment.delivered_at)}</time>
            </Fact>
          )}
        </dl>
      )}
      <History events={timeline} />
    </Section>
  )
}

// The way back to the list the order was opened from: the orders, or the delivery queue.
function BackToOrders({ shopSlug }: { shopSlug: string }) {
  const orders = urlFor('seller.orders', { shopSlug })
  const delivery = urlFor('seller.delivery', { shopSlug })
  const [path] = useState(() => listPlaces.latestOf([orders, delivery]))
  return (
    <BackToList path={path}>
      {t(path === delivery ? 'seller.delivery.back' : 'seller.order.back')}
    </BackToList>
  )
}

// The customer's number as a link that starts the call on a phone.
function CallLink({ phone }: { phone: string }) {
  return (
    <a
      href={`tel:${phone}`}
      className="text-link inline-flex min-h-11 items-center gap-1 self-start text-sm underline underline-offset-4 md:min-h-8"
    >
      <PhoneIcon aria-hidden="true" className="size-4" />
      {t('seller.order.call', { phone })}
    </a>
  )
}

function Recipient({
  order,
  shopName,
  roleMasked,
}: {
  order: SellerShopOrder
  shopName: string
  roleMasked: boolean
}) {
  const recipient = order.recipient
  return (
    <Section id="order-recipient" heading={t('seller.order.recipient_heading')}>
      {recipient === null ? (
        <div className="space-y-1 text-sm">
          <p>{maskedRecipientText(order.recipient_masked)}</p>
          <p className="text-muted-foreground">
            {roleMasked ? t('seller.order.masked_role') : t('seller.order.masked_window')}
          </p>
        </div>
      ) : (
        <address className="flex flex-col text-sm not-italic">
          <span className="font-medium break-words">{recipient.name}</span>
          <CallLink phone={recipient.phone} />
          <span className="break-words">{recipient.address.area_tole}</span>
          {recipient.address.street_landmark !== null && (
            <span className="break-words">{recipient.address.street_landmark}</span>
          )}
          <span>
            {t('seller.order.ward', {
              ward: recipient.address.ward_no,
              local_level: recipient.address.local_level,
            })}
          </span>
          <span>
            {t('seller.order.district', {
              district: recipient.address.district,
              province: recipient.address.province,
            })}
          </span>
          {recipient.address.location && (
            <a
              href={mapsUrl(recipient.address.location)}
              target="_blank"
              rel="noreferrer"
              className="text-link inline-flex min-h-11 items-center gap-1 self-start underline underline-offset-4 md:min-h-8"
            >
              <MapPinIcon aria-hidden="true" className="size-4" />
              {mapLabel(recipient.address.location)}
            </a>
          )}
        </address>
      )}
      <PrintLabelButton order={order} shopName={shopName} />
    </Section>
  )
}

// What the map link says of the pin: the searched place, chosen by hand, or a reading.
function mapLabel(pin: LocationPin) {
  if (pin.near) return t('seller.order.open_map_near', { place: pin.near })
  if (pin.accuracy_m === 0) return t('seller.order.open_map_placed')
  return t('seller.order.open_map', { metres: pin.accuracy_m })
}

// What happened to the order: the last step, and all of them once it is opened.
function History({ events }: { events: SellerShopOrder['timeline'] }) {
  const last = events.at(-1)
  if (last === undefined) return null
  return (
    <details className="border-t pt-3 text-sm">
      <summary className="focus-visible:outline-ring cursor-pointer py-3 focus-visible:outline-2 md:py-0">
        <span className="font-medium">{t('seller.order.timeline_heading')}</span>
        <span className="text-muted-foreground">
          {t('seller.order.timeline_latest', {
            what: eventLabel(last.type),
            time: formatDateTime(last.at),
          })}
        </span>
      </summary>
      <ol className="mt-3 flex flex-col gap-2">
        {events.map((event, index) => (
          // Events have no ID of their own here; the timeline is oldest first and never reorders.
          <li key={`${index}-${event.type}-${event.at}`}>
            <span className="block">{eventLabel(event.type)}</span>
            <span className="text-muted-foreground block">
              <time dateTime={event.at}>{formatDateTime(event.at)}</time>
              {t('seller.orders.separator')}
              {t(EVENT_BY[event.by])}
            </span>
          </li>
        ))}
      </ol>
    </details>
  )
}

export function ShopOrderView({
  order,
  comments,
  shopSlug,
  shopName,
  roleMasked,
  canProcess,
  courierSettings,
  onProcessed,
}: {
  order: SellerShopOrder
  comments: OrderCommentsProp
  shopSlug: string
  shopName: string
  // The member's role never sees contact (`viewer`): the masked form says so instead of the window.
  roleMasked: boolean
  // The caller has `shop.orders.process` and the shop's status opens the `orders_process` gate.
  canProcess: boolean
  // The shop's courier mode and whether booking is on, for a member who may book (6c-ii).
  courierSettings: CourierSettingsView | null
  // A decision or a courier action: the page shows the toast, reads the order again, moves focus.
  onProcessed: (outcome: OrderOutcome | CourierOutcome | FulfillmentOutcome) => void
}) {
  const verification = Object.hasOwn(VERIFICATION_LABEL, order.verification.status)
    ? t(VERIFICATION_LABEL[order.verification.status])
    : order.verification.status
  const confirmedByPhone =
    order.verification.status === 'verified' &&
    order.verification.method === 'phone_call' &&
    order.verification.verified_at !== null
  // The reminder and the button go together: only a caller who may record the call sees either.
  const needsCall = offersPhoneConfirmation(
    {
      status: order.status,
      verificationStatus: order.verification.status,
      phoneConfirmationRequired: order.verification.phone_confirmation_required,
    },
    canProcess
  )
  const actions: ShopOrderAction[] = shopOrderActions(
    { status: order.status, shipmentStatus: order.shipment?.status ?? null },
    canProcess
  )
  if (offersItemRejection(actions, order.items)) {
    actions.splice(actions.indexOf('reject'), 0, 'reject_items')
  }
  // The call comes before booking, so its button follows "Accept order" and precedes "Reject order".
  if (needsCall) actions.splice(actions[0] === 'accept' ? 1 : 0, 0, 'confirm_phone')
  const courierOffered =
    canProcess && courierSettings
      ? courierActions(
          {
            status: order.status,
            shipmentStatus: order.shipment?.status ?? null,
            cancelRequested: (order.shipment?.cancel_requested_at ?? null) !== null,
            cancellationRecordable: order.shipment?.cancellation_recordable ?? false,
            verificationStatus: order.verification.status,
            phoneConfirmationRequired: order.verification.phone_confirmation_required,
          },
          courierSettings,
          canProcess
        )
      : []
  const steps = fulfillmentActions(
    {
      status: order.status,
      shipmentStatus: order.shipment?.status ?? null,
      courierPath: (order.shipment?.courier_reference ?? null) !== null,
      attemptCount: order.shipment?.attempt_count ?? 0,
      paymentStatus: order.payment.status,
      verificationStatus: order.verification.status,
      phoneConfirmationRequired: order.verification.phone_confirmation_required,
    },
    canProcess
  )
  const outcomes = codOutcomes(
    {
      status: order.status,
      shipmentStatus: order.shipment?.status ?? null,
      paymentMethod: order.payment.method,
      paymentStatus: order.payment.status,
    },
    canProcess
  )
  const main = mainOrderAction([...actions, ...courierOffered, ...steps], {
    outcomes,
    delivered: order.shipment?.status === 'delivered',
  })
  const next = orderNextStep({
    status: order.status,
    shipment_status: order.shipment?.status ?? null,
    payment: order.payment,
  })
  // An accepted guest order waits for the call, which its own line asks for.
  const nextShown =
    canProcess && next !== null && !NO_STEP.has(next) && !(needsCall && next !== 'confirm')
  return (
    <OrderActionBar shown={main !== null}>
      <div className="@container/order max-w-6xl space-y-6">
        <div className="space-y-4">
          <BackToOrders shopSlug={shopSlug} />
          <header className="space-y-2">
            <h1
              tabIndex={-1}
              className="font-heading text-2xl font-semibold tracking-tight break-words outline-none md:text-3xl"
            >
              {t('seller.order.heading', { number: order.number })}
            </h1>
            <p className="text-muted-foreground text-sm">
              {t('seller.order.part_of', {
                number: order.order_number,
                time: formatDateTime(order.placed_at),
              })}
            </p>
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <StatusBadge entity="shop_order" state={order.status} />
              {order.late && <LateChip />}
              {order.status === 'awaiting_acceptance' && (
                <span>
                  {t('seller.order.accept_by', { time: formatDateTime(order.acceptance_due_at) })}
                </span>
              )}
            </p>
            {order.deliver_by !== null && (
              <p className="text-sm">
                {deliveryEstimate(order.est_min_days, order.est_max_days, order.deliver_by)}
              </p>
            )}
            <p className="text-sm">
              {confirmedByPhone && order.verification.verified_at
                ? t('seller.order.verification_phone', {
                    time: formatDateTime(order.verification.verified_at),
                  })
                : t('seller.order.verification', { status: verification })}
            </p>
            {needsCall && (
              <div className="text-sm">
                <p>{t('seller.order.confirm_phone_hint')}</p>
                {order.recipient !== null && <CallLink phone={order.recipient.phone} />}
              </div>
            )}
            {nextShown && (
              <p className="text-sm font-medium">
                {t('seller.order.next_step', { step: t(NEXT_STEP_LABEL[next]) })}
              </p>
            )}
            <OrderActionButtons
              shopSlug={shopSlug}
              number={order.number}
              lines={order.items}
              actions={actions}
              main={main}
              onDone={onProcessed}
            />
          </header>
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 @4xl/order:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="space-y-6 @4xl/order:col-start-2 @4xl/order:row-start-1">
            <Items order={order} />
            <Recipient order={order} shopName={shopName} roleMasked={roleMasked} />
            {order.customer_note !== null && (
              <Section id="order-note" heading={t('seller.order.note_heading')}>
                <p className="text-sm break-words whitespace-pre-wrap">{order.customer_note}</p>
              </Section>
            )}
          </div>
          <div className="space-y-6 @4xl/order:col-start-1 @4xl/order:row-start-1">
            <Shipment
              shipment={order.shipment}
              orderStatus={order.status}
              timeline={order.timeline}
              main={main}
              courier={
                canProcess && courierSettings
                  ? {
                      shopSlug,
                      number: order.number,
                      actions: courierOffered,
                      bookingOff:
                        courierSettings.fulfillment_mode !== 'manual' &&
                        !courierSettings.is_enabled,
                      codAmountMinor: order.payment.amount_due.amount_minor,
                      onDone: onProcessed,
                    }
                  : null
              }
              fulfillment={
                canProcess
                  ? {
                      shopSlug,
                      number: order.number,
                      actions: steps,
                      lines: order.items,
                      cash:
                        order.payment.method === 'cod'
                          ? {
                              amountMinor: order.payment.amount_due.amount_minor,
                              awaiting: order.payment.status === 'awaiting_collection',
                              outcomes,
                            }
                          : null,
                      onDone: onProcessed,
                    }
                  : null
              }
            />
            <OrderComments
              key={order.number}
              shopSlug={shopSlug}
              number={order.number}
              comments={comments}
              roleMasked={roleMasked}
              canWrite={canProcess}
            />
          </div>
        </div>
      </div>
    </OrderActionBar>
  )
}
