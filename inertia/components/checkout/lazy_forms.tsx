import { lazy, Suspense, type ComponentProps } from 'react'
import { t } from '~/lib/checkout_text'
import type { AddressForm } from '~/components/account/address_form'
import type { AddPhoneForm } from '~/components/checkout/add_phone_form'
import type { GuestDetailsForm } from '~/components/checkout/guest_details_form'

/*
 * The checkout page's forms, loaded on demand (T-UI-012; R1-S part 4g-ii). The
 * 250 KB budget is for a storefront route's initial JavaScript, and
 * `/account/addresses` with the same address form is already within a few KB of
 * it, so a checkout page that imported the forms statically would be over. Each
 * form (TanStack Form, the select and combobox primitives, the location
 * cascade) is its own chunk, fetched when the form is first shown: the guest's
 * details form and the add-address form on the page's first render, the phone
 * form and the add-address form for a customer who has addresses only when they
 * are asked for. The server render holds the fallback line, and the form takes
 * its place once its chunk has loaded. Type-only imports above, so nothing of
 * the forms is in the initial chunk.
 */
const AddressFormChunk = lazy(() =>
  import('~/components/account/address_form').then((module) => ({ default: module.AddressForm }))
)
const GuestDetailsFormChunk = lazy(() =>
  import('~/components/checkout/guest_details_form').then((module) => ({
    default: module.GuestDetailsForm,
  }))
)
const AddPhoneFormChunk = lazy(() =>
  import('~/components/checkout/add_phone_form').then((module) => ({
    default: module.AddPhoneForm,
  }))
)

function Loading() {
  return (
    <p role="status" className="text-muted-foreground text-sm">
      {t('checkout.page.form_loading')}
    </p>
  )
}

export function LazyAddressForm(props: ComponentProps<typeof AddressForm>) {
  return (
    <Suspense fallback={<Loading />}>
      <AddressFormChunk {...props} />
    </Suspense>
  )
}

export function LazyGuestDetailsForm(props: ComponentProps<typeof GuestDetailsForm>) {
  return (
    <Suspense fallback={<Loading />}>
      <GuestDetailsFormChunk {...props} />
    </Suspense>
  )
}

export function LazyAddPhoneForm(props: ComponentProps<typeof AddPhoneForm>) {
  return (
    <Suspense fallback={<Loading />}>
      <AddPhoneFormChunk {...props} />
    </Suspense>
  )
}
