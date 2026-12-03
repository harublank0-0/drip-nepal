import { Link } from '@adonisjs/inertia/react'
import { formatDateTime } from '@shared/format/date'
import { formatNPR } from '@shared/format/money'
import { shipmentStageOf, type TrackedOrderStatus } from '@shared/ui/order_tracking'
import { orderStatusLabel, t, type OrderStatus } from '~/lib/orders_text'
import { eventLabel, statusLabel } from '~/lib/track_text'
import { Card, CardContent, CardHeader } from '~/components/ui/card'
import { Separator } from '~/components/ui/separator'
import { ShipmentBlock, type TrackedShipment } from '~/components/track/order_tracking_view'

/*
 * The account's order page content (docs/08 §2.4 `account/order`; 02 J-07 step 2;
 * 01 FR-ORD-001; R1-S part 5c). The order is the `order` prop, exactly what
 * `getMyOrder` answers (`customerOrderJson`): nothing is worked out here, not a
 * total and not the cash due, and the phone is the server's mask.
 *
 * - A link back to the list, then the heading "Order {number}", which takes focus
 *   after a visit (`tabIndex={-1}`; the layout's `useHeadingFocus`, 08 §9.1), with
 *   the placement time in Kathmandu (`formatDateTime`) and the order's status.
 * - One card for each package, headed by the shop's name: its number and status
 *   (the tracking page's words, `track_text.ts`); "Delivery is late" when the
 *   server says so (05 §6.1; no action yet: the support case comes with M6, 02
 *   J-07 step 5); its lines, each with its quantity, unit price and, when the shop
 *   could not supply some, how many; the cash to pay while the COD payment awaits
 *   collection and the package is not cancelled or rejected; the shipment as the
 *   tracking page shows it (`ShipmentBlock`, the stage worked out from the real
 *   status by `shipmentStageOf`, the courier link https only in a new tab); and the
 *   package's timeline, oldest first.
 * - The delivery address as placed: the recipient's name, the masked phone, the
 *   area and landmark, the ward and local level, the district and province.
 * - The grand total, "to pay in cash" only for cash on delivery with no package
 *   cancelled or rejected, as the order-complete page words it.
 */
type Money = { amount_minor: number; currency: string }

type CustomerShipment = {
  status: string
  courier_name: string | null
  tracking_number: string | null
  tracking_url: string | null
  shipped_at: string | null
  delivered_at: string | null
}

type CustomerShopOrder = {
  number: string
  shop: { slug: string; name: string }
  status: TrackedOrderStatus
  late: boolean
  items: {
    title: string
    variant_label: string
    quantity: number
    rejected_quantity: number
    unit_price: Money
  }[]
  shipment: CustomerShipment | null
  payment: { method: string; status: string; amount_due: Money }
  timeline: { type: string; at: string }[]
  can_cancel: boolean
}

export type CustomerOrder = {
  number: string
  status: OrderStatus
  placed_at: string
  payment_method: string
  shipping_address: {
    recipient_name: string
    recipient_phone_masked: string
    province: string
    district: string
    local_level: string
    ward_no: number
    area_tole: string
    street_landmark: string | null
  }
  grand_total: Money
  shop_orders: CustomerShopOrder[]
}

const ENDED: ReadonlySet<string> = new Set(['cancelled', 'rejected'])

// The shipment as the tracking page's block takes it: the stage the customer is told, not the status.
function trackedShipment(shipment: CustomerShipment | null): TrackedShipment | null {
  if (!shipment) return null
  return {
    stage: shipmentStageOf(shipment.status),
    courier_name: shipment.courier_name,
    tracking_number: shipment.tracking_number,
    tracking_url: shipment.tracking_url,
    shipped_at: shipment.shipped_at,
    delivered_at: shipment.delivered_at,
  }
}

function PackageTimeline({
  number,
  events,
}: {
  number: string
  events: CustomerShopOrder['timeline']
}) {
  if (events.length === 0) return null
  const headingId = `timeline-${number}`
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-sm font-medium">
        {t('orders.detail.timeline')}
      </h3>
      <ol className="flex flex-col gap-2">
        {events.map((event, index) => (
          // Events have no ID of their own here; the timeline is oldest first and never reorders.
          <li key={`${index}-${event.type}-${event.at}`} className="flex flex-col text-sm">
            <span>{eventLabel(event.type)}</span>
            <time dateTime={event.at} className="text-muted-foreground">
              {formatDateTime(event.at)}
            </time>
          </li>
        ))}
      </ol>
    </section>
  )
}

