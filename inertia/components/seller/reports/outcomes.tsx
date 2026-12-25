import type { ReactNode } from 'react'
import { Link } from '@adonisjs/inertia/react'
import { DELIVERY_STEPS, type DeliveryStep } from '@shared/orders/parcel_step'
import { t } from '~/lib/i18n'
import type { Day } from '~/components/seller/today/day_text'

/*
 * What became of the orders of the period and of their parcels (docs/08 §2.5 `/reports`; 01
 * FR-SHOP-017). Every order that reached the shop is sold, cancelled or rejected, each with why, so
 * the three add up; `sold` is the number of orders of the figures above. The parcels are at the
 * steps of the delivery page, and those that arrived are held against those that came back.
 */
export type CancelReason =
  | 'customer_cancelled'
  | 'payment_expired'
  | 'acceptance_timeout'
  | 'admin_cancelled'
  | 'shop_frozen'
  | 'undeliverable'
  | 'stock_unavailable_after_payment'
export type RejectReason = 'out_of_stock' | 'cannot_fulfil' | 'pricing_error' | 'other'

export type Outcomes = {
  placed: number
  sold: number
  cancelled: { reason: CancelReason; orders: number }[]
  rejected: { reason: RejectReason; orders: number }[]
  units_gone: number
}
export type Deliveries = { steps: Record<DeliveryStep, number>; delivered_at_first: number }

type TextKey = Parameters<typeof t>[0]

const CANCELLED: Record<CancelReason, TextKey> = {
  customer_cancelled: 'seller.reports.cancelled.customer_cancelled',
  payment_expired: 'seller.reports.cancelled.payment_expired',
  acceptance_timeout: 'seller.reports.cancelled.acceptance_timeout',
  admin_cancelled: 'seller.reports.cancelled.admin_cancelled',
  shop_frozen: 'seller.reports.cancelled.shop_frozen',
  undeliverable: 'seller.reports.cancelled.undeliverable',
  stock_unavailable_after_payment: 'seller.reports.cancelled.stock_unavailable_after_payment',
}
const REJECTED: Record<RejectReason, TextKey> = {
  out_of_stock: 'seller.order.reject_reason.out_of_stock',
  cannot_fulfil: 'seller.order.reject_reason.cannot_fulfil',
  pricing_error: 'seller.order.reject_reason.pricing_error',
  other: 'seller.order.reject_reason.other',
}
const STEP: Record<DeliveryStep, TextKey> = {
  to_pack: 'seller.orders.parcel.to_pack',
  ready_for_pickup: 'seller.orders.parcel.ready_for_pickup',
  booking_problem: 'seller.orders.parcel.booking_problem',
  on_the_way: 'seller.orders.parcel.on_the_way',
  delivery_failed: 'seller.orders.parcel.delivery_failed',
  returning: 'seller.orders.parcel.returning',
  delivered: 'seller.delivery.tab.delivered',
  returned: 'seller.delivery.tab.returned',
}

const number = (count: number) => t('seller.today.number', { count })

// A `part` is of the line above it, with no border between them.
function Line({ label, count, part }: { label: ReactNode; count: number; part?: boolean }) {
  return (
    <div
      className={
        part
          ? 'text-muted-foreground flex gap-4 py-1 pl-4'
          : 'flex gap-4 border-t py-2 first:border-t-0'
      }
    >
      <dt className="min-w-0 flex-1">{label}</dt>
      <dd className="tabular-nums">{number(count)}</dd>
    </div>
  )
}

export function OrderOutcomes({
  shopSlug,
  day,
  outcomes,
}: {
  shopSlug: string
  day: Day
  outcomes: Outcomes
}) {
  const range = {
    from: day.from,
    to: day.to,
    ...(day.channel === null ? {} : { channel: day.channel }),
  }
  const total = (parts: { orders: number }[]) => parts.reduce((sum, part) => sum + part.orders, 0)
  const opened = (label: string, orders: number, qs: Record<string, string>) =>
    orders === 0 ? (
      label
    ) : (
      <Link
        route="seller.orders"
        routeParams={{ shopSlug }}
        qs={{ ...qs, ...range }}
        className="text-link underline underline-offset-4"
      >
        {label}
      </Link>
    )
  const cancelled = total(outcomes.cancelled)
  const rejected = total(outcomes.rejected)
  return (
    <section aria-labelledby="outcomes-heading" className="bg-card rounded-md border p-4 text-sm">
      <h2 id="outcomes-heading" className="text-base font-medium">
        {t('seller.reports.outcomes_heading')}
      </h2>
      <p className="text-muted-foreground mt-1">
        {t('seller.reports.outcomes_placed', { count: outcomes.placed })}
      </p>
      <dl className="mt-2">
        <Line
          label={opened(t('seller.reports.outcome.sold'), outcomes.sold, { sold: 'true' })}
          count={outcomes.sold}
        />
        <Line
          label={opened(t('seller.reports.outcome.cancelled'), cancelled, {
            status: 'cancelled',
          })}
          count={cancelled}
        />
        {outcomes.cancelled.map((part) => (
          <Line key={part.reason} part label={t(CANCELLED[part.reason])} count={part.orders} />
        ))}
        <Line
          label={opened(t('seller.reports.outcome.rejected'), rejected, { status: 'rejected' })}
          count={rejected}
        />
        {outcomes.rejected.map((part) => (
          <Line key={part.reason} part label={t(REJECTED[part.reason])} count={part.orders} />
        ))}
      </dl>
      {outcomes.units_gone > 0 && (
        <p className="text-muted-foreground mt-2 border-t pt-2">
          {t('seller.reports.units_gone', { count: outcomes.units_gone })}
        </p>
      )}
    </section>
  )
}

export function DeliveryOutcomes({ deliveries }: { deliveries: Deliveries }) {
  const { steps, delivered_at_first: atFirst } = deliveries
  const parcels = DELIVERY_STEPS.reduce((sum, step) => sum + steps[step], 0)
  const finished = steps.delivered + steps.returned
  return (
    <section aria-labelledby="deliveries-heading" className="bg-card rounded-md border p-4 text-sm">
      <h2 id="deliveries-heading" className="text-base font-medium">
        {t('seller.reports.deliveries_heading')}
      </h2>
      <p className="text-muted-foreground mt-1">
        {t('seller.reports.deliveries_parcels', { count: parcels })}
      </p>
      {parcels > 0 && (
        <dl className="mt-2">
          {DELIVERY_STEPS.filter((step) => steps[step] > 0).map((step) => (
            <Line key={step} label={t(STEP[step])} count={steps[step]} />
          ))}
        </dl>
      )}
      {finished > 0 && (
        <p className="text-muted-foreground mt-2 border-t pt-2">
          {t('seller.reports.deliveries_finished', {
            delivered: steps.delivered,
            finished,
            first: atFirst,
          })}
        </p>
      )}
    </section>
  )
}
