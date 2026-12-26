import type { ReactNode } from 'react'
import {
  BanknoteIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  RotateCcwIcon,
  TruckIcon,
  type LucideIcon,
} from 'lucide-react'
import { formatNPR } from '@shared/format/money'
import { t } from '~/lib/i18n'

/*
 * Delivery, payment and returns on the product page, before "Add to cart"
 * (docs/08 §1.1, §4.3, §6.2): what a cash-on-delivery buyer asks before
 * deciding, in one list under the options. Delivery is a line per zone with
 * its fee and estimate (the server's `delivery`), payment is cash on
 * delivery, and returns is the shop's own policy, which can run to 5,000
 * characters: one of a line or two (140 characters, no line break) is shown
 * as it is, a longer one is a native `<details>` that shows its first two
 * lines and opens to all of it, so it works without JavaScript and by
 * keyboard. Strings are the page's existing ones, and two new ones for the
 * fold.
 */
type Money = { amount_minor: number; currency: string }
export type DeliveryZone = {
  zone_code: string
  zone_name: string
  fee: Money
  est_min_days: number
  est_max_days: number
}

function Row({
  icon: Icon,
  label,
  children,
}: {
  icon: LucideIcon
  label: string
  children: ReactNode
}) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 py-3.5">
      <dt className="text-muted-foreground flex items-start gap-2">
        <Icon aria-hidden="true" strokeWidth={1.5} className="mt-0.5 size-4 shrink-0" />
        {label}
      </dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  )
}

// A policy of a line or two is shown as it is; a longer one is folded (about three lines on a phone).
const FOLDED_AFTER = 140
const isLong = (text: string) => text.length > FOLDED_AFTER || text.includes('\n')

export function ServiceSummary({
  delivery,
  returnPolicy,
}: {
  delivery: DeliveryZone[]
  returnPolicy: string
}) {
  return (
    <dl className="bg-muted/60 divide-y rounded-xl px-4 text-sm">
      {delivery.length > 0 ? (
        <Row icon={TruckIcon} label={t('storefront.product.delivery_heading')}>
          <ul className="flex flex-col gap-1">
            {delivery.map((zone) => (
              <li key={zone.zone_code}>
                {t('storefront.product.delivery_zone', {
                  zone: zone.zone_name,
                  fee: formatNPR(zone.fee.amount_minor),
                })}{' '}
                <span className="text-muted-foreground">
                  {zone.est_min_days === zone.est_max_days
                    ? t('storefront.product.delivery_days_exact', { days: zone.est_max_days })
                    : zone.est_min_days === 0
                      ? t('storefront.product.delivery_days_within', { days: zone.est_max_days })
                      : t('storefront.product.delivery_days', {
                          min: zone.est_min_days,
                          max: zone.est_max_days,
                        })}
                </span>
              </li>
            ))}
          </ul>
          {/* Checkout charges the courier's rate for the address; this is the shop's own for the zone. */}
          <p className="text-muted-foreground">{t('storefront.product.delivery_note')}</p>
        </Row>
      ) : null}
      <Row icon={BanknoteIcon} label={t('storefront.product.payment_heading')}>
        {t('storefront.product.payment_cod')}
        {/* AC-FR-CAT-012-2: the listing says until when an order can be cancelled. */}
        <p className="text-muted-foreground">{t('storefront.product.cancel_note')}</p>
      </Row>
      <Row icon={RotateCcwIcon} label={t('storefront.product.returns_heading')}>
        {isLong(returnPolicy) ? (
          <details className="group">
            <summary className="focus-visible:outline-ring flex cursor-pointer list-none flex-col items-start gap-1 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
              <span
                aria-hidden="true"
                className="line-clamp-2 whitespace-pre-line group-open:hidden"
              >
                {returnPolicy}
              </span>
              <span className="text-foreground inline-flex items-center gap-1 font-medium group-open:hidden">
                {t('storefront.product.returns_more')}
                <ChevronDownIcon aria-hidden="true" className="size-4" />
              </span>
              <span className="text-foreground hidden items-center gap-1 font-medium group-open:inline-flex">
                {t('storefront.product.returns_less')}
                <ChevronUpIcon aria-hidden="true" className="size-4" />
              </span>
            </summary>
            <p className="mt-2 whitespace-pre-line">{returnPolicy}</p>
          </details>
        ) : (
          <p>{returnPolicy}</p>
        )}
      </Row>
    </dl>
  )
}
