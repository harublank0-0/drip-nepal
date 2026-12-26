import { usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import type { Data } from '@generated/data'
import { formatDateTime } from '@shared/format/date'
import { useStorefront } from '~/hooks/use_storefront'
import { t } from '~/lib/checkout_text'
import {
  ContinueShopping,
  OrderTotals,
  ShopOrderBlock,
  type ConfirmedOrder,
} from '~/components/checkout/order_parts'

export type { ConfirmedOrder } from '~/components/checkout/order_parts'

/*
 * The order-complete page's content (docs/08 §2.2, §3.1; 02 J-05, AC-J05-01; 01
 * AC-FR-CHK-004-4; R1-S parts 4g-i and 5a). The order is the `order` prop, the
 * server's snapshots of what was placed (`orderConfirmationJson`): nothing is
 * worked out here, not a total, not the cash due for a package, and the page
 * prints no name, phone, street or email address.
 *
 * - The heading says the order is placed and takes focus after a visit
 *   (`tabIndex={-1}`; RootLayout's `useHeadingFocus`, 08 §9.1).
 * - The order number is large and selects whole on one press, so it is easy to
 *   copy; the time is the placement time in Kathmandu (`formatDateTime`). Under
 *   them a link to the order's tracking page, `/track/{number}` (part 5a), which
 *   the browser that placed the order may read, and for a signed-in customer (the
 *   shared `user`) "View your order", to the account's order page
 *   `/account/orders/{number}` (part 5c). A guest has no account, so no such link.
 * - Whether an email was sent: the order holds an address (`has_email`) or it
 *   does not, as a guest may give none, and then the page says to keep the number.
 * - With two or more shop orders, a line says each shop sends its own package and
 *   each courier is paid for its own.
 * - One block for each shop order, and the district and the grand total after
 *   them, as the tracking page prints them (`order_parts.tsx`), then a link back to
 *   the shop.
 */
export function OrderConfirmation({ order }: { order: ConfirmedOrder }) {
  const { user } = usePage<Data.SharedProps>().props
  const { paths } = useStorefront()
  return (
    <div className="mx-auto max-w-2xl py-4">
      <h1
        tabIndex={-1}
        className="font-display mb-4 text-3xl leading-tight font-semibold tracking-tight break-words outline-none md:text-4xl"
      >
        {t('checkout.complete.heading')}
      </h1>
      <div className="mb-4 flex flex-col gap-1 rounded-lg border p-4">
        <p className="text-muted-foreground text-sm">{t('checkout.complete.number_label')}</p>
        <p className="font-mono text-2xl font-semibold tracking-wide select-all">{order.number}</p>
        <p className="text-muted-foreground text-sm">
          {t('checkout.complete.placed_at', { time: formatDateTime(order.placed_at) })}
        </p>
        <p className="mt-1 text-sm">
          <Link className="text-link underline underline-offset-4" href={paths.track(order.number)}>
            {t('checkout.complete.track')}
          </Link>
        </p>
        {user ? (
          <p className="text-sm">
            <Link
              className="text-link underline underline-offset-4"
              route="account.order"
              routeParams={{ orderNumber: order.number }}
            >
              {t('checkout.complete.view_order')}
            </Link>
          </p>
        ) : null}
      </div>
      <p className="mb-4 text-sm">
        {order.has_email ? t('checkout.complete.email_sent') : t('checkout.complete.email_none')}
      </p>
      {order.shop_orders.length >= 2 ? (
        <p className="mb-4 text-sm">{t('checkout.complete.separate')}</p>
      ) : null}
      <div className="flex flex-col gap-4">
        {order.shop_orders.map((shopOrder) => (
          <ShopOrderBlock
            key={shopOrder.number}
            shopOrder={shopOrder}
            arriving={shopOrder.arriving}
          />
        ))}
      </div>
      <OrderTotals order={order} />
      <ContinueShopping />
    </div>
  )
}
