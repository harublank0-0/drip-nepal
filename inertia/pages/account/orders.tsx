import { Head, usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { formatDateTime } from '@shared/format/date'
import { formatNPR } from '@shared/format/money'
import { listedTotalMinor } from '@shared/ui/listed_total'
import type { InertiaProps } from '~/types'
import { orderStatusLabel, t, type OrderStatus } from '~/lib/orders_text'
import { Button } from '~/components/ui/button'
import { EmptyState } from '~/components/common/empty_state'
import { TOUCH_BUTTON } from '~/lib/forms'

/*
 * `/account/orders` (docs/08 §2.4 `account/orders`; 02 J-07 step 1; 01 FR-ORD-001;
 * R1-S part 5c): the signed-in customer's orders, newest first, rendered in the
 * browser in the account layout. Its props are one cursor page of `listMyOrders`
 * (`orders`) and the next page's cursor (`next_cursor`, null on the last page),
 * from app/controllers/account/orders/orders_controller.ts.
 *
 * - The heading takes focus after a visit (`tabIndex={-1}`; the layout's
 *   `useHeadingFocus`, 08 §9.1).
 * - One card for each order: its number, a link to its page, as the card's
 *   heading; then when it was placed (Kathmandu time, `formatDateTime`), its
 *   status in words, its total less what a shop could not supply
 *   (`listedTotalMinor`) and how many packages it has.
 * - No order: "You haven't ordered anything yet" and a link to the shop (02 J-07
 *   "Empty" row).
 * - Cursors go forward only (08 §7.2), as on the seller lists: "Older orders"
 *   opens the next page (`?cursor=`), and a later page offers "Newest orders"
 *   back to the first.
 */
type OrderListItem = {
  number: string
  placed_at: string
  status: OrderStatus
  grand_total: { amount_minor: number; currency: string }
  not_supplied: { amount_minor: number; currency: string } | null
  shop_order_count: number
  shop_orders: { number: string; status: string }[]
}

type Props = InertiaProps<{
  orders: OrderListItem[]
  next_cursor: string | null
}>

function OrderCard({ order }: { order: OrderListItem }) {
  return (
    <li className="rounded-lg border p-4">
      <h2 className="font-heading text-base leading-snug font-medium">
        <Link
          route="account.order"
          routeParams={{ orderNumber: order.number }}
          className="text-link underline underline-offset-4"
        >
          {t('orders.list.order', { number: order.number })}
        </Link>
      </h2>
      <p className="text-muted-foreground text-sm">
        {t('orders.list.placed_at', { time: formatDateTime(order.placed_at) })}
      </p>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">{t('orders.list.status')}</dt>
        <dd>{orderStatusLabel(order.status)}</dd>
        <dt className="text-muted-foreground">{t('orders.list.total')}</dt>
        <dd className="tabular-nums">
          {formatNPR(listedTotalMinor(order.grand_total, order.not_supplied))}
        </dd>
        <dt className="text-muted-foreground">{t('orders.list.packages')}</dt>
        <dd>{t('orders.list.package_count', { count: order.shop_order_count })}</dd>
      </dl>
    </li>
  )
}

export default function AccountOrders({ orders, next_cursor: next }: Props) {
  const onLaterPage = usePage().url.includes('cursor=')
  return (
    <>
      <Head title={t('orders.list.title')} />
      <div className="max-w-2xl space-y-6">
        <header className="space-y-2">
          <h1
            tabIndex={-1}
            className="font-display text-3xl leading-tight font-semibold tracking-tight break-words outline-none md:text-4xl"
          >
            {t('orders.list.heading')}
          </h1>
          {orders.length > 0 ? (
            <p className="text-muted-foreground">{t('orders.list.intro')}</p>
          ) : null}
        </header>
        {orders.length === 0 ? (
          <EmptyState
            display
            heading={t('orders.list.empty_heading')}
            body={t('orders.list.empty_body')}
          >
            <Button asChild className={TOUCH_BUTTON}>
              <Link href="/">{t('orders.list.shop')}</Link>
            </Button>
          </EmptyState>
        ) : (
          <ul className="flex flex-col gap-4">
            {orders.map((order) => (
              <OrderCard key={order.number} order={order} />
            ))}
          </ul>
        )}
        {next || onLaterPage ? (
          <nav className="flex gap-4" aria-label={t('orders.list.pages')}>
            {onLaterPage ? (
              <Link route="account.orders" className="text-link underline underline-offset-4">
                {t('orders.list.newest')}
              </Link>
            ) : null}
            {next ? (
              <Link
                route="account.orders"
                qs={{ cursor: next }}
                className="text-link underline underline-offset-4"
              >
                {t('orders.list.older')}
              </Link>
            ) : null}
          </nav>
        ) : null}
      </div>
    </>
  )
}
