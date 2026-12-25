import { ExternalLinkIcon } from 'lucide-react'
import { formatDateTime } from '@shared/format/date'
import { chatEntryVisible } from '@shared/ui/chat_entry'
import {
  orderProgress,
  stillArriving,
  type ShipmentStage,
  type TrackedOrderStatus,
} from '@shared/ui/order_tracking'
import { t as commonText } from '~/lib/i18n'
import { eventLabel, stageLabel, statusLabel, t } from '~/lib/track_text'
import { ChatLauncher } from '~/components/chat/chat_launcher'
import { OrderHelp } from '~/components/track/order_help'
import { OrderProgress } from '~/components/track/order_progress'
import { CancelPackage } from '~/components/track/cancel_package'
import {
  ContinueShopping,
  OrderTotals,
  ShopOrderBlock,
  type ConfirmedOrderHead,
  type ConfirmedShopOrder,
} from '~/components/checkout/order_parts'

/*
 * The tracking page's content (docs/08 §2.2 `storefront/track_order`; 02 J-07
 * steps 1 and 2, AC-J07-06; 01 §4.7; R1-S part 5a). The order is the `order`
 * prop (`trackedOrderJson`): the snapshots of what was placed, and for each shop
 * order its status and its shipment, then the customer-visible timeline.
 * Nothing is worked out here, and the page prints no name, phone, street or
 * email address.
 *
 * - The heading is "Order {number}" and takes focus after a visit (`tabIndex={-1}`;
 *   the layout's `useHeadingFocus`, 08 §9.1), with the placement time in
 *   Kathmandu (`formatDateTime`) under it.
 * - One card for each shop order, the order-complete page's (`ShopOrderBlock`:
 *   shop name, package number, lines, delivery fee, package total, the cash to pay
 *   unless it was cancelled, the confirm-by line and the estimate), headed by
 *   where it has got (`PackageStatus`: the progress bar of `OrderProgress`, none
 *   for a cancelled or rejected one, the status in words and the shipment).
 * - The shipment (AC-J07-06): what the customer is told (`stage`), the courier, the
 *   tracking number, when it was handed over and delivered, and, when the vendor
 *   gave a link (the server keeps only `https://` ones), "Track with {courier}",
 *   which opens in a new tab with `rel="noopener noreferrer"` and says so to a
 *   screen reader. A shop order that has no shipment yet, or none with any detail,
 *   says "The shop will add tracking when it ships" (02 J-07 "Empty" row). A
 *   cancelled or rejected one (`cancelled`) whose shipment is missing or still at
 *   `preparing` shows nothing here: neither that line nor "getting this package
 *   ready", since the package will not be sent; a parcel that had already left
 *   still shows its stage.
 * - The timeline of the customer-visible events, oldest first, each with its label,
 *   the package it concerns when it concerns one, and its time. An event of a type
 *   with no label of its own reads "The order was updated".
 * - A Chat button first in the row of each package's shop links (chat part C3; docs/08 §2.2 "Chat on
 *   these pages"), to the order's account and to a guest alike, asking about that package
 *   (`entry_point: order`), where `chatEntryVisible` allows it at `track`: chat is on and the page's
 *   `shops_active` says the shop takes chats. It is the one chat module the page imports, the
 *   launcher; the order-complete page, which shares the package block, has none.
 * - The delivery district and the grand total, as the order-complete page has
 *   them (`OrderTotals`), the support contact (`OrderHelp`) and a link back to the
 *   shop: beside the packages on a wide screen, after the timeline on a phone.
 */
export type TrackedShipment = {
  stage: ShipmentStage
  courier_name: string | null
  tracking_number: string | null
  tracking_url: string | null
  shipped_at: string | null
  delivered_at: string | null
}

type TrackedShopOrder = ConfirmedShopOrder & {
  // The shop's slug now, which the package's Chat button asks about.
  shop_slug: string
  status: TrackedOrderStatus
  shipment: TrackedShipment | null
  can_cancel: boolean
  cancellation: 'ask_courier' | 'requested' | null
}

type TrackedEvent = {
  type: string
  at: string
  shop_order_number: string | null
}

export type TrackedOrder = ConfirmedOrderHead & {
  shop_orders: TrackedShopOrder[]
  events: TrackedEvent[]
}

/*
 * One package's shipment, or the line that tracking comes later; nothing for a
 * package that will not be sent (`cancelled`). The account's order page shows its
 * packages' shipments with it too (R1-S part 5c), so the two pages word a shipment
 * alike.
 */
