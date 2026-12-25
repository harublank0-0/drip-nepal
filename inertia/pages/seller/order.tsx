import { Head, router } from '@inertiajs/react'
import { toast } from 'sonner'
import { ordersProcessable } from '@shared/ui/shop_access'
import type { InertiaProps } from '~/types'
import { t } from '~/lib/i18n'
import { focusPageHeading } from '~/lib/page_heading'
import { can } from '~/lib/permissions'
import { ShopOrderView, type SellerShopOrder } from '~/components/seller/shop_order_view'
import type { OrderCommentsProp } from '~/components/seller/order_comments'
import type { OrderOutcome } from '~/components/seller/shop_order_actions'
import type { CourierOutcome } from '~/components/seller/courier_shipment_actions'
import type { FulfillmentOutcome } from '~/components/seller/fulfillment_actions'
import type { CourierSettingsView } from '@shared/ui/shop_order_actions'

/*
 * `/seller/{shopSlug}/orders/{shopOrderNumber}` (docs/08 §2.5 `seller/order`; 02
 * J-12 steps 3 to 5, AC-J12-02; 07 §5.2; R1-S parts 6a and 6b-i): one of the shop's
 * orders, rendered in the browser in the seller layout. `order` is what `getShopOrder`
 * answers and `comments` the newest of `listShopOrderComments` (app/controllers/seller/orders/
 * orders_controller.ts). Whether the masked recipient's note names the role or the
 * window is the `current_shop` permission (`shop.customer_contact.view`); the server
 * alone decides what is sent.
 *
 * Accept and reject, the courier booking (R1-S part 6c-ii) and the shop's own shipment
 * steps (R1-S part 6d-i) are offered to a role with `shop.orders.process` while the shop's
 * status opens the `orders_process` gate (`ordersProcessable`: `active`, or `suspended`
 * in `fulfill_existing` mode). After one a toast says what happened, the page is read
 * again so the order shows its new status, and focus goes to the heading, since the
 * button that was pressed may be gone (08 §7.3 rule 1). The page renders;
 * `ShopOrderView` does the work.
 */
// `courier_settings` only for a member who may book (`shop.orders.process`, R1-S part 6c-ii).
type Props = InertiaProps<{
  order: SellerShopOrder
  comments: OrderCommentsProp
  courier_settings?: CourierSettingsView
}>

const DONE_MESSAGE: Record<
  OrderOutcome | CourierOutcome | FulfillmentOutcome,
  Parameters<typeof t>[0]
> = {
  accepted: 'seller.order.accepted_done',
  rejected: 'seller.order.rejected_done',
  items_rejected: 'seller.order.reject_items_done',
  phone_confirmed: 'seller.order.phone_confirmed_done',
  booked: 'seller.order.booked_done',
  booking_cancelled: 'seller.order.booking_cancelled_done',
  courier_cancel_recorded: 'seller.order.courier_answer.cancelled.done',
  courier_decline_recorded: 'seller.order.courier_answer.cancel_declined.done',
  packed: 'seller.order.fulfil.packed_done',
  shipped: 'seller.order.fulfil.shipped_done',
  tracking_corrected: 'seller.order.fulfil.tracking_corrected_done',
  delivered: 'seller.order.fulfil.delivered_done',
  delivery_failed: 'seller.order.fulfil.delivery_failed_done',
  reattempted: 'seller.order.fulfil.reattempted_done',
  sent_back: 'seller.order.fulfil.sent_back_done',
  delivered_and_collected: 'seller.order.fulfil.delivered_and_collected_done',
  delivered_cash_pending: 'seller.order.fulfil.delivered_cash_pending_done',
  returned: 'seller.order.fulfil.returned_done',
  cash_collected: 'seller.order.fulfil.cash_collected_done',
  cash_not_collected: 'seller.order.fulfil.cash_not_collected_done',
}

export default function SellerOrder({
  order,
  comments,
  courier_settings: courierSettings,
  current_shop: current,
}: Props) {
  if (!current) return null

  function onProcessed(outcome: OrderOutcome | CourierOutcome | FulfillmentOutcome) {
    // A delivery whose cash could not be recorded is a warning: the cash is still to record.
    const notify = outcome === 'delivered_cash_pending' ? toast.warning : toast.success
    notify(t(DONE_MESSAGE[outcome], { number: order.number }))
    router.reload({ onFinish: focusPageHeading })
  }

  return (
    <>
      <Head title={t('seller.order.page_title', { number: order.number, name: current.name })} />
      <ShopOrderView
        order={order}
        comments={comments}
        shopSlug={current.slug}
        shopName={current.name}
        roleMasked={!can(current, 'shop.customer_contact.view')}
        canProcess={
          can(current, 'shop.orders.process') &&
          ordersProcessable(current.status, current.suspension_mode)
        }
        courierSettings={courierSettings ?? null}
        onProcessed={onProcessed}
      />
    </>
  )
}
