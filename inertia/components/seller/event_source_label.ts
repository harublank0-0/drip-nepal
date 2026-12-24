import type { OrderEventSource } from '@shared/orders/event_source'
import type { t } from '~/lib/i18n'

// Who recorded a step, in the shop's words, wherever a page says it (docs/08 §4.3).
export const EVENT_BY: Record<OrderEventSource, Parameters<typeof t>[0]> = {
  customer: 'seller.order.event_by.customer',
  shop: 'seller.order.event_by.shop',
  courier: 'seller.order.event_by.courier',
  dripnepal: 'seller.order.event_by.dripnepal',
}
