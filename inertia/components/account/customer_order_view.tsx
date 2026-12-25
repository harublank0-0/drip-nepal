import type { SocialValues } from '@shared/ui/social_links'
import { ShopLinks } from '~/components/common/shop_links'
import { Link } from '@adonisjs/inertia/react'
import { formatDateTime } from '@shared/format/date'
import { formatNPR } from '@shared/format/money'
import { chatEntryVisible } from '@shared/ui/chat_entry'
import {
  cashStillDue,
  shipmentStageOf,
  stillArriving,
  type TrackedOrderStatus,
} from '@shared/ui/order_tracking'
import { estimateLabel, t as checkoutText } from '~/lib/checkout_text'
import { orderStatusLabel, t, type OrderStatus } from '~/lib/orders_text'
import { t as shopText } from '~/lib/i18n'
import { eventLabel } from '~/lib/track_text'
import { ChatLauncher, type ChatEntry } from '~/components/chat/chat_launcher'
import { LineThumb } from '~/components/checkout/line_thumb'
import { Card, CardContent, CardHeader } from '~/components/ui/card'
import { Separator } from '~/components/ui/separator'
import { PackageStatus, type TrackedShipment } from '~/components/track/order_tracking_view'
import { OrderHelp } from '~/components/track/order_help'

/*
 * The account's order page content (docs/08 §2.4 `account/order`; 02 J-07 step 2;
 * 01 FR-ORD-001; R1-S part 5c). The order is the `order` prop, exactly what
 * `getMyOrder` answers (`customerOrderJson`): nothing is worked out here, not a
 * total and not the cash due, and the phone is the server's mask.
 *
 * - A link back to the list, then the heading "Order {number}", which takes focus
 *   after a visit (`tabIndex={-1}`; the layout's `useHeadingFocus`, 08 §9.1), with
 *   the placement time in Kathmandu (`formatDateTime`) and the order's status.
 * - One card for each package, headed by the shop's name and its number: where
 *   it has got, as the tracking page shows it (`PackageStatus`: the progress bar,
 *   the status in words and the shipment, the stage worked out from the real
 *   status by `shipmentStageOf`, the courier link https only in a new tab);
 *   "Delivery is late" when the server says so (05 §6.1; no action yet: the
 *   support case comes with M6, 02 J-07 step 5); its lines, each with its
 *   quantity, unit price and, when the shop could not supply some, how many; the
 *   delivery fee, when the shop confirms by and the delivery estimate, by the rules
 *   and in the words of the tracking page (`ShopOrderBlock`; 01 AC-FR-ORD-001-2); the
 *   cash to pay while the COD payment awaits collection and the package is not
 *   cancelled or rejected; and the package's timeline, oldest first.
 * - Beside the packages on a wide screen, under them on a phone: the delivery
 *   address as placed (the recipient's name, the masked phone, the area and
 *   landmark, the ward and local level, the district and province); the grand
 *   total, "to pay in cash" only for cash on delivery with no package cancelled
 *   or rejected, as the order-complete page words it; and the support contact.
 * - Chat (chat part C2; 08 "Chat from the order page"): a Chat button first in
 *   each package's row of shop links, asking about that package (`entry_point:
 *   order`), where `chatEntryVisible` allows it: chat on (`chatEnabled`, the shared
 *   prop) and the package's shop taking chats (`shopsActive`, the page's second prop,
 *   beside `order`, which stays exactly `getMyOrder`'s answer; a boolean for each
 *   shop, never its status, which a customer may not learn). The row shows with
 *   the button although the shop has no social link.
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
  shop_social: SocialValues
  status: TrackedOrderStatus
  late: boolean
  items: {
    title: string
    variant_label: string
    quantity: number
    rejected_quantity: number
    unit_price: Money
    image: { src: string; srcset: string } | null
  }[]
  shipment: CustomerShipment | null
  payment: { method: string; status: string; amount_due: Money }
  timeline: { type: string; at: string }[]
  can_cancel: boolean
  cancellation: 'ask_courier' | 'requested' | null
  // What the units the shop could not supply took off the package's total; null when nothing.
  not_supplied: Money | null
  shipping_fee: Money
  est_min_days: number
  est_max_days: number
  confirm_by: string | null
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

// Whether the package's cash is still to pay.
const cashDueOf = ({ payment, shipment }: CustomerShopOrder) =>
  cashStillDue(payment.status, shipment ? shipmentStageOf(shipment.status) : null)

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

function PackageCard({
  shopOrder,
  orderNumber,
  chat,
}: {
  shopOrder: CustomerShopOrder
  orderNumber: string
  // The Chat button's entry, or null where it does not show.
  chat: ChatEntry | null
}) {
  const headingId = `package-${shopOrder.number}`
  const cancelled = ENDED.has(shopOrder.status)
  const { shipment, payment } = shopOrder
  const arriving = !cancelled && stillArriving(shipment ? shipmentStageOf(shipment.status) : null)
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
          <ShopLinks
            className="mt-2"
            social={shopOrder.shop_social}
            shop={shopOrder.shop.name}
            message={shopText('common.shop_links.about_order', { number: shopOrder.number })}
            chat={chat ? <ChatLauncher entry={chat} variant="button" /> : null}
          />
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <PackageStatus
            status={shopOrder.status}
            shipment={trackedShipment(shipment)}
            cancelled={cancelled}
            cancel={
              shopOrder.can_cancel
                ? {
                    orderNumber,
                    shopOrderNumber: shopOrder.number,
                    byCourier: shopOrder.cancellation === 'ask_courier',
                  }
                : null
            }
            cancelRequested={shopOrder.cancellation === 'requested'}
          />
          <Separator />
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
                className="flex items-start gap-4 py-3 text-sm first:pt-0 last:pb-0"
              >
                <LineThumb image={item.image} />
                <div className="flex min-w-0 flex-col gap-0.5">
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
                </div>
              </li>
            ))}
          </ul>
          <Separator />
          <p className="flex items-baseline justify-between gap-4 text-sm">
            <span>{checkoutText('checkout.complete.delivery_fee')}</span>
            <span className="tabular-nums">{formatNPR(shopOrder.shipping_fee.amount_minor)}</span>
          </p>
          {shopOrder.not_supplied ? (
            <p className="flex items-baseline justify-between gap-4 text-sm">
              <span>{checkoutText('checkout.complete.not_supplied')}</span>
              <span className="tabular-nums">
                {formatNPR(-shopOrder.not_supplied.amount_minor)}
              </span>
            </p>
          ) : null}
          {cashDueOf(shopOrder) && !cancelled ? (
            <p className="text-sm font-medium">
              {t('orders.detail.cod', { amount: formatNPR(payment.amount_due.amount_minor) })}
            </p>
          ) : null}
          {shopOrder.confirm_by ? (
            <p className="text-sm">
              {checkoutText('checkout.complete.accept_by', {
                time: formatDateTime(shopOrder.confirm_by),
              })}
            </p>
          ) : null}
          {arriving ? (
            <p className="text-sm">
              {estimateLabel(shopOrder.est_min_days, shopOrder.est_max_days)}
            </p>
          ) : null}
          <PackageTimeline number={shopOrder.number} events={shopOrder.timeline} />
        </CardContent>
      </Card>
    </section>
  )
}

function DeliveryAddress({ address }: { address: CustomerOrder['shipping_address'] }) {
  return (
    <section aria-labelledby="order-address" className="rounded-lg border p-4">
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

export function CustomerOrderView({
  order,
  shopsActive,
  chatEnabled,
}: {
  order: CustomerOrder
  // Whether each package's shop takes chats, by the shop's slug (the page's `shops_active`).
  shopsActive: Record<string, boolean>
  chatEnabled: boolean
}) {
  const allSent = order.shop_orders.every((shopOrder) => !ENDED.has(shopOrder.status))
  // The whole total is still to pay in cash only while every package's part is; each says its own.
  const cashDue = order.payment_method === 'cod' && allSent && order.shop_orders.every(cashDueOf)
  // Without the units a shop could not supply (05 §3.6).
  const total = order.shop_orders.reduce(
    (sum, one) => sum - (one.not_supplied?.amount_minor ?? 0),
    order.grand_total.amount_minor
  )
  return (
    <div className="max-w-5xl">
      <Link route="account.orders" className="text-link underline text-sm underline-offset-4">
        {t('orders.detail.back')}
      </Link>
      <h1
        tabIndex={-1}
        className="font-display mt-4 mb-1 text-3xl leading-tight font-semibold tracking-tight break-words outline-none md:text-4xl"
      >
        {t('orders.detail.heading', { number: order.number })}
      </h1>
      <p className="text-muted-foreground text-sm">
        {t('orders.detail.placed_at', { time: formatDateTime(order.placed_at) })}
      </p>
      <p className="mb-4 text-sm">
        {t('orders.detail.status', { status: orderStatusLabel(order.status) })}
      </p>
      {/* The account menu already takes a column, so the side column is narrower. */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_16rem] lg:items-start lg:gap-6">
        <div className="flex min-w-0 flex-col gap-4">
          {order.shop_orders.map((shopOrder) => (
            <PackageCard
              key={shopOrder.number}
              shopOrder={shopOrder}
              orderNumber={order.number}
              chat={
                chatEntryVisible({
                  enabled: chatEnabled,
                  shopActive: shopsActive[shopOrder.shop.slug] ?? false,
                  place: 'order',
                })
                  ? {
                      entryPoint: 'order',
                      shopSlug: shopOrder.shop.slug,
                      shopName: shopOrder.shop.name,
                      shopOrderNumber: shopOrder.number,
                    }
                  : null
              }
            />
          ))}
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <DeliveryAddress address={order.shipping_address} />
          <p className="flex flex-wrap items-baseline justify-between gap-x-4 rounded-lg border p-4 font-semibold">
            <span>
              {cashDue ? t('orders.detail.grand_total_cod') : t('orders.detail.grand_total')}
            </span>
            <span className="text-lg tabular-nums">{formatNPR(total)}</span>
          </p>
          <OrderHelp />
        </div>
      </div>
    </div>
  )
}
