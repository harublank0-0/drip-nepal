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
 * renders; `OrderTrackingView` does the work.
 */
type Props = InertiaProps<{
  order: TrackedOrder
  seo: { canonical: string }
}>

export default function TrackOrderPage({ order, seo }: Props) {
  return (
    <>
      <Head title={t('track.view.title')} />
      <PageSeo canonical={seo.canonical} noindex />
      <OrderTrackingView order={order} />
    </>
  )
}
