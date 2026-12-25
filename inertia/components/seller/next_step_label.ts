import type { OrderNextStep } from '@shared/ui/order_next_step'
import type { t } from '~/lib/i18n'

// The words of what a seller does next with an order (`orderNextStep`), on every page that says it.
export const NEXT_STEP_LABEL: Record<OrderNextStep, Parameters<typeof t>[0]> = {
  confirm: 'seller.orders.next.confirm',
  to_pack: 'seller.orders.next.to_pack',
  ready_for_pickup: 'seller.orders.next.ready_for_pickup',
  booking_problem: 'seller.orders.next.booking_problem',
  on_the_way: 'seller.orders.next.on_the_way',
  delivery_failed: 'seller.orders.next.delivery_failed',
  returning: 'seller.orders.next.returning',
  record_cash: 'seller.orders.next.record_cash',
}
