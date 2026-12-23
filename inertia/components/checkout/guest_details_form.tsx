import { useEffect, useEffectEvent, useRef } from 'react'
import { useForm, useStore } from '@tanstack/react-form'
import type { Problem } from '@shared/api/problem'
import { ACCOUNT_LIMITS, ADDRESS_LIMITS } from '@shared/constants/limits'
import { toNepalMobileE164 } from '@shared/format/phone'
import { disagrees, type FilledValues } from '@shared/location/fill'
import { pinFor, placeKey } from '@shared/location/pin'
import type { GuestValues } from '@shared/ui/checkout_review'
import { useAddressFill } from '~/hooks/use_address_fill'
import { useErrorReport } from '~/hooks/use_error_report'
import { applyServerErrors, changeAndRecheck, PENDING_BUTTON, TOUCH_BUTTON } from '~/lib/forms'
import { t as accountText } from '~/lib/i18n'
import { t } from '~/lib/checkout_text'
import { Button } from '~/components/ui/button'
import { TextField } from '~/components/forms/text_field'
import { NepalPhoneInput } from '~/components/forms/nepal_phone_input'
import { ComboboxField } from '~/components/forms/combobox_field'
import { LocationPinField } from '~/components/forms/location_pin'
import { ErrorSummary } from '~/components/forms/error_summary'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
import {
  districtsOf,
  LoadFailed,
  localLevelsOf,
  placeholderFor,
  useCascade,
  type Place,
} from '~/components/forms/location_cascade'
import { boundedError, chosenError, optionalError } from '~/components/account/address_form'
import { DeliveryFailureAlert } from '~/components/checkout/delivery_failure'
import type {
  DeliveryFailure,
  GuestDetails,
  QuoteAnswer,
} from '~/components/checkout/checkout_types'

/*
 * A guest's details at step 1 of the checkout (`quoteCheckout`'s guest body,
 * docs/06 §13.4, quoteGuestCheckoutValidator; docs/08 §3.1, §6.5, §7.1; 01
 * AC-FR-CHK-001-5, AC-FR-IAM-012-1, -2; 02 J-05 step 2; R1-S part 4g-ii): the
 * name, the mobile number, an optional email for the order confirmation, then
 * Province → District → Local level → Ward → area or tole → street or landmark,
 * each with its `autocomplete` token (08 §6.5, SC 1.3.5).
 *
 * The place fields are the address form's, built the same way from the same
 * parts (`useCascade`, `ComboboxField`, and the client rules and
 * the select size that `address_form.tsx` exports): each list is read when the
 * one before it is chosen, only places of the reference data can be chosen,
 * choosing a place clears the choices after it, and the ward runs from 1 to the
 * chosen local level's `ward_count`. The form's cascade code is a small
 * duplicate of `AddressForm`'s, which also edits a saved address and keeps a
 * retired place; this form never does.
 *
 * The form pattern of docs/08 §7.1: client rules mirror the server's
 * (`ADDRESS_LIMITS`, shared/format/phone.ts) and run on blur and submit; the
 * choices are checked on submit only, because opening a list moves focus away
 * from its button; a failed submit focuses the only invalid field or the error
 * summary. "Continue" does not call the API itself: `onContinue` asks
 * `quoteCheckout` and answers `fields` for a 422, which lands on the fields of
 * its paths (`guest.name`, `address.ward_no`, …); any other failure is
 * `failure`, shown above the button. The fields stay open meanwhile, so the page
 * asks for the form's values again when the answer is in (`current`): a number
 * corrected after the press is never left behind (T-UI-086). A `serverProblem` the page sends back (a
 * 422 of `placeOrder` for these fields) lands on the fields once, when the
 * form is shown again. Every value is kept when the customer goes to the
 * review and comes back: the page holds them (`initial`).
 */
const EMPTY: GuestValues = {
  guest: { name: '', phone: '', email: '' },
  address: {
    province_code: '',
    district_code: '',
    local_level_code: '',
    ward_no: '',
    area_tole: '',
    street_landmark: '',
    location: null,
    location_for: '',
  },
}

