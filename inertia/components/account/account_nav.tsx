import { usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'

/*
 * The account navigation (docs/08 §2.4, §6.2): the account pages built so
 * far, in 08 §2.4's order: profile (M1 part 6a), orders (R1-S part 5c; an
 * order's own page counts as Orders), the address book (part 6b) and security
 * (part 6a); shops and support join with their milestones. Below `lg` it is a
 * row of links at the top, from `lg` a list on the left. Links, not a
 * select that navigates on change, which would move the user on input
 * (WCAG 2.2 SC 3.2.2). The current page is marked with `aria-current` and
 * by weight and a black line, under the link below `lg` and beside it from
 * `lg`, never by colour alone (SC 1.4.1).
 */
const ITEM =
  'block border-b-2 border-transparent px-1 py-3 text-sm underline-offset-4 hover:underline lg:border-b-0 lg:border-l-2 lg:px-3 lg:py-2 forced-colors:border-[Canvas]'
const CURRENT = 'border-foreground font-semibold forced-colors:border-[CanvasText]'

export function AccountNav() {
  const { component } = usePage()
  const onOverview = component === 'account/overview'
  // An order's own page is inside Orders: the link is marked current, as the section, not the page.
  const onOrderList = component === 'account/orders'
  const onOrders = onOrderList || component === 'account/order'
  const onAddresses = component === 'account/addresses'
  const onSecurity = component === 'account/security'
  return (
    <nav aria-label={t('account.nav.label')} className="lg:w-48 lg:shrink-0">
      <ul className="flex flex-wrap gap-2 lg:flex-col lg:gap-1">
        <li>
          <Link
            route="account.overview"
            className={cn(ITEM, onOverview && CURRENT)}
            aria-current={onOverview ? 'page' : undefined}
          >
            {t('account.nav.overview')}
          </Link>
        </li>
        <li>
          <Link
            route="account.orders"
            className={cn(ITEM, onOrders && CURRENT)}
            aria-current={onOrderList ? 'page' : onOrders ? 'true' : undefined}
          >
            {t('account.nav.orders')}
          </Link>
        </li>
        <li>
          <Link
            route="account.addresses"
            className={cn(ITEM, onAddresses && CURRENT)}
            aria-current={onAddresses ? 'page' : undefined}
          >
            {t('account.nav.addresses')}
          </Link>
        </li>
        <li>
          <Link
            route="account.security"
            className={cn(ITEM, onSecurity && CURRENT)}
            aria-current={onSecurity ? 'page' : undefined}
          >
            {t('account.nav.security')}
          </Link>
        </li>
      </ul>
    </nav>
  )
}
