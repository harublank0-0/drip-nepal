import type { CashState } from '@shared/orders/cash_state'
import type { t } from '~/lib/i18n'

// The words for where an order's cash stands (docs/08 §2.5 `/finance`): its tab, its figure and its row.
export const CASH_LABEL: Record<CashState, Parameters<typeof t>[0]> = {
  to_collect: 'seller.finance.state.to_collect',
  by_courier: 'seller.finance.state.by_courier',
  by_shop: 'seller.finance.state.by_shop',
  not_collected: 'seller.finance.state.not_collected',
}
