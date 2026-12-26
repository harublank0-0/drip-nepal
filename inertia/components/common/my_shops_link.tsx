import { useId } from 'react'
import { usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { ChevronDownIcon } from 'lucide-react'
import type { Data } from '@generated/data'
import { memberRoutesOpen } from '@shared/ui/shop_access'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'

/*
 * The public headers' way into the seller area (docs/08 §4.3; FR-SHOP-006),
 * from the `seller_shops` shared prop. Only shops whose overview opens for
 * this user count (`memberRoutesOpen`, docs/07 §4.4). With one it is the
 * link "Your shop"; with more, "Your shops" opens a menu of links, one to
 * each shop's overview; with none it renders nothing. Links, not a select
 * that navigates on change (SC 3.2.2). `expanded` lists the links under a
 * heading instead: the storefront's phone menu is a native modal `<dialog>`,
 * and a menu drawn outside it would be inert.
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
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={cn('inline-flex items-center gap-1', className)}>
        {t('common.account.shops_menu')}
        <ChevronDownIcon aria-hidden="true" className="size-4 shrink-0" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        {open.map((shop) => (
          <DropdownMenuItem key={shop.slug} asChild className="min-h-11 lg:min-h-8">
            <Link route="seller.overview" routeParams={{ shopSlug: shop.slug }}>
              {shop.name}
            </Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
