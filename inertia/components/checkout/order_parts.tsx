import { useStorefront } from '~/hooks/use_storefront'
import type { ReactNode } from 'react'
import { Link } from '@adonisjs/inertia/react'
import { formatDateTime } from '@shared/format/date'
import { formatNPR } from '@shared/format/money'
import { estimateLabel, t } from '~/lib/checkout_text'
import { t as shopText } from '~/lib/i18n'
import type { SocialValues } from '@shared/ui/social_links'
import { ShopLinks } from '~/components/common/shop_links'
import { Button } from '~/components/ui/button'
import { Card, CardContent, CardHeader } from '~/components/ui/card'
import { Separator } from '~/components/ui/separator'
import { LineThumb } from '~/components/checkout/line_thumb'
import { cn } from '~/lib/utils'

/*
 * The parts of a placed order that the order-complete page and the tracking page
 * print alike (docs/08 §2.2, §3.1; 02 J-05, AC-J05-01, J-07 steps 1 and 2; 01
 * AC-FR-CHK-004-4; R1-S parts 4g-i and 5a). The order is a server prop, the
 * snapshots of what was placed (`orderConfirmationJson`, `trackedOrderJson`):
 * nothing here works out what a package's rejected units cost or the cash due, and nothing here
 * prints a name, phone, street or email address.
 *
 * - `ShopOrderBlock`: one card for a shop order, headed by the shop's name: its
 *   number, the lines (title, variant label when there is one, quantity, line
 *   total), the delivery fee, the package total, the cash to pay when it arrives
 *   (COD), when the shop confirms by (only while the shop has not answered and the
 *   time is ahead, `confirm_by`), and the delivery estimate worded as the
 *   customer's email words it (a single number of days when the range is one day,
 *   "within" when it starts at 0). A package the shop rejected or that was
 *   cancelled says so instead of the cash, the deadline and the estimate. The
 *   tracking page adds `lead`, the package's progress and shipment, above the
 *   lines, and `firstLink`, its Chat button, first in the row of the shop's links.
 * - `OrderTotals`: the delivery district when known and the grand total, which says
 *   "to pay in cash" only for cash on delivery with no package cancelled, since a
 *   cancelled package is not paid for.
 * - `ContinueShopping`: the link back to the shop.
 */
export type Money = { amount_minor: number; currency: string }

type ConfirmedLine = {
  title: string
  variant_label: string
  quantity: number
  // How many of them the shop could not supply; the package's cash is without them.
  rejected_quantity: number
  line_total: Money
  image: { src: string; srcset: string } | null
}

export type ConfirmedShopOrder = {
  number: string
  shop_name: string
  // The shop's handles as they are now; the buttons are built from them.
  shop_social: SocialValues
  lines: ConfirmedLine[]
  shipping_fee: Money
  total: Money
  // What the units the shop could not supply took off `total`; null when nothing.
  not_supplied: Money | null
  cod_amount: Money | null
  est_min_days: number
  est_max_days: number
  confirm_by: string | null
  cancelled: boolean
}

// The order before its shop orders, which the tracking page's order shares.
export type ConfirmedOrderHead = {
  number: string
  placed_at: string
  payment_method: string
  grand_total: Money
  district_name: string | null
  has_email: boolean
}

export type ConfirmedOrder = ConfirmedOrderHead & {
  // `arriving`: the parcel was neither handed over nor turned back.
  shop_orders: (ConfirmedShopOrder & { arriving: boolean })[]
}

export function ShopOrderBlock({
  shopOrder,
  lead,
  firstLink,
  arriving = true,
}: {
  shopOrder: ConfirmedShopOrder
  // Above the lines: the package's progress and shipment (the tracking page).
  lead?: ReactNode
  // The button that comes first in the row of the shop's links (the tracking page's Chat button),
  // built by the caller, so this block imports no module of it and the order-complete page has none.
  firstLink?: ReactNode
  // False once the parcel was handed over or turned back, so the delivery estimate has gone.
  arriving?: boolean
}) {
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
          <ShopLinks
            className="mt-2"
            social={shopOrder.shop_social}
            shop={shopOrder.shop_name}
            message={shopText('common.shop_links.about_order', { number: shopOrder.number })}
            chat={firstLink}
          />
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {lead ? (
            <>
              {lead}
              <Separator />
            </>
          ) : null}
          <ul className="divide-y">
            {shopOrder.lines.map((line, index) => (
              <li
                // Lines have no ID of their own here; the order of a snapshot never changes.
                key={`${index}-${line.title}`}
                className="flex items-start justify-between gap-4 py-3 text-sm first:pt-0 last:pb-0"
              >
                <LineThumb image={line.image} />
                <div className="min-w-0 flex-1">
                  <p className="font-medium break-words">{line.title}</p>
                  {line.variant_label === '' ? null : (
                    <p className="text-muted-foreground break-words">{line.variant_label}</p>
                  )}
                  <p className="text-muted-foreground">
                    {t('checkout.complete.quantity', { count: line.quantity })}
                  </p>
                  {line.rejected_quantity > 0 && !shopOrder.cancelled ? (
                    <p>{t('checkout.complete.rejected', { count: line.rejected_quantity })}</p>
                  ) : null}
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
            {shopOrder.not_supplied ? (
              <div className="flex items-baseline justify-between gap-4">
                <dt>{t('checkout.complete.not_supplied')}</dt>
                <dd className="tabular-nums">{formatNPR(-shopOrder.not_supplied.amount_minor)}</dd>
              </div>
            ) : null}
            <div className="flex items-baseline justify-between gap-4 font-semibold">
              <dt>{t('checkout.complete.package_total')}</dt>
              <dd className="tabular-nums">
                {formatNPR(
                  shopOrder.total.amount_minor - (shopOrder.not_supplied?.amount_minor ?? 0)
                )}
              </dd>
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
          {shopOrder.cancelled || !arriving ? null : (
            <p className="text-sm">
              {estimateLabel(shopOrder.est_min_days, shopOrder.est_max_days)}
            </p>
          )}
        </CardContent>
      </Card>
    </section>
  )
}

export function OrderTotals({
  order,
  className,
}: {
  order: Pick<ConfirmedOrder, 'district_name' | 'grand_total'> & {
    shop_orders: Pick<ConfirmedShopOrder, 'cod_amount' | 'not_supplied'>[]
  }
  className?: string
}) {
  const cashDue = order.shop_orders.every((each) => each.cod_amount !== null)
  // A unit the shop could not supply is not paid for (05 §3.6).
  const total = order.shop_orders.reduce(
    (sum, each) => sum - (each.not_supplied?.amount_minor ?? 0),
    order.grand_total.amount_minor
  )
  return (
    <div className={cn('mt-6 flex flex-col gap-2 rounded-lg border p-4', className)}>
      {order.district_name ? (
        <p className="text-sm">
          {t('checkout.complete.district', { district: order.district_name })}
        </p>
      ) : null}
      <p className="flex items-baseline justify-between gap-4 font-semibold">
        <span>
          {cashDue ? t('checkout.complete.grand_total_cod') : t('checkout.complete.grand_total')}
        </span>
        <span className="text-lg tabular-nums">{formatNPR(total)}</span>
      </p>
    </div>
  )
}

export function ContinueShopping({ className }: { className?: string }) {
  const { paths } = useStorefront()
  return (
    <Button
      asChild
      size="lg"
      className={cn('mt-6 min-h-11 w-full sm:w-auto md:min-h-9', className)}
    >
      <Link href={paths.home}>{t('checkout.complete.continue_shopping')}</Link>
    </Button>
  )
}
