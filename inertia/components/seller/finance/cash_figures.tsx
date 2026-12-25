import { Link } from '@adonisjs/inertia/react'
import { formatWorkspaceNPR } from '@shared/format/money'
import { CASH_STATES, type CashState } from '@shared/orders/cash_state'
import { onCashTab, shopCashTableQuery, type ShopCashTableState } from '@shared/ui/shop_cash_table'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'
import { CASH_LABEL } from '~/components/seller/finance/cash_text'
import type { Money } from '~/components/seller/today/day_text'

/*
 * What the orders' cash on delivery comes to (docs/08 §2.5 `/finance`; 01 AC-FR-SHOP-017-17): an
 * amount for each state it can stand in, under the filters in force, and the orders it is of. Each
 * opens its own rows, which add up to it. Below a desktop the four are lines, the amount at the end,
 * so the orders are not far down.
 */
export type CashTotals = Record<CashState, { orders: number; amount: Money }>

export function CashFigures({
  shopSlug,
  filters,
  totals,
}: {
  shopSlug: string
  filters: ShopCashTableState
  totals: CashTotals
}) {
  return (
    <section aria-labelledby="cash-figures-heading" className="bg-card rounded-md border">
      <h2 id="cash-figures-heading" className="sr-only">
        {t('seller.finance.figures_heading')}
      </h2>
      <dl className="grid lg:grid-cols-4">
        {CASH_STATES.map((state, index) => (
          <div
            key={state}
            className={cn(
              'hover:bg-accent focus-within:bg-accent relative px-4 py-3 max-lg:grid max-lg:grid-cols-[1fr_auto] max-lg:items-baseline max-lg:gap-x-3 lg:py-4',
              index > 0 && 'max-lg:border-t lg:border-l'
            )}
          >
            <dt className="text-muted-foreground text-sm">
              <Link
                route="seller.finance"
                routeParams={{ shopSlug }}
                qs={shopCashTableQuery(onCashTab(filters, state))}
                preserveScroll
                className="after:absolute after:inset-0"
              >
                {t(CASH_LABEL[state])}
              </Link>
            </dt>
            <dd className="text-lg font-semibold tracking-tight whitespace-nowrap tabular-nums lg:text-2xl">
              {formatWorkspaceNPR(totals[state].amount.amount_minor)}
            </dd>
            <dd className="text-muted-foreground text-xs">
              {t('seller.finance.orders', { count: totals[state].orders })}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
