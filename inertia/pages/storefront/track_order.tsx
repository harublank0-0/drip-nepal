import { Head } from '@inertiajs/react'
import type { InertiaProps } from '~/types'
import { t } from '~/lib/track_text'
import { PageSeo } from '~/components/seo/page_seo'
import { OrderTrackingView, type TrackedOrder } from '~/components/track/order_tracking_view'

/*
 * `/track/{orderNumber}` (docs/08 §2.2 `storefront/track_order`; 02 J-07 steps 1
 * and 2; 01 §4.7; R1-S part 5a): where an order is, for the signed-in customer
 * whose order it is or for the guest whose session found it with its number and
 * mobile number. Server-rendered in the storefront layout, `noindex`. The page
 * renders; `OrderTrackingView` does the work. Beside `order` it has `shops_active`, which says
 * for each package's shop whether it takes chats, and the shared `chat` prop's switch, for the
 * Chat button of each package (chat part C3).
 */
type Props = InertiaProps<{
  order: TrackedOrder
  // Whether each package's shop takes chats, by the shop's slug: a boolean, never the shop's status.
  shops_active: Record<string, boolean>
  seo: { canonical: string }
}>

export default function TrackOrderPage({ order, shops_active, seo, chat }: Props) {
  return (
    <>
      <Head title={t('track.view.title')} />
      <PageSeo canonical={seo.canonical} noindex />
      <OrderTrackingView order={order} shopsActive={shops_active} chatEnabled={chat.enabled} />
    </>
  )
}
