import { Link } from '@adonisjs/inertia/react'
import { formatDateTime } from '@shared/format/date'
import { formatNPR } from '@shared/format/money'
import { t } from '~/lib/checkout_text'
import { Button } from '~/components/ui/button'
import { Card, CardContent, CardHeader } from '~/components/ui/card'
import { Separator } from '~/components/ui/separator'

/*
 * The order-complete page's content (docs/08 §2.2, §3.1; 02 J-05, AC-J05-01; 01
 * AC-FR-CHK-004-4; R1-S part 4g-i). The order is the `order` prop, the server's
 * snapshots of what was placed (`orderConfirmationJson`): nothing is worked out
 * here, not a total, not the cash due for a package, and the page prints no
 * name, phone, street or email address.
 *
 * - The heading says the order is placed and takes focus after a visit
 *   (`tabIndex={-1}`; the layout's `useHeadingFocus`, 08 §9.1).
 * - The order number is large and selects whole on one press, so it is easy to
 *   copy; the time is the placement time in Kathmandu (`formatDateTime`).
 * - Whether an email was sent: the order holds an address (`has_email`) or it
 *   does not, as a guest may give none, and then the page says to keep the number.
 * - With two or more shop orders, a line says each shop sends its own package and
 *   each courier is paid for its own.
 * - One block for each shop order, headed by the shop's name: its number, the
 *   lines (title, variant label when there is one, quantity, line total), the
 *   delivery fee, the package total, the cash to pay when it arrives (COD), when the
 *   shop confirms by (only while the shop has not answered and the time is ahead,
 *   `confirm_by`), and the delivery estimate worded as the customer's email words
 *   it (a single number of days when the range is one day, "within" when it starts
 *   at 0). A package the shop rejected or that was cancelled says so instead of
 *   the cash, the deadline and the estimate.
 * - The grand total says "to pay in cash" only for cash on delivery with no
 *   package cancelled, since a cancelled package is not paid for.
 * - Then the delivery district when known and the grand total, and a link back to
 *   the shop. There is no link to an account order page: those pages do not exist
 *   yet, and a guest has no account.
 */
type Money = { amount_minor: number; currency: string }

type ConfirmedLine = {
  title: string
  variant_label: string
  quantity: number
  line_total: Money
}

type ConfirmedShopOrder = {
  number: string
  shop_name: string
  lines: ConfirmedLine[]
  shipping_fee: Money
  total: Money
  cod_amount: Money | null
  est_min_days: number
  est_max_days: number
  confirm_by: string | null
  cancelled: boolean
}

export type ConfirmedOrder = {
  number: string
  placed_at: string
  payment_method: string
  grand_total: Money
  district_name: string | null
  has_email: boolean
  shop_orders: ConfirmedShopOrder[]
}

function estimateText(shopOrder: ConfirmedShopOrder) {
  if (shopOrder.est_min_days === shopOrder.est_max_days) {
    return t('checkout.complete.estimate_exact', { days: shopOrder.est_max_days })
  }
  return shopOrder.est_min_days === 0
    ? t('checkout.complete.estimate_within', { days: shopOrder.est_max_days })
    : t('checkout.complete.estimate', {
        min: shopOrder.est_min_days,
        max: shopOrder.est_max_days,
      })
}

