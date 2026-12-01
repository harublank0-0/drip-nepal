import { Head } from '@inertiajs/react'
import type { InertiaProps } from '~/types'
import { t } from '~/lib/checkout_text'
import { PageSeo } from '~/components/seo/page_seo'
import { OrderConfirmation, type ConfirmedOrder } from '~/components/checkout/order_confirmation'

/*
 * `/checkout/complete/{orderNumber}` (docs/08 §2.2 `storefront/checkout_complete`,
 * §3.1; 02 J-05, AC-J05-01; R1-S part 4g-i): the confirmation of a placed order,
 * for a signed-in customer or for the guest who placed it in this browser.
 * Server-rendered in the storefront layout, `noindex` (the page is personal,
 * ADR-0017 decision 8). The page renders; `OrderConfirmation` does the work.
 */
type Props = InertiaProps<{
  order: ConfirmedOrder
  seo: { canonical: string }
}>

export default function CheckoutCompletePage({ order, seo }: Props) {
  return (
    <>
      <Head title={t('checkout.complete.title')} />
      <PageSeo canonical={seo.canonical} noindex />
      <OrderConfirmation order={order} />
    </>
  )
}
