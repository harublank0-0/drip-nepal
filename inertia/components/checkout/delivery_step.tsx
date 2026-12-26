import { useStorefront } from '~/hooks/use_storefront'
import { signInTo } from '@shared/ui/storefront_paths'
import type { ReactNode, RefObject } from 'react'
import type { Problem } from '@shared/api/problem'
import type { GuestValues } from '@shared/ui/checkout_review'
import { PENDING_BUTTON, TOUCH_BUTTON } from '~/lib/forms'
import { t as accountText } from '~/lib/i18n'
import { t } from '~/lib/checkout_text'
import { Alert, AlertDescription } from '~/components/ui/alert'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
import type { Place, SavedAddress } from '~/components/account/address_form'
import { DeliveryFailureAlert } from '~/components/checkout/delivery_failure'
import { placeLine } from '~/components/checkout/delivery_summary'
import {
  LazyAddPhoneForm,
  LazyAddressForm,
  LazyGuestDetailsForm,
} from '~/components/checkout/lazy_forms'
import type {
  AddressBookRead,
  CheckoutAccount,
  DeliveryFailure,
  GuestDetails,
  QuoteAnswer,
} from '~/components/checkout/checkout_types'

/*
 * Step 1 of the checkout, "Delivery" (docs/08 §4.3 `CheckoutStepper`, §11.4,
 * §6.4; 02 J-05 steps 1 to 3, "Empty" and "Validation" rows; 01 AC-FR-CHK-001-2,
 * -5; R1-S part 4g-ii), one of two steps in R1-S: with one payment method, cash
 * on delivery, "delivery and payment" folds into the review. The heading says
 * where the customer is ("Step 1 of 2: Delivery") and takes focus when the
 * step comes back (08 §4.3, §9.1); focus is the announcement (08 §11.7 rule 4).
 *
 * - A guest: their details and address in one form (`GuestDetailsForm`) and a
 *   line to sign in instead (`/login?return_to=/checkout`, which brings them
 *   back here with the merged cart, 01 AC-FR-CHK-001-1); pressing it forgets the
 *   guest's checkout intent first (`onSignIn`), since its body holds what they typed.
 * - A signed-in customer with no mobile number: "Add your mobile number" before
 *   anything else (`AddPhoneForm`, AC-FR-CHK-001-2).
 * - A signed-in customer: their saved addresses as a group of radio buttons, the
 *   default one chosen first, each with its label, recipient, place and the last
 *   four digits of its phone, and "Add a new address", which shows the account's
 *   `AddressForm` in place. With no saved address that form is there at once
 *   (J-05 "Empty" row). "Continue" asks the quote. Once an address is saved the form goes: the
 *   step says that it is saved while the list is read, and when it does not come (`book`).
 *
 * The forms load on demand (`lazy_forms.tsx`, T-UI-012). Native radio buttons
 * give the arrow-key behaviour of a radio group with no new primitive; each
 * choice is a label at least 44 px high (08 §6.4).
 */
type Props = {
  headingRef: RefObject<HTMLHeadingElement | null>
  account: CheckoutAccount | null
  addresses: SavedAddress[]
  provinces: Place[]
  selectedId: string
  onSelect: (id: string) => void
  // A signed-in customer is adding an address, with saved ones to go back to.
  adding: boolean
  onAdd: () => void
  onAddDone: () => void
  onAddCancel: () => void
  // The list of addresses after one was saved.
  book: AddressBookRead
  onReadAgain: () => void
  // The guest's values when they come back from the review, and a 422 for them.
  guestValues: GuestValues | null
  serverProblem: Problem | null
  onGuestContinue: (details: GuestDetails) => Promise<QuoteAnswer>
  onContinue: () => void
  onPhoneSaved: () => void
  // The account is gone while a form asked for it (the mobile number): the page keeps a draft and asks to sign in.
  onSessionEnded: () => void
  // The guest presses "Sign in": their order in progress is forgotten before they leave (08 §11.4).
  onSignIn: () => void
  failure: DeliveryFailure | null
  pending: boolean
  retryIn: number
}

const RATE_LIMIT_ID = 'checkout-delivery-rate-limit'