function ShopOrderBlock({ shopOrder }: { shopOrder: ConfirmedShopOrder }) {
  const headingId = `package-${shopOrder.number}`
  return (
    <section aria-labelledby={headingId}>
      <Card>
        <CardHeader className="border-b">
          <h2 id={headingId} className="font-heading text-base leading-snug font-medium">
            {shopOrder.shop_name}
          </h2>
          <p className="text-muted-foreground text-sm">
            {t('checkout.complete.package_number', { number: shopOrder.number })}
          </p>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <ul className="divide-y">
            {shopOrder.lines.map((line, index) => (
              <li
                // Lines have no ID of their own here; the order of a snapshot never changes.
                key={`${index}-${line.title}`}
                className="flex items-start justify-between gap-4 py-3 text-sm first:pt-0 last:pb-0"
              >
                <div className="min-w-0">
                  <p className="font-medium break-words">{line.title}</p>
                  {line.variant_label === '' ? null : (
                    <p className="text-muted-foreground break-words">{line.variant_label}</p>
                  )}
                  <p className="text-muted-foreground">
                    {t('checkout.complete.quantity', { count: line.quantity })}
                  </p>
                </div>
                <span className="font-semibold tabular-nums">
                  {formatNPR(line.line_total.amount_minor)}
                </span>
              </li>
            ))}
          </ul>
          <Separator />
          <dl className="flex flex-col gap-1 text-sm">
            <div className="flex items-baseline justify-between gap-4">
              <dt>{t('checkout.complete.delivery_fee')}</dt>
              <dd className="tabular-nums">{formatNPR(shopOrder.shipping_fee.amount_minor)}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 font-semibold">
              <dt>{t('checkout.complete.package_total')}</dt>
              <dd className="tabular-nums">{formatNPR(shopOrder.total.amount_minor)}</dd>
            </div>
          </dl>
          {shopOrder.cod_amount ? (
            <p className="text-sm font-medium">
              {t('checkout.complete.cod', { amount: formatNPR(shopOrder.cod_amount.amount_minor) })}
            </p>
          ) : null}
          {shopOrder.cancelled ? (
            <p className="text-sm font-medium">{t('checkout.complete.cancelled')}</p>
          ) : null}
          {shopOrder.confirm_by ? (
            <p className="text-sm">
              {t('checkout.complete.accept_by', { time: formatDateTime(shopOrder.confirm_by) })}
            </p>
          ) : null}
          {shopOrder.cancelled ? null : <p className="text-sm">{estimateText(shopOrder)}</p>}
        </CardContent>
      </Card>
    </section>
  )
}

export function OrderConfirmation({ order }: { order: ConfirmedOrder }) {
  return (
    <div className="mx-auto max-w-2xl py-4">
      <h1
        tabIndex={-1}
        className="font-heading mb-4 text-2xl font-semibold tracking-tight outline-none md:text-3xl"
      >
        {t('checkout.complete.heading')}
      </h1>
      <div className="mb-4 flex flex-col gap-1 rounded-lg border p-4">
        <p className="text-muted-foreground text-sm">{t('checkout.complete.number_label')}</p>
        <p className="font-mono text-2xl font-semibold tracking-wide select-all">{order.number}</p>
        <p className="text-muted-foreground text-sm">
          {t('checkout.complete.placed_at', { time: formatDateTime(order.placed_at) })}
        </p>
      </div>
      <p className="mb-4 text-sm">
        {order.has_email ? t('checkout.complete.email_sent') : t('checkout.complete.email_none')}
      </p>
      {order.shop_orders.length >= 2 ? (
        <p className="mb-4 text-sm">{t('checkout.complete.separate')}</p>
      ) : null}
      <div className="flex flex-col gap-4">
        {order.shop_orders.map((shopOrder) => (
          <ShopOrderBlock key={shopOrder.number} shopOrder={shopOrder} />
        ))}
      </div>
      <div className="mt-6 flex flex-col gap-2 rounded-lg border p-4">
        {order.district_name ? (
          <p className="text-sm">
            {t('checkout.complete.district', { district: order.district_name })}
          </p>
        ) : null}
        <p className="flex items-baseline justify-between gap-4 font-semibold">
          <span>
            {order.payment_method === 'cod' && order.shop_orders.every((each) => !each.cancelled)
              ? t('checkout.complete.grand_total_cod')
              : t('checkout.complete.grand_total')}
          </span>
          <span className="text-lg tabular-nums">{formatNPR(order.grand_total.amount_minor)}</span>
        </p>
      </div>
      <Button asChild size="lg" className="mt-6 min-h-11 w-full sm:w-auto md:min-h-9">
        <Link href="/">{t('checkout.complete.continue_shopping')}</Link>
      </Button>
    </div>
  )
}
