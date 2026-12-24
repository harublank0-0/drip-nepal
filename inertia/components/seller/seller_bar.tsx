import { useRef } from 'react'
import { Link } from '@adonisjs/inertia/react'
import { useBottomBarHeight } from '~/hooks/use_bottom_bar_height'
import { t } from '~/lib/i18n'
import type { CurrentShop } from '~/lib/permissions'
import { cn } from '~/lib/utils'
import { useSellerNav } from '~/components/seller/seller_nav'

/*
 * The phone's bottom bar of the seller's workspace (docs/08 §2.7, below `md`): the pages used many
 * times a day, in reach of a thumb; the menu button at the top opens all of them. The layout
 * leaves room of its height (`h-bottom-bar`), so nothing of a page lies under it. A member with
 * one such page has no bar. The current page is told by `aria-current`, the line above its name and
 * its ink, not by colour alone.
 */
export function SellerBar({ shop }: { shop: CurrentShop }) {
  const bar = useRef<HTMLElement>(null)
  const items = useSellerNav(shop).filter((item) => item.bar)
  const shown = items.length > 1
  useBottomBarHeight(bar, shown)
  if (!shown) return null
  return (
    <nav
      ref={bar}
      aria-label={t('seller.layout.quick_navigation')}
      className="bottom-bar-safe bg-card fixed inset-x-0 bottom-0 z-30 border-t md:hidden"
    >
      <ul className="flex">
        {items.map((item) => (
          <li key={item.route} className="min-w-0 flex-1">
            <Link
              route={item.route}
              routeParams={{ shopSlug: shop.slug }}
              qs={item.qs}
              aria-current={item.ariaCurrent}
              className={cn(
                'focus-visible:ring-ring relative flex h-14 flex-col items-center justify-center gap-0.5 border-t-2 border-transparent text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset forced-colors:border-[Canvas]',
                item.current
                  ? 'border-brand text-foreground font-medium forced-colors:border-[CanvasText]'
                  : 'text-muted-foreground'
              )}
            >
              <item.icon aria-hidden="true" strokeWidth={1.75} className="size-5" />
              <span className="max-w-full truncate px-1">{t(item.label)}</span>
              {item.count > 0 && (
                <>
                  <span className="sr-only">{item.countWords}</span>
                  <span
                    aria-hidden="true"
                    className="bg-brand text-brand-foreground absolute start-1/2 top-1 ms-1.5 min-w-4.5 rounded-full px-1 text-center text-[0.6875rem] leading-4.5 font-semibold tabular-nums forced-color-adjust-none forced-colors:bg-[Highlight] forced-colors:text-[HighlightText]"
                  >
                    {item.count}
                  </span>
                </>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  )
}
