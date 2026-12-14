import type { LocationServices } from '@shared/location/services'
import { useEffect, useRef, useState } from 'react'
import { Head } from '@inertiajs/react'
import { formatNPR } from '@shared/format/money'
import { profileEditable } from '@shared/ui/shop_access'
import {
  coversEveryDistrict,
  offeredDistricts,
  type DeliveryAreas,
  type ShopShipping,
} from '@shared/ui/shop_shipping'
import type { InertiaProps } from '~/types'
import { t } from '~/lib/i18n'
import { can } from '~/lib/permissions'
import { Alert, AlertDescription } from '~/components/ui/alert'
import { ShopShippingForm } from '~/components/seller/shop_shipping_form'
import { PickupAddresses } from '~/components/seller/pickup_addresses'
import { CourierSettingsForm } from '~/components/seller/courier_settings_form'
import { CourierAccounts, type ShopLogistics } from '~/components/seller/courier_accounts'
import type { PickupAddress } from '~/components/seller/pickup_address_form'
import type { Place } from '~/components/forms/location_cascade'
import { CircleCheckIcon, CircleIcon } from 'lucide-react'
import { cn } from '~/lib/utils'

/*
 * `/seller/{shopSlug}/shipping` (docs/08 §2.5 `/shipping` row; R1-S part
 * 1c), rendered in the browser in the seller layout. Props from the
 * controller (app/controllers/seller/shops/shop_controller.ts):
 * `shipping`, what `getShopShipping` answers; `delivery_areas`, the zones
 * and the districts by province (public reference data); and, for members
 * with `shop.shipping.manage` while the shop is `active`, `pickup_addresses`
 * and `provinces` (what `listProvinces` answers, the pickup form's first
 * step: an address cascade, not the delivery areas), and `logistics`, the
 * Courier section's settings and accounts (what `getLogisticsSettings`
 * answers without its pickup addresses; R1-S part 6c-i).
 *
 * - Delivery areas and rates: whether shipping is set up (the overview's
 *   "Shipping zones and rates set" item and the publish gate's condition),
 *   then the form (`ShopShippingForm`) for a role with
 *   `shop.shipping.manage` in a shop whose status lets it change them
 *   (`profileEditable`, the server's "profile, shipping" gate: the owner
 *   alone while `pending_review` or `rejected`, OD-47), else the saved
 *   coverage and rates read-only, with a line saying why.
 * - Courier (docs/08 §2.5 "Courier section of Shipping" row), when `logistics`
 *   is there: "How you send parcels" (`CourierSettingsForm`, mounted per
 *   settings version so a reload starts it from what is saved), then the
 *   Nepal Can Move accounts (`CourierAccounts`), whose add, re-key and
 *   disable are the owner's (`shop.courier_accounts.manage`).
 * - Pickup addresses (`PickupAddresses`), when the props are there.
 * The UI hides; the server decides (docs/08 §11.6).
 */
type Props = InertiaProps<{
  shipping: ShopShipping
  delivery_areas: DeliveryAreas
  pickup_addresses?: PickupAddress[]
  provinces?: Place[]
  // Which outside services the pickup form's location may use; the field reads it.
  location_services?: LocationServices
  logistics?: ShopLogistics
}>