export function ShipmentBlock({
  shipment,
  cancelled,
}: {
  shipment: TrackedShipment | null
  cancelled: boolean
}) {
  // A package that will not be sent: nothing about tracking or getting it ready.
  if (cancelled && (!shipment || shipment.stage === 'preparing')) return null
  if (!shipment) return <p className="text-sm">{t('track.shipment.none')}</p>
  const hasDetail =
    shipment.stage !== 'preparing' ||
    shipment.courier_name !== null ||
    shipment.tracking_number !== null ||
    shipment.tracking_url !== null
  if (!hasDetail) return <p className="text-sm">{t('track.shipment.none')}</p>
  return (
    <div className="flex flex-col gap-1 rounded-md border p-3 text-sm">
      <p className="font-medium">{stageLabel(shipment.stage)}</p>
      {shipment.courier_name ? (
        <p>{t('track.shipment.courier', { courier: shipment.courier_name })}</p>
      ) : null}
      {shipment.tracking_number ? (
        <p className="break-words">
          {t('track.shipment.number', { number: shipment.tracking_number })}
        </p>
      ) : null}
      {shipment.shipped_at ? (
        <p>{t('track.shipment.shipped_at', { time: formatDateTime(shipment.shipped_at) })}</p>
      ) : null}
      {shipment.delivered_at ? (
        <p>{t('track.shipment.delivered_at', { time: formatDateTime(shipment.delivered_at) })}</p>
      ) : null}
      {shipment.tracking_url ? (
        <p>
          <a
            className="text-link inline-flex items-center gap-1 underline underline-offset-4"
            href={shipment.tracking_url}
            target="_blank"
            rel="noopener noreferrer"
          >
            {shipment.courier_name
              ? t('track.shipment.track_with', { courier: shipment.courier_name })
              : t('track.shipment.track')}
            <ExternalLinkIcon aria-hidden="true" className="size-3.5" />
            <span className="sr-only">{commonText('common.new_tab')}</span>
          </a>
        </p>
      ) : null}
    </div>
  )
}

/*
 * Where a package has got, above its lines (docs/08 §3.1): the progress bar
 * (none for a cancelled or rejected one), its status in words and its shipment.
 */
export function PackageStatus({
  status,
  shipment,
  cancelled,
  cancel,
  cancelRequested,
}: {
  status: TrackedOrderStatus
  shipment: TrackedShipment | null
  cancelled: boolean
  // The order and package numbers while the package can still be cancelled.
  cancel: { orderNumber: string; shopOrderNumber: string; byCourier: boolean } | null
  // The courier has been asked to cancel this parcel and has not answered yet.
  cancelRequested: boolean
}) {
  const progress = orderProgress(status, shipment?.stage ?? null)
  return (
    <div className="flex flex-col gap-3">
      {progress && <OrderProgress steps={progress} />}
      <p className="text-sm font-medium">{statusLabel(status)}</p>
      <ShipmentBlock shipment={shipment} cancelled={cancelled} />
      {cancelRequested && <p className="text-sm">{t('track.cancel.requested')}</p>}
      {cancel && <CancelPackage {...cancel} />}
    </div>
  )
}

function Timeline({ events }: { events: TrackedEvent[] }) {
  if (events.length === 0) return null
  return (
    <section aria-labelledby="track-timeline" className="rounded-lg border p-4">
      <h2 id="track-timeline" className="font-heading text-base leading-snug font-medium">
        {t('track.timeline.heading')}
      </h2>
      <ol className="mt-3 flex flex-col gap-3">
        {events.map((event, index) => (
          // Events have no ID of their own here; the timeline is oldest first and never reorders.
          <li key={`${index}-${event.type}-${event.at}`} className="flex flex-col text-sm">
            <span className="font-medium">{eventLabel(event.type)}</span>
            {event.shop_order_number ? (
              <span className="text-muted-foreground">
                {t('track.timeline.package', { number: event.shop_order_number })}
              </span>
            ) : null}
            <time dateTime={event.at} className="text-muted-foreground">
              {formatDateTime(event.at)}
            </time>
          </li>
        ))}
      </ol>
    </section>
  )
}

export function OrderTrackingView({
  order,
  shopsActive,
  chatEnabled,
}: {
  order: TrackedOrder
  // Whether each package's shop takes chats, by the shop's slug (the page's `shops_active`).
  shopsActive: Record<string, boolean>
  chatEnabled: boolean
}) {
  return (
    <div className="mx-auto max-w-5xl py-4">
      <h1
        tabIndex={-1}
        className="font-display mb-1 text-3xl leading-tight font-semibold tracking-tight break-words outline-none md:text-4xl"
      >
        {t('track.view.heading', { number: order.number })}
      </h1>
      <p className="text-muted-foreground mb-4 text-sm">
        {t('track.view.placed_at', { time: formatDateTime(order.placed_at) })}
      </p>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start lg:gap-6">
        <div className="flex min-w-0 flex-col gap-4">
          {order.shop_orders.map((shopOrder) => (
            <ShopOrderBlock
              key={shopOrder.number}
              shopOrder={shopOrder}
              arriving={stillArriving(shopOrder.shipment?.stage ?? null)}
              firstLink={
                chatEntryVisible({
                  enabled: chatEnabled,
                  shopActive: shopsActive[shopOrder.shop_slug] ?? false,
                  place: 'track',
                }) ? (
                  <ChatLauncher
                    entry={{
                      entryPoint: 'order',
                      shopSlug: shopOrder.shop_slug,
                      shopName: shopOrder.shop_name,
                      shopOrderNumber: shopOrder.number,
                    }}
                    variant="button"
                  />
                ) : null
              }
              lead={
                <PackageStatus
                  status={shopOrder.status}
                  shipment={shopOrder.shipment}
                  cancelled={shopOrder.cancelled}
                  cancel={
                    shopOrder.can_cancel
                      ? {
                          orderNumber: order.number,
                          shopOrderNumber: shopOrder.number,
                          byCourier: shopOrder.cancellation === 'ask_courier',
                        }
                      : null
                  }
                  cancelRequested={shopOrder.cancellation === 'requested'}
                />
              }
            />
          ))}
          <Timeline events={order.events} />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <OrderTotals order={order} className="mt-0" />
          <OrderHelp />
          <ContinueShopping className="mt-0 self-start" />
        </div>
      </div>
    </div>
  )
}