function AddressChoices({
  addresses,
  selectedId,
  onSelect,
}: {
  addresses: SavedAddress[]
  selectedId: string
  onSelect: (id: string) => void
}) {
  return (
    <fieldset className="space-y-3">
      <legend className="mb-1 text-base font-medium">{t('checkout.page.delivery.choose')}</legend>
      {addresses.map((address) => {
        const id = `checkout-address-${address.id}`
        return (
          <label
            key={address.id}
            htmlFor={id}
            className="has-[:checked]:border-foreground has-[:checked]:bg-muted/40 has-[:focus-visible]:ring-ring/50 flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm has-[:focus-visible]:ring-3"
          >
            <input
              id={id}
              type="radio"
              name="checkout-address"
              value={address.id}
              checked={selectedId === address.id}
              onChange={() => onSelect(address.id)}
              className="accent-primary mt-0.5 size-4 shrink-0"
            />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="flex flex-wrap items-center gap-2 font-medium">
                {address.label ?? address.recipient_name}
                {address.is_default ? (
                  <Badge variant="secondary">
                    {accountText('account.addresses.default_badge')}
                  </Badge>
                ) : null}
              </span>
              {address.label ? <span>{address.recipient_name}</span> : null}
              <span className="break-words">
                {placeLine({
                  area: address.area_tole,
                  local_level: address.local_level_name,
                  ward: address.ward_no,
                  district: address.district_name,
                  province: address.province_name,
                  landmark: address.street_landmark,
                })}
              </span>
              <span className="text-muted-foreground">
                {accountText('account.addresses.phone', { last4: address.recipient_phone_last4 })}
              </span>
            </span>
          </label>
        )
      })}
    </fieldset>
  )
}

// The ref comes out of `props` first: the hooks lint treats an object that holds a ref as one.
export function DeliveryStep({ headingRef, ...props }: Props) {
  const { account, addresses } = props
  const { paths } = useStorefront()
  const blocked = props.pending || props.retryIn > 0

  let body: ReactNode
  if (account === null) {
    body = (
      <div className="space-y-6">
        <p className="text-sm">
          {t('checkout.page.guest.have_account')}{' '}
          <a
            className="text-link underline underline-offset-4"
            href={signInTo(paths.checkout)}
            onClick={props.onSignIn}
          >
            {t('checkout.page.guest.sign_in')}
          </a>
        </p>
        <p className="text-muted-foreground text-sm">{t('checkout.page.guest.intro')}</p>
        <LazyGuestDetailsForm
          provinces={props.provinces}
          initial={props.guestValues}
          serverProblem={props.serverProblem}
          failure={props.failure}
          pending={props.pending}
          retryIn={props.retryIn}
          onContinue={props.onGuestContinue}
        />
      </div>
    )
  } else if (!account.has_phone) {
    body = <LazyAddPhoneForm onSaved={props.onPhoneSaved} onSessionEnded={props.onSessionEnded} />
  } else if (props.book === 'reading') {
    body = (
      <p role="status" className="text-muted-foreground text-sm">
        {t('checkout.page.delivery.saved_reading')}
      </p>
    )
  } else if (props.book === 'failed') {
    body = (
      <Alert role="alert">
        <AlertDescription className="space-y-3">
          <p>{t('checkout.page.delivery.saved_unread')}</p>
          <Button
            type="button"
            className={`${TOUCH_BUTTON} w-full sm:w-auto`}
            onClick={props.onReadAgain}
          >
            {accountText('common.location.retry')}
          </Button>
        </AlertDescription>
      </Alert>
    )
  } else if (addresses.length === 0 || props.adding) {
    body = (
      <LazyAddressForm
        provinces={props.provinces}
        saved={null}
        account={account}
        hasAddresses={addresses.length > 0}
        onDone={() => props.onAddDone()}
        onCancel={addresses.length > 0 ? props.onAddCancel : undefined}
        focusOnMount={props.adding}
      />
    )
  } else {
    body = (
      <div className="space-y-5">
        <AddressChoices
          addresses={addresses}
          selectedId={props.selectedId}
          onSelect={props.onSelect}
        />
        <Button
          type="button"
          variant="outline"
          className={`${TOUCH_BUTTON} w-full sm:w-auto ${PENDING_BUTTON}`}
          aria-disabled={props.pending || undefined}
          onClick={() => {
            // The review that is on its way would take the form's place.
            if (!props.pending) props.onAdd()
          }}
        >
          {t('checkout.page.delivery.add')}
        </Button>
        <DeliveryFailureAlert failure={props.failure} />
        <div className="space-y-2">
          {/* aria-disabled, not disabled, while busy: it keeps focus (08 §7.1). */}
          <Button
            type="button"
            className={`${TOUCH_BUTTON} w-full sm:w-auto ${PENDING_BUTTON}`}
            data-primary-action
            aria-disabled={blocked || undefined}
            aria-describedby={props.retryIn > 0 ? RATE_LIMIT_ID : undefined}
            onClick={() => {
              if (!blocked && props.selectedId !== '') props.onContinue()
            }}
          >
            {props.pending
              ? t('checkout.page.delivery.continuing')
              : t('checkout.page.delivery.continue')}
          </Button>
          <RateLimitNotice id={RATE_LIMIT_ID} seconds={props.retryIn} />
        </div>
      </div>
    )
  }

  return (
    <section aria-labelledby="checkout-delivery-heading" className="space-y-6">
      <h2
        id="checkout-delivery-heading"
        ref={headingRef}
        tabIndex={-1}
        className="font-heading text-xl font-semibold tracking-tight outline-none"
      >
        {t('checkout.page.step.delivery')}
      </h2>
      {body}
    </section>
  )
}