export default function SellerShipping({
  shipping,
  delivery_areas: areas,
  pickup_addresses: pickups,
  provinces,
  logistics,
  current_shop: current,
}: Props) {
  // "Saved" outlives the settings form, which is mounted again once the props catch up, so
  // focus goes to it after a save, and to the heading after a discard (08 §7.3 rule 1).
  const [courierSaved, setCourierSaved] = useState(false)
  const [courierFocus, setCourierFocus] = useState<{ target: 'saved' | 'heading'; turn: number }>()
  const savedRef = useRef<HTMLDivElement>(null)
  const modeHeadingRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (!courierFocus) return
    if (courierFocus.target === 'saved') savedRef.current?.focus()
    else modeHeadingRef.current?.focus()
  }, [courierFocus])
  const focusCourier = (target: 'saved' | 'heading') =>
    setCourierFocus((previous) => ({ target, turn: (previous?.turn ?? 0) + 1 }))
  if (!current) return null
  const permitted = can(current, 'shop.shipping.manage')
  const editable = permitted && profileEditable(current.status, current.role)
  let reason: string | null = null
  if (!permitted) reason = t('seller.shipping.read_only_role')
  else if (!editable) reason = t('seller.shipping.read_only_status')
  return (
    <>
      <Head title={t('seller.shipping.page_title', { name: current.name })} />
      <div className="max-w-3xl space-y-10">
        <header className="space-y-2">
          <h1
            tabIndex={-1}
            className="font-heading text-2xl font-semibold tracking-tight outline-none md:text-3xl"
          >
            {t('seller.shipping.heading')}
          </h1>
          <p className="text-muted-foreground">{t('seller.shipping.intro')}</p>
        </header>
        <section aria-labelledby="shipping-delivery-heading" className="space-y-4">
          <div className="space-y-1">
            <h2
              id="shipping-delivery-heading"
              className="font-heading text-xl font-semibold tracking-tight"
            >
              {t('seller.shipping.delivery_heading')}
            </h2>
            <p
              className={cn(
                'flex items-center gap-2',
                shipping.configured ? 'font-medium' : 'text-muted-foreground'
              )}
            >
              {shipping.configured ? (
                <CircleCheckIcon aria-hidden="true" className="text-success size-5 shrink-0" />
              ) : (
                <CircleIcon aria-hidden="true" className="size-5 shrink-0" />
              )}
              {shipping.configured
                ? t('seller.shipping.configured')
                : t('seller.shipping.not_configured')}
            </p>
          </div>
          {reason && (
            <Alert role="status">
              <AlertDescription>{reason}</AlertDescription>
            </Alert>
          )}
          {editable ? (
            <ShopShippingForm shipping={shipping} areas={areas} slug={current.slug} />
          ) : (
            <ShippingSummary shipping={shipping} areas={areas} />
          )}
        </section>
        {logistics && (
          <section aria-labelledby="shipping-courier-heading" className="space-y-6">
            <div className="space-y-1">
              <h2
                id="shipping-courier-heading"
                className="font-heading text-xl font-semibold tracking-tight"
              >
                {t('seller.shipping.courier.heading')}
              </h2>
              <p className="text-muted-foreground">{t('seller.shipping.courier.intro')}</p>
            </div>
            <div className="space-y-4">
              <h3
                ref={modeHeadingRef}
                tabIndex={-1}
                className="font-heading text-lg font-semibold tracking-tight outline-none"
              >
                {t('seller.shipping.courier.mode_heading')}
              </h3>
              {courierSaved && (
                <Alert ref={savedRef} tabIndex={-1} role="status" className="outline-none">
                  <AlertDescription>{t('seller.shipping.courier.saved')}</AlertDescription>
                </Alert>
              )}
              <CourierSettingsForm
                key={logistics.settings.version}
                settings={logistics.settings}
                accounts={logistics.accounts}
                slug={current.slug}
                onSaved={() => {
                  setCourierSaved(true)
                  focusCourier('saved')
                }}
                onDiscarded={() => {
                  setCourierSaved(false)
                  focusCourier('heading')
                }}
                onEdited={() => setCourierSaved(false)}
              />
            </div>
            <CourierAccounts
              accounts={logistics.accounts}
              slug={current.slug}
              isOwner={can(current, 'shop.courier_accounts.manage')}
            />
          </section>
        )}
        {pickups && provinces && (
          <section aria-labelledby="shipping-pickup-heading" className="space-y-4">
            <div className="space-y-1">
              <h2
                id="shipping-pickup-heading"
                className="font-heading text-xl font-semibold tracking-tight"
              >
                {t('seller.shipping.pickup.heading')}
              </h2>
              <p className="text-muted-foreground">{t('seller.shipping.pickup.intro')}</p>
            </div>
            <PickupAddresses addresses={pickups} provinces={provinces} slug={current.slug} />
          </section>
        )}
      </div>
    </>
  )
}

// Between district names in the read-only list (English, the UI's language, docs/08 §11.8).
const LIST_SEPARATOR = ', '

// The saved coverage and rates, for a member who may not change them; fees through `formatNPR`.
function ShippingSummary({ shipping, areas }: { shipping: ShopShipping; areas: DeliveryAreas }) {
  const covered = new Set(shipping.coverage)
  const all = coversEveryDistrict(shipping, areas)
  const provinces = areas.provinces
    .map((province) => ({
      name: province.name,
      districts: province.districts.filter((district) => covered.has(district.code)),
    }))
    .filter((province) => province.districts.length > 0)
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h3 className="font-heading text-lg font-semibold">
          {t('seller.shipping.coverage_legend')}
        </h3>
        {all && (
          <p>
            {t('seller.shipping.all_districts_note', { count: offeredDistricts(areas).length })}
          </p>
        )}
        {!all && provinces.length === 0 && (
          <p className="text-muted-foreground">{t('seller.shipping.no_coverage')}</p>
        )}
        {!all && provinces.length > 0 && (
          <dl className="divide-y rounded-lg border">
            {provinces.map((province) => (
              <div key={province.name} className="grid gap-1 px-4 py-3 sm:grid-cols-3 sm:gap-4">
                <dt className="text-sm font-medium">{province.name}</dt>
                <dd className="break-words sm:col-span-2">
                  {province.districts.map((district) => district.name).join(LIST_SEPARATOR)}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      <div className="space-y-2">
        <h3 className="font-heading text-lg font-semibold">{t('seller.shipping.rates_legend')}</h3>
        <dl className="divide-y rounded-lg border">
          {areas.zones.map((zone) => {
            const rate = shipping.rates.find((saved) => saved.zone_code === zone.code)
            return (
              <div key={zone.code} className="grid gap-1 px-4 py-3 sm:grid-cols-3 sm:gap-4">
                <dt className="text-sm font-medium">{zone.name}</dt>
                <dd className="sm:col-span-2">
                  {rate
                    ? t('seller.shipping.rate_summary', {
                        fee: formatNPR(rate.fee.amount_minor),
                        min: rate.est_min_days,
                        max: rate.est_max_days,
                      })
                    : t('seller.shipping.no_rate')}
                </dd>
              </div>
            )
          })}
        </dl>
      </div>
    </div>
  )
}