// In the form's order, with each input's id, for the error summary (docs/08 §7.1).
const FIELDS = [
  { name: 'guest.name', id: 'guest-name' },
  { name: 'guest.phone', id: 'guest-phone' },
  { name: 'guest.email', id: 'guest-email' },
  { name: 'address.location', id: 'guest-location' },
  { name: 'address.province_code', id: 'guest-province' },
  { name: 'address.district_code', id: 'guest-district' },
  { name: 'address.local_level_code', id: 'guest-local-level' },
  { name: 'address.ward_no', id: 'guest-ward' },
  { name: 'address.area_tole', id: 'guest-area-tole' },
  { name: 'address.street_landmark', id: 'guest-street-landmark' },
] as const
const KNOWN = new Set<string>(FIELDS.map((field) => field.name))
const PLACE_FIELDS = [
  'address.province_code',
  'address.district_code',
  'address.local_level_code',
  'address.ward_no',
] as const

const RATE_LIMIT_ID = 'guest-rate-limit'
const {
  recipientName: nameLimit,
  areaTole: areaLimit,
  streetLandmark: landmarkLimit,
} = ADDRESS_LIMITS

// An email is optional; one given is only checked for what the server would refuse too.
function emailError(value: string) {
  const email = value.trim()
  if (email === '') return undefined
  const at = email.lastIndexOf('@')
  const shaped = at > 0 && at < email.length - 1
  return shaped && email.length <= ACCOUNT_LIMITS.email.max
    ? undefined
    : t('checkout.page.guest.email_rule')
}

function phoneError(value: string) {
  return value.length <= ACCOUNT_LIMITS.phoneInput.max && toNepalMobileE164(value) !== null
    ? undefined
    : accountText('account.addresses.form.recipient_phone_rule')
}

const nameOf = (items: Place[], code: string) =>
  items.find((item) => item.code === code)?.name ?? ''

