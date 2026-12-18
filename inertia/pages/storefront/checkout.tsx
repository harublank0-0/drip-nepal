import type { LocationServices } from '@shared/location/services'
import { Head } from '@inertiajs/react'
import type { Cart } from '@shared/ui/cart_notices'
import type { PlacedOrder } from '@shared/ui/checkout_review'
import type { InertiaProps } from '~/types'
import { t } from '~/lib/checkout_text'
import { PageSeo } from '~/components/seo/page_seo'
import type { Place, SavedAddress } from '~/components/account/address_form'
import type { LegalDocumentLink } from '~/components/auth/legal_document_links'
import { CheckoutScreen } from '~/components/checkout/checkout_screen'
import type { CheckoutAccount } from '~/components/checkout/checkout_types'

/*
 * `/checkout` (docs/08 §2.2 `storefront/checkout`, §3.1; 02 J-05; R1-S parts
 * 4g-ii and 4g-iii-a): a guest or a signed-in customer checks out for a
 * cash-on-delivery order, in two steps, delivery and review. Server-rendered in
 * the storefront layout, `noindex` (the page is personal, ADR-0017 decision 8),
 * with encrypted history (config/inertia.ts). The page renders;
 * `CheckoutScreen` does the work.
 *
 * The props are the controller's (app/controllers/storefront/checkout/
 * checkout_page_controller.ts): the cart; `placed_order`, the caller's latest
 * order of the last 72 hours or null, which the page looks at when an answer to
 * "Place order" was lost and when an order converted the cart; `account` (null
 * for a guest, else whether the email is verified and whether a mobile number
 * is saved); the saved addresses (none for a guest); the provinces that start
 * the location cascade; the return policy of each shop in the cart (by shop
 * slug); and the terms of use and privacy notice a guest accepts. There is no
 * quote in them: the page asks for it once it has rendered. The shared
 * `checkout.enabled` and `user` come from the layout's props, and so does
 * `chat.enabled`, the switch of the chat link under the delivery step's summary
 * (chat part C2, T-UI-072).
 */
type Props = InertiaProps<{
  cart: Cart
  placed_order: PlacedOrder | null
  account: CheckoutAccount | null
  addresses: SavedAddress[]
  provinces: Place[]
  // Which outside services the delivery location may use; the form reads it.
  location_services: LocationServices
  return_policies: Record<string, string>
  legal_documents: LegalDocumentLink[]
  seo: { canonical: string }
}>

export default function CheckoutPage({
  cart,
  placed_order,
  account,
  addresses,
  provinces,
  return_policies,
  legal_documents,
  seo,
  user,
  checkout,
  chat,
}: Props) {
  return (
    <>
      <Head title={t('checkout.page.title')} />
      <PageSeo canonical={seo.canonical} noindex />
      <CheckoutScreen
        cart={cart}
        placedOrder={placed_order}
        account={account}
        addresses={addresses}
        provinces={provinces}
        returnPolicies={return_policies}
        legalDocuments={legal_documents}
        userId={user ? String(user.id) : null}
        enabled={checkout.enabled}
        chatEnabled={chat.enabled}
      />
    </>
  )
}
