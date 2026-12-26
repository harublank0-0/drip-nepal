import { useId } from 'react'
import { usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { ChevronDownIcon } from 'lucide-react'
import type { Data } from '@generated/data'
import { memberRoutesOpen } from '@shared/ui/shop_access'
import { useDetailsDismiss } from '~/hooks/use_details_dismiss'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'

/*
 * The public headers' way into the seller area (docs/08 §4.3; FR-SHOP-006),
 * from the `seller_shops` shared prop. Only shops whose overview opens for
 * this user count (`memberRoutesOpen`, docs/07 §4.4). With one it is the
 * link "Your shop"; with more, "Your shops" is a native `<details>` disclosure
 * of links, one to each shop's overview, so they are in the server HTML and no
 * menu library loads with every page (§10.1); with none it renders nothing.
 * Links, not a select that navigates on change (SC 3.2.2). `expanded` lists the links under a
 * heading instead: the storefront's phone menu is a native modal `<dialog>`,
 * where the links are shown at once.
 */
export function MyShopsLink({
  className,
  expanded = false,
}: {
  className: string
  expanded?: boolean
}) {
  const headingId = useId()
  const { seller_shops: shops } = usePage<Data.SharedProps>().props
  const open = shops?.filter((shop) => memberRoutesOpen(shop.status, shop.role)) ?? []
  if (open.length === 0) return null
  if (open.length === 1) {
    return (
      <Link route="seller.overview" routeParams={{ shopSlug: open[0].slug }} className={className}>
        {t('common.account.shop_link')}
      </Link>
    )
  }
  if (expanded) {
    return (
      <div role="group" aria-labelledby={headingId}>
        <p id={headingId} className="text-muted-foreground text-sm">
          {t('common.account.shops_menu')}
        </p>
        {open.map((shop) => (
          <Link
            key={shop.slug}
            route="seller.overview"
            routeParams={{ shopSlug: shop.slug }}
            className={cn(className, 'ps-3')}
          >
            {shop.name}
          </Link>
        ))}
      </div>
    )
  }
  return <ShopsMenu shops={open} className={className} />
}

// Below `lg` the panel starts at the summary's left edge: a narrow `SiteHeader` wraps the link to
// the left of the screen. From `lg` it ends at its right edge, near the storefront row's end.
function ShopsMenu({
  shops,
  className,
}: {
  shops: NonNullable<Data.SharedProps['seller_shops']>
  className: string
}) {
  const menu = useDetailsDismiss()
  return (
    <details ref={menu} className="group relative">
      <summary
        className={cn(
          'inline-flex min-h-11 cursor-pointer list-none items-center gap-1 lg:min-h-8 [&::-webkit-details-marker]:hidden',
          className
        )}
      >
        {t('common.account.shops_menu')}
        <ChevronDownIcon
          aria-hidden="true"
          className="size-4 shrink-0 transition-transform group-open:rotate-180"
        />
      </summary>
      <ul className="bg-popover text-popover-foreground absolute start-0 top-full z-50 mt-2 w-56 border p-1 shadow-sm lg:start-auto lg:end-0">
        {shops.map((shop) => (
          <li key={shop.slug}>
            <Link
              route="seller.overview"
              routeParams={{ shopSlug: shop.slug }}
              className="hover:bg-muted focus-visible:ring-ring/50 flex min-h-11 items-center rounded-sm px-2 text-sm outline-none focus-visible:ring-3 lg:min-h-9"
            >
              {shop.name}
            </Link>
          </li>
        ))}
      </ul>
    </details>
  )
}