export function GuestDetailsForm({
  provinces,
  initial,
  serverProblem,
  failure,
  pending,
  retryIn,
  onContinue,
}: {
  provinces: Place[]
  // What the guest typed before, when they come back from the review.
  initial: GuestValues | null
  // A 422 of `placeOrder` for these fields, to show on them.
  serverProblem: Problem | null
  failure: DeliveryFailure | null
  // The quote is on its way, or a `RATE_LIMITED` wait is running (`retryIn` seconds).
  pending: boolean
  retryIn: number
  onContinue: (details: GuestDetails) => Promise<QuoteAnswer>
}) {
  const report = useErrorReport(FIELDS)
  // The lists as the latest render has them, for the names the review shows.
  const latest = useRef<{ provinces: Place[]; districts: Place[]; localLevels: Place[] }>({
    provinces,
    districts: [],
    localLevels: [],
  })

  const form = useForm({
    defaultValues: initial ?? EMPTY,
    // Submit re-runs every validator on the current values (docs/09 §13.5).
    canSubmitWhenInvalid: true,
    onSubmitInvalid: ({ formApi }) => report.failed(formApi),
    onSubmit: async ({ value, formApi }) => {
      if (pending) return
      report.clear()
      const { provinces: p, districts: d, localLevels: l } = latest.current
      const answer = await onContinue({
        values: value,
        names: {
          province: nameOf(p, value.address.province_code),
          district: nameOf(d, value.address.district_code),
          local_level: nameOf(l, value.address.local_level_code),
        },
        current: () => formApi.state.values,
      })
      if (answer.kind === 'fields') {
        report.failed(formApi, applyServerErrors(formApi, answer.problem, KNOWN))
      }
    },
  })

  const showServerProblem = useEffectEvent((problem: Problem) => {
    report.failed(form, applyServerErrors(form, problem, KNOWN))
  })
  useEffect(() => {
    if (serverProblem) showServerProblem(serverProblem)
  }, [serverProblem])

  const provinceCode = useStore(form.store, (state) => state.values.address.province_code)
  const districtCode = useStore(form.store, (state) => state.values.address.district_code)
  const localLevelCode = useStore(form.store, (state) => state.values.address.local_level_code)
  // A pin taken before the place was complete belongs to the first complete one.
  const place = useStore(form.store, ({ values: { address } }) => placeKey(address))
  const unbound = useStore(form.store, ({ values: { address } }) =>
    Boolean(address.location && address.location_for === '')
  )
  useEffect(() => {
    if (unbound && place !== '') form.setFieldValue('address.location_for', place)
  }, [form, unbound, place])
  // A pin taken for another place is not used (`pinFor`), and the control says so.
  const pinDropped = useStore(form.store, ({ values: { address } }) =>
    Boolean(address.location && !pinFor(address.location, address.location_for, address))
  )
  const fill = useAddressFill({
    read: () => form.state.values.address,
    write: (changes) => {
      for (const [name, value] of Object.entries(changes)) {
        form.setFieldValue(`address.${name as keyof FilledValues}`, value)
      }
      // The pin was taken for the place it filled.
      form.setFieldValue('address.location_for', placeKey(form.state.values.address))
    },
  })
  const differs = useStore(
    form.store,
    ({ values: { address } }) =>
      fill.state.kind === 'differs' && disagrees(address, fill.state.guess)
  )
  const districts = useCascade(provinceCode, districtsOf)
  const localLevels = useCascade(districtCode, localLevelsOf)

  const districtItems = districts.state.status === 'ready' ? districts.state.items : []
  const localLevelItems = localLevels.state.status === 'ready' ? localLevels.state.items : []
  useEffect(() => {
    latest.current = { provinces, districts: districtItems, localLevels: localLevelItems }
  })
  // The chosen local level as the reference data offers it; undefined while loading.
  const offeredLocalLevel = localLevelItems.find((item) => item.code === localLevelCode)
  const wards = offeredLocalLevel
    ? Array.from({ length: offeredLocalLevel.ward_count }, (_, index) => String(index + 1))
    : []

  // Choosing a place clears every choice after it.
  function clearAfter(field: (typeof PLACE_FIELDS)[number]) {
    for (const next of PLACE_FIELDS.slice(PLACE_FIELDS.indexOf(field) + 1)) {
      form.setFieldValue(next, '')
    }
  }

  const blocked = pending || retryIn > 0

  return (
    <form
      className="@container space-y-5"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void form.handleSubmit()
      }}
    >
      <ErrorSummary form={form} summary={report.summary} summaryRef={report.summaryRef} />
      <div className="grid items-start gap-5 @xl:grid-cols-2">
        <div className="min-w-0">
          <form.Field
            name="guest.name"
            validators={{
              onBlur: ({ value }) =>
                boundedError(
                  value,
                  nameLimit,
                  t('checkout.page.guest.name_rule', { max: nameLimit.max })
                ),
            }}
          >
            {(field) => (
              <TextField
                id="guest-name"
                label={t('checkout.page.guest.name')}
                autoComplete="shipping name"
                value={field.state.value}
                errors={field.state.meta.errors}
                onChange={(value) => changeAndRecheck(field, value)}
                onBlur={field.handleBlur}
              />
            )}
          </form.Field>
        </div>
        <div className="min-w-0">
          <form.Field name="guest.phone" validators={{ onBlur: ({ value }) => phoneError(value) }}>
            {(field) => (
              <NepalPhoneInput
                id="guest-phone"
                label={t('checkout.page.guest.phone')}
                description={accountText('account.addresses.form.recipient_phone_help')}
                value={field.state.value}
                errors={field.state.meta.errors}
                onChange={(value) => changeAndRecheck(field, value)}
                onBlur={field.handleBlur}
              />
            )}
          </form.Field>
        </div>
      </div>
      <form.Field name="guest.email" validators={{ onBlur: ({ value }) => emailError(value) }}>
        {(field) => (
          <TextField
            id="guest-email"
            type="email"
            label={t('checkout.page.guest.email')}
            description={t('checkout.page.guest.email_help')}
            autoComplete="email"
            value={field.state.value}
            errors={field.state.meta.errors}
            onChange={(value) => changeAndRecheck(field, value)}
            onBlur={field.handleBlur}
          />
        )}
      </form.Field>
      <form.Field name="address.location">
        {(field) => (
          <LocationPinField
            id="guest-location"
            value={pinDropped ? null : field.state.value}
            note={pinDropped ? accountText('account.addresses.form.location_moved') : undefined}
            fill={{ state: fill.state, differs, useGuess: fill.useGuess }}
            onChange={(pin, source) => {
              field.handleChange(pin)
              form.setFieldValue('address.location_for', placeKey(form.state.values.address))
              // Fine-tuning a pin does not re-read an address already chosen.
              if (source === 'move' && placeKey(form.state.values.address) !== '') fill.reset()
              else void fill.look(pin)
            }}
          />
        )}
      </form.Field>
      <div className="grid grid-cols-6 items-start gap-x-3 gap-y-5">
        <div className="col-span-6 @xs:col-span-3">
          <form.Field
            name="address.province_code"
            validators={{
              onBlur: ({ value }) =>
                chosenError(value, accountText('account.addresses.form.province_rule')),
            }}
          >
            {(field) => (
              <ComboboxField
                id="guest-province"
                searchLabel={accountText('account.addresses.form.province_search')}
                emptyText={accountText('account.addresses.form.province_none')}
                label={accountText('account.addresses.form.province')}
                value={field.state.value}
                options={provinces.map((province) => ({
                  value: province.code,
                  label: province.name,
                }))}
                placeholder={accountText('account.addresses.form.province_placeholder')}
                errors={field.state.meta.errors}
                onChange={(value) => {
                  if (value === field.state.value) return
                  changeAndRecheck(field, value)
                  clearAfter('address.province_code')
                }}
              />
            )}
          </form.Field>
        </div>
        <div className="col-span-6 @xs:col-span-3">
          <form.Field
            name="address.district_code"
            validators={{
              onBlur: ({ value }) =>
                chosenError(value, accountText('account.addresses.form.district_rule')),
            }}
          >
            {(field) => (
              <div className="space-y-2">
                <ComboboxField
                  id="guest-district"
                  searchLabel={accountText('account.addresses.form.district_search')}
                  emptyText={accountText('account.addresses.form.district_none')}
                  label={accountText('account.addresses.form.district')}
                  value={field.state.value}
                  options={districtItems.map((district) => ({
                    value: district.code,
                    label: district.name,
                  }))}
                  placeholder={placeholderFor(
                    districts.state,
                    accountText('account.addresses.form.district_waiting'),
                    accountText('account.addresses.form.district_placeholder')
                  )}
                  disabled={districts.state.status !== 'ready'}
                  errors={field.state.meta.errors}
                  onChange={(value) => {
                    if (value === field.state.value) return
                    changeAndRecheck(field, value)
                    clearAfter('address.district_code')
                  }}
                />
                <LoadFailed state={districts.state} onRetry={districts.retry} />
              </div>
            )}
          </form.Field>
        </div>
        <div className="col-span-6 @xl:col-span-4">
          <form.Field
            name="address.local_level_code"
            validators={{
              onBlur: ({ value }) =>
                chosenError(value, accountText('account.addresses.form.local_level_rule')),
            }}
          >
            {(field) => (
              <div className="space-y-2">
                <ComboboxField
                  id="guest-local-level"
                  label={accountText('account.addresses.form.local_level')}
                  description={accountText('account.addresses.form.local_level_help')}
                  value={field.state.value}
                  options={localLevelItems.map((localLevel) => ({
                    value: localLevel.code,
                    label: localLevel.name,
                  }))}
                  placeholder={placeholderFor(
                    localLevels.state,
                    accountText('account.addresses.form.local_level_waiting'),
                    accountText('account.addresses.form.local_level_placeholder')
                  )}
                  searchLabel={accountText('account.addresses.form.local_level_search')}
                  emptyText={accountText('account.addresses.form.local_level_none')}
                  disabled={localLevels.state.status !== 'ready'}
                  errors={field.state.meta.errors}
                  onChange={(value) => {
                    if (value === field.state.value) return
                    changeAndRecheck(field, value)
                    clearAfter('address.local_level_code')
                  }}
                />
                <LoadFailed state={localLevels.state} onRetry={localLevels.retry} />
              </div>
            )}
          </form.Field>
        </div>
        <div className="col-span-6 @xs:col-span-2">
          <form.Field
            name="address.ward_no"
            validators={{
              onBlur: ({ value }) =>
                chosenError(value, accountText('account.addresses.form.ward_rule')),
            }}
          >
            {(field) => (
              <ComboboxField
                id="guest-ward"
                searchLabel={accountText('account.addresses.form.ward_search')}
                emptyText={accountText('account.addresses.form.ward_none')}
                searchInputMode="numeric"
                label={accountText('account.addresses.form.ward')}
                value={field.state.value}
                options={wards.map((ward) => ({ value: ward, label: ward }))}
                placeholder={
                  localLevelCode === ''
                    ? accountText('account.addresses.form.ward_waiting')
                    : accountText('account.addresses.form.ward_placeholder')
                }
                disabled={!offeredLocalLevel}
                errors={field.state.meta.errors}
                onChange={(value) => changeAndRecheck(field, value)}
              />
            )}
          </form.Field>
        </div>
        <div className="col-span-6 @xs:col-span-4 @xl:col-span-3">
          <form.Field
            name="address.area_tole"
            validators={{
              onBlur: ({ value }) =>
                boundedError(
                  value,
                  areaLimit,
                  accountText('account.addresses.form.area_tole_rule', {
                    min: areaLimit.min,
                    max: areaLimit.max,
                  })
                ),
            }}
          >
            {(field) => (
              <TextField
                id="guest-area-tole"
                label={accountText('account.addresses.form.area_tole')}
                autoComplete="shipping address-line1"
                value={field.state.value}
                errors={field.state.meta.errors}
                onChange={(value) => changeAndRecheck(field, value)}
                onBlur={field.handleBlur}
              />
            )}
          </form.Field>
        </div>
        <div className="col-span-6 @xl:col-span-3">
          <form.Field
            name="address.street_landmark"
            validators={{
              onBlur: ({ value }) =>
                optionalError(
                  value,
                  landmarkLimit,
                  accountText('account.addresses.form.street_landmark_rule', {
                    max: landmarkLimit.max,
                  })
                ),
            }}
          >
            {(field) => (
              <TextField
                id="guest-street-landmark"
                label={accountText('account.addresses.form.street_landmark')}
                description={accountText('account.addresses.form.street_landmark_help')}
                autoComplete="shipping address-line2"
                value={field.state.value}
                errors={field.state.meta.errors}
                onChange={(value) => changeAndRecheck(field, value)}
                onBlur={field.handleBlur}
              />
            )}
          </form.Field>
        </div>
      </div>
      <DeliveryFailureAlert failure={failure} />
      <div className="space-y-2">
        {/* aria-disabled, not disabled, while busy: it keeps focus (08 §7.1). */}
        <Button
          type="submit"
          data-primary-action
          className={`${TOUCH_BUTTON} w-full sm:w-auto ${PENDING_BUTTON}`}
          aria-disabled={blocked || undefined}
          aria-describedby={retryIn > 0 ? RATE_LIMIT_ID : undefined}
        >
          {pending ? t('checkout.page.delivery.continuing') : t('checkout.page.delivery.continue')}
        </Button>
        <RateLimitNotice id={RATE_LIMIT_ID} seconds={retryIn} />
      </div>
    </form>
  )
}
