import { Head } from '@inertiajs/react'
import type { InertiaProps } from '~/types'
import { t } from '~/lib/orders_text'
import { CustomerOrderView, type CustomerOrder } from '~/components/account/customer_order_view'

/*
 * `/account/orders/{orderNumber}` (docs/08 §2.4 `account/order`; 02 J-07 step 2;
 * 01 FR-ORD-001; R1-S part 5c): one of the signed-in customer's orders, rendered in
 * the browser in the account layout. `order` is the controller's one prop, what
 * `getMyOrder` answers (app/controllers/account/orders/orders_controller.ts). Read
 * only: cancelling a package, opening a support case and late-delivery help come
 * with their milestones. The page renders; `CustomerOrderView` does the work.
 */
type Props = InertiaProps<{ order: CustomerOrder }>

export default function AccountOrder({ order }: Props) {
  return (
    <>
      <Head title={t('orders.detail.title', { number: order.number })} />
      <CustomerOrderView order={order} />
    </>
  )
}
