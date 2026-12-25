import { Link } from '@adonisjs/inertia/react'
import { formatDateTime } from '@shared/format/date'
import { formatWorkspaceNPR } from '@shared/format/money'
import { listedTotalMinor } from '@shared/ui/listed_total'
import { orderNextStep } from '@shared/ui/order_next_step'
import { t } from '~/lib/i18n'
import { StatusBadge } from '~/components/common/status_badge'
import { NEXT_STEP_LABEL } from '~/components/seller/next_step_label'
import { LinePhoto } from '~/components/seller/line_photo'
import {
  LateChip,
  leadItemText,
  type ShopOrderListItem,
} from '~/components/seller/shop_orders_table'

/*
 * The newest orders (docs/08 §2.5 root row), whatever the period: the photo and name of the first
 * line, the number, when, how much, the status and what comes next. The rows are `listShopOrders`'
 * own, so they carry no contact details (07 §5.2 rule 1). The whole row opens the order by the one
 * link in it.
 */
export function RecentOrders({
  shopSlug,
  orders,
}: {
  shopSlug: string
  orders: ShopOrderListItem[]
}) {
  return (
    <section aria-labelledby="recent-heading" className="bg-card rounded-md border">
      <div className="flex items-center justify-between gap-3 px-4 pt-4 pb-2">
        <h2 id="recent-heading" className="font-medium">
          {t('seller.today.recent_heading')}
        </h2>
        {orders.length > 0 && (
          <Link
            route="seller.orders"
            routeParams={{ shopSlug }}
            className="text-link inline-flex min-h-11 items-center text-sm underline underline-offset-4 md:min-h-6"
          >
            {t('seller.today.recent_all')}
          </Link>
        )}
      </div>
      {orders.length === 0 ? (
        <p className="text-muted-foreground px-4 pb-4 text-sm">{t('seller.today.recent_none')}</p>
      ) : (
        <ul className="divide-y border-t">
          {orders.map((order) => (
            <Row key={order.number} shopSlug={shopSlug} order={order} />
          ))}
        </ul>
      )}
    </section>
  )
}

function Row({ shopSlug, order }: { shopSlug: string; order: ShopOrderListItem }) {
  const next = orderNextStep(order)
  return (
    <li className="hover:bg-accent focus-within:bg-accent relative flex items-start gap-3 px-4 py-3 md:items-center">
      <LinePhoto photo={order.lead_item.photo} className="w-12" />
      <div className="grid min-w-0 flex-1 gap-x-4 gap-y-1 md:grid-cols-[minmax(0,1fr)_7rem_9rem_10rem] md:items-center">
        <div className="min-w-0">
          <Link
            route="seller.order"
            routeParams={{ shopSlug, shopOrderNumber: order.number }}
            className="text-link font-medium whitespace-nowrap underline underline-offset-4 after:absolute after:inset-0"
          >
            {order.number}
          </Link>
          <p className="truncate text-sm">{leadItemText(order)}</p>
          <time dateTime={order.placed_at} className="text-muted-foreground block text-xs">
            {formatDateTime(order.placed_at)}
          </time>
        </div>
        <p className="font-medium whitespace-nowrap tabular-nums md:text-end">
          {formatWorkspaceNPR(listedTotalMinor(order.total, order.not_supplied))}
        </p>
        <p className="flex flex-wrap items-center gap-1.5">
          <StatusBadge entity="shop_order" state={order.status} />
          {order.late && <LateChip />}
        </p>
        <p className="text-sm">
          {next === null ? (
            <span className="text-muted-foreground">{t('seller.orders.next.none')}</span>
          ) : (
            t(NEXT_STEP_LABEL[next])
          )}
        </p>
      </div>
    </li>
  )
}
