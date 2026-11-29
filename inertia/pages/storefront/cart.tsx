import { Head } from '@inertiajs/react'
import type { Cart } from '@shared/ui/cart_notices'
import type { InertiaProps } from '~/types'
import { t } from '~/lib/cart_text'
import { PageSeo } from '~/components/seo/page_seo'
import { CartScreen } from '~/components/cart/cart_screen'

/*
 * `/cart` (docs/08 §2.2 `storefront/cart`, §11.3; 02 J-03; R1-S part 4c): the
 * caller's cart, a guest's or a signed-in customer's, lines grouped by shop
 * with the server's notices and totals. Server-rendered in the storefront
 * layout, `noindex` (the cart is personal, ADR-0017 decision 8). The page
 * renders; `CartScreen` does the work.
 */
type Props = InertiaProps<{
  cart: Cart
  seo: { canonical: string }
}>

export default function CartPage({ cart, seo }: Props) {
  return (
    <>
      <Head title={t('cart.title')} />
      <PageSeo canonical={seo.canonical} noindex />
      <CartScreen cart={cart} />
    </>
  )
}