function PackageCard({ shopOrder }: { shopOrder: CustomerShopOrder }) {
  const headingId = `package-${shopOrder.number}`
  const cancelled = ENDED.has(shopOrder.status)
  const { shipment, payment } = shopOrder
  return (
    <section aria-labelledby={headingId}>
      <Card>
        <CardHeader className="border-b">
          <h2 id={headingId} className="font-heading text-base leading-snug font-medium">
            {shopOrder.shop.name}
          </h2>
          <p className="text-muted-foreground text-sm">
            {t('orders.detail.package_number', { number: shopOrder.number })}
          </p>
          <p className="text-sm font-medium">{statusLabel(shopOrder.status)}</p>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {shopOrder.late ? (
            <div role="note" className="rounded-md border p-3 text-sm">
              <p className="font-medium">{t('orders.detail.late_title')}</p>
              <p className="text-muted-foreground">{t('orders.detail.late_body')}</p>
            </div>
          ) : null}
          <ul className="divide-y">
            {shopOrder.items.map((item, index) => (
              <li
                // Lines have no ID of their own here; the order of a snapshot never changes.
                key={`${index}-${item.title}`}
                className="flex flex-col gap-0.5 py-3 text-sm first:pt-0 last:pb-0"
              >
                <p className="font-medium break-words">{item.title}</p>
                {item.variant_label === '' ? null : (
                  <p className="text-muted-foreground break-words">{item.variant_label}</p>
                )}
                <p className="text-muted-foreground">
                  {t('orders.detail.quantity_price', {
                    count: item.quantity,
                    amount: formatNPR(item.unit_price.amount_minor),
                  })}
                </p>
                {item.rejected_quantity > 0 ? (
                  <p>{t('orders.detail.rejected', { count: item.rejected_quantity })}</p>
                ) : null}
              </li>
            ))}
          </ul>
          <Separator />
          {payment.status === 'awaiting_collection' && !cancelled ? (
            <p className="text-sm font-medium">
              {t('orders.detail.cod', { amount: formatNPR(payment.amount_due.amount_minor) })}
            </p>
          ) : null}
          <ShipmentBlock shipment={trackedShipment(shipment)} cancelled={cancelled} />
          <PackageTimeline number={shopOrder.number} events={shopOrder.timeline} />
        </CardContent>
      </Card>
    </section>
  )
}

function DeliveryAddress({ address }: { address: CustomerOrder['shipping_address'] }) {
  return (
    <section aria-labelledby="order-address" className="mt-6 rounded-lg border p-4">
      <h2 id="order-address" className="font-heading text-base leading-snug font-medium">
        {t('orders.detail.address_heading')}
      </h2>
      <address className="mt-2 flex flex-col text-sm not-italic">
        <span className="break-words">{address.recipient_name}</span>
        <span>{t('orders.detail.phone', { phone: address.recipient_phone_masked })}</span>
        <span className="break-words">{address.area_tole}</span>
        {address.street_landmark ? (
          <span className="break-words">{address.street_landmark}</span>
        ) : null}
        <span>
          {t('orders.detail.ward', { ward: address.ward_no, local_level: address.local_level })}
        </span>
        <span>
          {t('orders.detail.district', {
            district: address.district,
            province: address.province,
          })}
        </span>
      </address>
    </section>
  )
}

export function CustomerOrderView({ order }: { order: CustomerOrder }) {
  const allSent = order.shop_orders.every((shopOrder) => !ENDED.has(shopOrder.status))
  // Cash is still to pay only while a package's COD payment waits for collection.
  const cashDue = order.shop_orders.some(
    (shopOrder) => shopOrder.payment.status === 'awaiting_collection'
  )
  return (
    <div className="max-w-2xl">
      <Link route="account.orders" className="text-link text-sm underline-offset-4 hover:underline">
        {t('orders.detail.back')}
      </Link>
      <h1
        tabIndex={-1}
        className="font-heading mt-4 mb-1 text-2xl font-semibold tracking-tight break-words outline-none md:text-3xl"
      >
        {t('orders.detail.heading', { number: order.number })}
      </h1>
      <p className="text-muted-foreground text-sm">
        {t('orders.detail.placed_at', { time: formatDateTime(order.placed_at) })}
      </p>
      <p className="mb-4 text-sm">
        {t('orders.detail.status', { status: orderStatusLabel(order.status) })}
      </p>
      <div className="flex flex-col gap-4">
        {order.shop_orders.map((shopOrder) => (
          <PackageCard key={shopOrder.number} shopOrder={shopOrder} />
        ))}
      </div>
      <DeliveryAddress address={order.shipping_address} />
      <p className="mt-6 flex items-baseline justify-between gap-4 rounded-lg border p-4 font-semibold">
        <span>
          {order.payment_method === 'cod' && allSent && cashDue
            ? t('orders.detail.grand_total_cod')
            : t('orders.detail.grand_total')}
        </span>
        <span className="text-lg tabular-nums">{formatNPR(order.grand_total.amount_minor)}</span>
      </p>
    </div>
  )
}
