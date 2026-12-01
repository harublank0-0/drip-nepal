import { lazy, Suspense, type ComponentProps } from 'react'
import { t } from '~/lib/i18n'
import type { AddressForm } from '~/components/account/address_form'

/*
 * `AddressForm`, loaded when a form is first shown (T-UI-012; R1-S part 4g-ii).
 * The 250 KB budget is for the initial JavaScript of every page that is not a
 * dashboard, `/account/addresses` included, and the form (TanStack Form, the
 * select and combobox primitives, the location cascade) took that page to 250.6 KB,
 * so the address book fetches it as a chunk of its own when "Add an address" or
 * "Edit" is pressed, and the checkout page does the same (`lazy_forms.tsx`). The
 * account pages render in the browser only, so no server markup is involved; the
 * fallback line holds the form's place until its chunk has loaded, and the form
 * then focuses its heading as it always did. Type-only import above, so nothing
 * of the form is in the page's initial chunk. The message is in the base
 * catalog, which every bundle carries.
 */
const AddressFormChunk = lazy(() =>
  import('~/components/account/address_form').then((module) => ({ default: module.AddressForm }))
)

export function LazyAddressForm(props: ComponentProps<typeof AddressForm>) {
  return (
    <Suspense
      fallback={
        <p role="status" className="text-muted-foreground text-sm">
          {t('account.addresses.form.loading')}
        </p>
      }
    >
      <AddressFormChunk {...props} />
    </Suspense>
  )
}
