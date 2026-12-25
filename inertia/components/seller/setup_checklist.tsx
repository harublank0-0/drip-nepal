import { CheckIcon, CircleIcon } from 'lucide-react'
import { Link } from '@adonisjs/inertia/react'
import { catalogViewable } from '@shared/ui/shop_access'
import { t } from '~/lib/i18n'
import { can, type CurrentShop } from '~/lib/permissions'

/*
 * "Before you can sell" (docs/08 §2.5 root row): the `checklist` prop, the items the server could
 * read from real state for this member (shop_controller.ts), each marked done or not by text, with
 * the icon only reinforcing it (SC 1.4.1), and linked to the page that completes it when the member
 * may open that. The profile adds no item (it cannot be incomplete, docs/08 note 87).
 */
export type ChecklistItem = {
  item:
    | 'seller_agreement'
    | 'shipping_rates'
    | 'pickup_address'
    | 'product_live'
    | 'storefront_published'
  done: boolean
}

const LABEL: Record<ChecklistItem['item'], Parameters<typeof t>[0]> = {
  seller_agreement: 'seller.overview.checklist.seller_agreement',
  shipping_rates: 'seller.overview.checklist.shipping_rates',
  pickup_address: 'seller.overview.checklist.pickup_address',
  product_live: 'seller.overview.checklist.product_live',
  storefront_published: 'seller.overview.checklist.storefront_published',
}

// The page that completes an item, when this member may open it.
function pageOf(item: ChecklistItem['item'], shop: CurrentShop) {
  if (item === 'shipping_rates' || item === 'pickup_address')
    return can(shop, 'shop.shipping.manage') ? ('seller.shipping' as const) : null
  if (item === 'product_live')
    return can(shop, 'shop.products.view') && catalogViewable(shop.status)
      ? ('seller.products' as const)
      : null
  if (item === 'storefront_published') return 'seller.settings' as const
  return null
}

export function SetupChecklist({
  shop,
  checklist,
  live,
}: {
  shop: CurrentShop
  checklist: ChecklistItem[]
  live: boolean
}) {
  return (
    <section aria-labelledby="checklist-heading" className="space-y-4">
      <div className="space-y-1">
        <h2 id="checklist-heading" className="font-heading text-xl font-semibold tracking-tight">
          {live
            ? t('seller.overview.checklist.heading_live')
            : t('seller.overview.checklist.heading')}
        </h2>
        <p className="text-muted-foreground">
          {live ? t('seller.overview.checklist.intro_live') : t('seller.overview.checklist.intro')}
        </p>
      </div>
      <ul className="bg-card divide-y rounded-lg border">
        {checklist.map((entry) => (
          <li key={entry.item} className="flex items-center gap-3 px-4 py-3">
            {entry.done ? (
              <CheckIcon aria-hidden="true" className="text-success size-5 shrink-0" />
            ) : (
              <CircleIcon aria-hidden="true" className="text-muted-foreground size-5 shrink-0" />
            )}
            <span className="flex-1">
              <ChecklistLabel entry={entry} shop={shop} />
            </span>
            <span className={entry.done ? 'font-medium' : 'text-muted-foreground'}>
              {entry.done
                ? t('seller.overview.checklist.done')
                : t('seller.overview.checklist.to_do')}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function ChecklistLabel({ entry, shop }: { entry: ChecklistItem; shop: CurrentShop }) {
  const route = pageOf(entry.item, shop)
  if (!route) return <>{t(LABEL[entry.item])}</>
  return (
    <Link
      route={route}
      routeParams={{ shopSlug: shop.slug }}
      className="text-link underline underline-offset-4"
    >
      {t(LABEL[entry.item])}
    </Link>
  )
}
