import { Head } from '@inertiajs/react'
import type { InertiaProps } from '~/types'
import { t } from '~/lib/i18n'
import { can } from '~/lib/permissions'
import { ShopOrderView, type SellerShopOrder } from '~/components/seller/shop_order_view'

/*
 * `/seller/{shopSlug}/orders/{shopOrderNumber}` (docs/08 §2.5 `seller/order`; 02
 * J-12 step 3, AC-J12-02; 07 §5.2; R1-S part 6a): one of the shop's orders,
 * rendered in the browser in the seller layout. `order` is the controller's one
 * prop, what `getShopOrder` answers (app/controllers/seller/orders/
 * orders_controller.ts). Read only: no action button in this part. Whether the
 * masked recipient's note names the role or the window is the `current_shop`
 * permission (`shop.customer_contact.view`); the server alone decides what is
 * sent. The page renders; `ShopOrderView` does the work.
 */
type Props = InertiaProps<{ order: SellerShopOrder }>

export default function SellerOrder({ order, current_shop: current }: Props) {
  if (!current) return null
  return (
    <>
      <Head title={t('seller.order.page_title', { number: order.number, name: current.name })} />
      <ShopOrderView
        order={order}
        shopSlug={current.slug}
        roleMasked={!can(current, 'shop.customer_contact.view')}
      />
    </>
  )
}
