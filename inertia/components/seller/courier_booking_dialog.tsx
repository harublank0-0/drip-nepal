import { useCallback, useEffect, useRef, useState } from 'react'
import { useForm, useStore } from '@tanstack/react-form'
import { router } from '@inertiajs/react'
import type { Route } from '@tuyau/core/types'
import type { Problem } from '@shared/api/problem'
import { formatNPR } from '@shared/format/money'
import { client } from '~/client'
import { apiCall } from '~/lib/api'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useIntentKey } from '~/hooks/use_intent_key'
import { useErrorReport } from '~/hooks/use_error_report'
import { applyServerErrors, PENDING_BUTTON } from '~/lib/forms'
import { t } from '~/lib/i18n'
import { Alert, AlertDescription } from '~/components/ui/alert'
import { Button } from '~/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog'
import { ConfirmDialog } from '~/components/common/confirm_dialog'
import { ChoiceField } from '~/components/forms/choice_field'
import { ComboboxField } from '~/components/forms/combobox_field'
import { TextareaField } from '~/components/forms/textarea_field'
import { ErrorSummary } from '~/components/forms/error_summary'
import { ProblemAlert } from '~/components/forms/problem_alert'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'

/*
 * `CourierBookingDialog` (docs/08 §4.3; §2.5 orders row; 05 §6.3; 02 J-12 step 9,
 * AC-J12-18; R1-S part 6c-ii): book Nepal Can Move for an accepted order from its page.
 * It loads `getCourierBookingOptions` as JSON when it opens, and again with `account_id`
 * when the seller picks another account (the origin branches are the account's), and
 * offers only what that returns: the accounts of the mode's owner type (the shop's default
 * first), the live pickup addresses (the default first), the courier's services and, for a
 * courier that books by branch (`branches_required`), the account's assigned origin
 * branches and, for the destination, the branches suggested for the delivery district first
 * and then every other active branch, since the district only suggests it (04a §9.12). It says
 * when the courier did not answer for the assigned branches (with a retry), and when no
 * branch is suggested for the district (choose the nearest). It shows the cash the courier
 * collects, the order's COD amount. Reads are numbered: only the newest is applied, and it
 * keeps what the seller chose while it ran, so choosing accounts quickly never books an
 * account the seller left.
 *
 * `bookCourierShipment` ⚷ goes with one `Idempotency-Key` per intent, kept across retries
 * of the same values (06 §7.1). A 422 shows under its field and keeps the form (08 §7.1);
 * a 409 states why booking is not possible now and the page behind reads the order again.
 * A success closes the dialog; the page says the booking went to the courier.
 *
 * `CancelBookingDialog`: `cancelCourierBooking` ⚷, a tier 1 `ConfirmDialog` (08 §7.3) with
 * an optional reason. A failed booking closes, and a new parcel can be booked; a `booked`
 * one is asked to be cancelled, which staff confirm with the courier (it has no cancellation
 * API, 05 §6.3).
 */
type BookBody = Route.Body<'bookCourierShipment'>

type Values = {
  account_id: string
  pickup_address_id: string
  service_code: string
  origin_branch_id: string
  destination_branch_id: string
}

const EMPTY: Values = {
  account_id: '',
  pickup_address_id: '',
  service_code: '',
  origin_branch_id: '',
  destination_branch_id: '',
}

// In the form's order, with each input's id, for the error summary (docs/08 §7.1).
const FIELDS = [
  { name: 'account_id', id: 'booking-account' },
  { name: 'pickup_address_id', id: 'booking-pickup' },
  { name: 'service_code', id: 'booking-service' },
  { name: 'origin_branch_id', id: 'booking-origin' },
  { name: 'destination_branch_id', id: 'booking-destination' },
] as const
const KNOWN = new Set(FIELDS.map((field) => field.name))
const RATE_LIMIT_ID = 'booking-rate-limit'
// The alerts that say why the Book button cannot be pressed (`aria-describedby`).
const READ_FAILURE_ID = 'booking-read-failure'
const ORIGIN_BLOCK_ID = 'booking-origin-block'
const DESTINATION_BLOCK_ID = 'booking-destination-block'

const SERVICE_LABEL: Record<string, Parameters<typeof t>[0]> = {
  Door2Door: 'seller.order.booking.service.door2door',
  Branch2Door: 'seller.order.booking.service.branch2door',
  Door2Branch: 'seller.order.booking.service.door2branch',
  Branch2Branch: 'seller.order.booking.service.branch2branch',
}

const serviceLabel = (code: string) =>
  Object.hasOwn(SERVICE_LABEL, code) ? t(SERVICE_LABEL[code]) : code

async function loadOptions(shopSlug: string, number: string, accountId: string | null) {
  return apiCall(() =>
    client.request('getCourierBookingOptions', {
      params: { shopSlug, shopOrderNumber: number },
      query: accountId ? { account_id: accountId } : {},
      timeout: 30_000,
    })
  )
}

type Options = Extract<Awaited<ReturnType<typeof loadOptions>>, { ok: true }>['data']['data']

// Each field says what to choose, so the error summary names it (08 §7.1).
const REQUIRED: Record<keyof Values, Parameters<typeof t>[0]> = {
  account_id: 'seller.order.booking.required.account',
  pickup_address_id: 'seller.order.booking.required.pickup',
  service_code: 'seller.order.booking.required.service',
  origin_branch_id: 'seller.order.booking.required.origin',
  destination_branch_id: 'seller.order.booking.required.destination',
}

// A courier that books by branch needs one at each end; without one the form cannot book.
const missingBranch = (options: Options) =>
  options.branches_required &&
  (options.origin_branches.length === 0 || options.branches.length === 0)

/*
 * The destination choices: the branches suggested for the delivery district first, then every
 * other active branch of the courier, named with its district, since the district only
 * suggests the destination and the booking takes any of them (04a §9.12).
 */
function destinationChoices(options: Options) {
  const suggested = new Set(options.destination_branches.map((branch) => branch.id))
  return [
    ...options.destination_branches.map((branch) => ({ value: branch.id, label: branch.name })),
    ...options.branches
      .filter((branch) => !suggested.has(branch.id))
      .map((branch) => ({
        value: branch.id,
        label: branch.courier_district
          ? `${branch.name} (${branch.courier_district})`
          : branch.name,
      })),
  ]
}

const required = (name: keyof Values) => (value: string) =>
  value === '' ? t(REQUIRED[name]) : undefined

// The values the form starts with for `options`, keeping what the seller chose that still fits.
function valuesFor(options: Options, kept: Partial<Values> = {}): Values {
  const has = <T extends { id: string }>(items: readonly T[], id: string | undefined) =>
    id !== undefined && items.some((item) => item.id === id)
  const only = <T extends { id: string }>(items: readonly T[]) =>
    items.length === 1 ? items[0].id : ''
  const pickup =
    options.pickup_addresses.find((address) => address.is_default) ?? options.pickup_addresses[0]
  return {
    account_id: options.account_id ?? '',
    pickup_address_id: has(options.pickup_addresses, kept.pickup_address_id)
      ? (kept.pickup_address_id as string)
      : (pickup?.id ?? ''),
    service_code:
      kept.service_code && options.services.includes(kept.service_code)
        ? kept.service_code
        : options.services.includes('Door2Door')
          ? 'Door2Door'
          : (options.services[0] ?? ''),
    origin_branch_id: only(options.origin_branches),
    destination_branch_id: has(options.branches, kept.destination_branch_id)
      ? (kept.destination_branch_id as string)
      : only(options.destination_branches),
  }
}

export function CourierBookingDialog({
  shopSlug,
  number,
  codAmountMinor,
  open,
  onOpenChange,
  onDone,
  onCloseAutoFocus,
}: {
  shopSlug: string
  number: string
  // The cash the courier collects, the order's COD amount due.
  codAmountMinor: number
  open: boolean
  onOpenChange: (open: boolean) => void
  onDone: () => void
  onCloseAutoFocus: (event: Event) => void
}) {
  const mutation = useApiMutation()
  const intentKey = useIntentKey<BookBody>()
  const report = useErrorReport(FIELDS)
  // The options last read, kept while they are read again for another account, so the form
  // (and the control that has focus) stays on the page (08 §7.1).
  const [options, setOptions] = useState<Options | null>(null)
  const [reading, setReading] = useState(true)
  // The last read failed: its problem, or null when the network failed.
  const [readFailure, setReadFailure] = useState<{ problem: Problem | null } | null>(null)
  // The values the form starts from: `useForm` applies its `defaultValues` again on each render,
  // so the ones the options gave are kept here, not only passed to `reset`.
  const [defaults, setDefaults] = useState<Values>(EMPTY)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [offline, setOffline] = useState(false)

  const form = useForm({
    defaultValues: defaults,
    canSubmitWhenInvalid: true,
    onSubmitInvalid: ({ formApi }) => {
      setProblem(null)
      setOffline(false)
      report.failed(formApi)
    },
    onSubmit: async ({ value, formApi }) => {
      if (options === null || reading || readFailure !== null || missingBranch(options)) return
      setProblem(null)
      setOffline(false)
      report.clear()
      const byBranch = options.branches_required
      const body: BookBody = {
        account_id: value.account_id,
        pickup_address_id: value.pickup_address_id,
        service_code: value.service_code,
        ...(byBranch
          ? {
              origin_branch_id: value.origin_branch_id,
              destination_branch_id: value.destination_branch_id,
            }
          : {}),
      }
      const key = intentKey.for(body)
      const outcome = await mutation.run(() =>
        client.request('bookCourierShipment', {
          params: { shopSlug, shopOrderNumber: number },
          body,
          headers: { 'Idempotency-Key': key },
          timeout: 30_000,
        })
      )
      if (!outcome) return
      if (outcome.ok) {
        onOpenChange(false)
        onDone()
        return
      }
      // After a timeout the booking may exist: the values and the key stay, so a retry replays.
      if ('offline' in outcome) {
        setOffline(true)
        return
      }
      const found = outcome.problem
      if (found.code === 'RATE_LIMITED') return
      if (found.errors?.length) {
        report.failed(formApi, applyServerErrors(formApi, found, KNOWN))
        return
      }
      setProblem(found)
      // The order, the shop or the role changed: the page behind reads them again.
      if (
        found.code === 'INVALID_STATE_TRANSITION' ||
        found.code === 'NOT_FOUND' ||
        found.code === 'SHOP_NOT_ACTIVE' ||
        found.code === 'FORBIDDEN'
      ) {
        router.reload()
      }
    },
  })

  // The options read, then the form restarted from them, keeping what still fits.
  // The number of the newest read; an older answer is dropped (the seller chose again since).
  const latestRead = useRef(0)

  const applyOptions = useCallback(
    (outcome: Awaited<ReturnType<typeof loadOptions>>, turn: number) => {
      if (turn !== latestRead.current) return
      setReading(false)
      if (!outcome.ok) {
        setReadFailure({ problem: 'problem' in outcome ? outcome.problem : null })
        return
      }
      const read = outcome.data.data
      // What the seller has chosen now, not when the read began.
      const values = valuesFor(read, form.state.values)
      setReadFailure(null)
      setOptions(read)
      setDefaults(values)
      form.reset(values)
    },
    [form]
  )

  // Read again for another account, or after a failure; the first read is the effect's.
  async function fetchOptions(accountId: string | null) {
    const turn = ++latestRead.current
    setReading(true)
    setReadFailure(null)
    applyOptions(await loadOptions(shopSlug, number, accountId), turn)
  }

  useEffect(() => {
    const turn = ++latestRead.current
    void loadOptions(shopSlug, number, null).then((outcome) => applyOptions(outcome, turn))
    return () => {
      // A read still running when the dialog closes is never applied.
      latestRead.current += 1
    }
  }, [applyOptions, number, shopSlug])

  const accountId = useStore(form.store, (state) => state.values.account_id)

  function requestClose() {
    if (mutation.pending) return
    onOpenChange(false)
  }

  const ready = options
  const byBranch = ready?.branches_required ?? false
  const noOrigin = ready !== null && byBranch && ready.origin_branches.length === 0
  // No branch suggested for the district: the seller chooses the nearest from the whole list.
  const noSuggestion = ready !== null && byBranch && ready.destination_branches.length === 0
  const noDestination = ready !== null && byBranch && ready.branches.length === 0
  // Nothing can be booked until the options are read and a branch exists for each end.
  const blocked =
    mutation.pending ||
    mutation.retryIn > 0 ||
    reading ||
    readFailure !== null ||
    (ready !== null && missingBranch(ready))

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : requestClose())}>
      <DialogContent
        onInteractOutside={(event) => event.preventDefault()}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>{t('seller.order.booking.title', { number })}</DialogTitle>
          <DialogDescription>
            {t('seller.order.booking.cod', { amount: formatNPR(codAmountMinor) })}
          </DialogDescription>
        </DialogHeader>
        {reading && (
          <p role="status" className="text-muted-foreground text-sm">
            {t('seller.order.booking.loading')}
          </p>
        )}
        {readFailure && (
          <div id={READ_FAILURE_ID} className="space-y-3">
            <ProblemAlert problem={readFailure.problem} offline={readFailure.problem === null} />
            <Button
              type="button"
              variant="outline"
              className="h-11 text-base md:h-9 md:text-sm"
              onClick={() => void fetchOptions(accountId || null)}
            >
              {t('seller.order.booking.retry')}
            </Button>
          </div>
        )}
        {ready && ready.accounts.length === 0 && (
          <Alert role="status">
            <AlertDescription>{t('seller.order.booking.no_account')}</AlertDescription>
          </Alert>
        )}
        {ready && ready.accounts.length > 0 && (
          <form
            className="space-y-4"
            aria-busy={reading || undefined}
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              void form.handleSubmit()
            }}
          >
            <ErrorSummary form={form} summary={report.summary} summaryRef={report.summaryRef} />
            <form.Field
              name="account_id"
              validators={{ onSubmit: ({ value }) => required('account_id')(value) }}
            >
              {(field) => (
                <ChoiceField
                  id="booking-account"
                  label={t('seller.order.booking.account')}
                  value={field.state.value}
                  options={ready.accounts.map((account) => ({
                    value: account.id,
                    label: account.name,
                  }))}
                  errors={field.state.meta.errors}
                  triggerClassName="h-11"
                  onChange={(next) => {
                    field.handleChange(next)
                    // The origin branches are the account's: read the options for it.
                    void fetchOptions(next)
                  }}
                />
              )}
            </form.Field>
            <form.Field
              name="pickup_address_id"
              validators={{ onSubmit: ({ value }) => required('pickup_address_id')(value) }}
            >
              {(field) => (
                <ChoiceField
                  id="booking-pickup"
                  label={t('seller.order.booking.pickup')}
                  placeholder={t('seller.order.booking.pickup_none')}
                  value={field.state.value}
                  options={ready.pickup_addresses.map((address) => ({
                    value: address.id,
                    label: `${address.label ?? address.contact_name}, ${address.area_tole}`,
                  }))}
                  errors={field.state.meta.errors}
                  disabled={ready.pickup_addresses.length === 0}
                  triggerClassName="h-11"
                  onChange={(next) => field.handleChange(next)}
                />
              )}
            </form.Field>
            <form.Field
              name="service_code"
              validators={{ onSubmit: ({ value }) => required('service_code')(value) }}
            >
              {(field) => (
                <ChoiceField
                  id="booking-service"
                  label={t('seller.order.booking.service_label')}
                  description={t('seller.order.booking.service_help')}
                  value={field.state.value}
                  options={ready.services.map((code) => ({
                    value: code,
                    label: serviceLabel(code),
                  }))}
                  errors={field.state.meta.errors}
                  triggerClassName="h-11"
                  onChange={(next) => field.handleChange(next)}
                />
              )}
            </form.Field>
            {byBranch && (
              <>
                {!ready.assigned_branches_available && (
                  <Alert id={ORIGIN_BLOCK_ID} role="status">
                    <AlertDescription className="space-y-2">
                      <p>{t('seller.order.booking.origin_unavailable')}</p>
                      <Button
                        type="button"
                        variant="outline"
                        className="h-11 text-base md:h-9 md:text-sm"
                        onClick={() => void fetchOptions(accountId || null)}
                      >
                        {t('seller.order.booking.retry')}
                      </Button>
                    </AlertDescription>
                  </Alert>
                )}
                {ready.assigned_branches_available && noOrigin && (
                  <Alert id={ORIGIN_BLOCK_ID} role="status">
                    <AlertDescription>
                      {t('seller.order.booking.origin_none_help')}
                    </AlertDescription>
                  </Alert>
                )}
                {noDestination && (
                  <Alert id={DESTINATION_BLOCK_ID} role="status">
                    <AlertDescription>
                      {t('seller.order.booking.destination_none_help')}
                    </AlertDescription>
                  </Alert>
                )}
                {!noDestination && noSuggestion && (
                  <Alert role="status">
                    <AlertDescription>
                      {t('seller.order.booking.destination_unsuggested')}
                    </AlertDescription>
                  </Alert>
                )}
                <form.Field
                  name="origin_branch_id"
                  validators={{
                    onSubmit: ({ value }) =>
                      noOrigin ? undefined : required('origin_branch_id')(value),
                  }}
                >
                  {(field) => (
                    <ComboboxField
                      id="booking-origin"
                      label={t('seller.order.booking.origin')}
                      description={t('seller.order.booking.origin_help')}
                      placeholder={
                        !ready.assigned_branches_available
                          ? t('seller.order.booking.origin_waiting')
                          : noOrigin
                            ? t('seller.order.booking.origin_none')
                            : t('seller.order.booking.choose_branch')
                      }
                      searchLabel={t('seller.order.booking.search_branch')}
                      emptyText={t('seller.order.booking.no_branch_match')}
                      value={field.state.value}
                      options={ready.origin_branches.map((branch) => ({
                        value: branch.id,
                        label: branch.name,
                      }))}
                      errors={field.state.meta.errors}
                      disabled={noOrigin}
                      onChange={(next) => field.handleChange(next)}
                    />
                  )}
                </form.Field>
                <form.Field
                  name="destination_branch_id"
                  validators={{
                    onSubmit: ({ value }) =>
                      noDestination ? undefined : required('destination_branch_id')(value),
                  }}
                >
                  {(field) => (
                    <ComboboxField
                      id="booking-destination"
                      label={t('seller.order.booking.destination')}
                      description={t('seller.order.booking.destination_help')}
                      placeholder={
                        noDestination
                          ? t('seller.order.booking.destination_none')
                          : t('seller.order.booking.choose_branch')
                      }
                      searchLabel={t('seller.order.booking.search_branch')}
                      emptyText={t('seller.order.booking.no_branch_match')}
                      value={field.state.value}
                      options={destinationChoices(ready)}
                      errors={field.state.meta.errors}
                      disabled={noDestination}
                      onChange={(next) => field.handleChange(next)}
                    />
                  )}
                </form.Field>
              </>
            )}
            <ProblemAlert problem={problem} offline={offline} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={requestClose}>
                {t('common.form.cancel')}
              </Button>
              {/* Not disabled while pending, so it keeps focus; a second press is ignored (08 §7.1). */}
              <Button
                type="submit"
                aria-disabled={blocked || undefined}
                aria-describedby={
                  [
                    mutation.retryIn > 0 ? RATE_LIMIT_ID : null,
                    readFailure ? READ_FAILURE_ID : null,
                    noOrigin ? ORIGIN_BLOCK_ID : null,
                    noDestination ? DESTINATION_BLOCK_ID : null,
                  ]
                    .filter(Boolean)
                    .join(' ') || undefined
                }
                className={PENDING_BUTTON}
              >
                {mutation.pending
                  ? t('seller.order.booking.submitting')
                  : t('seller.order.booking.submit')}
              </Button>
            </DialogFooter>
            <RateLimitNotice id={RATE_LIMIT_ID} seconds={mutation.retryIn} />
          </form>
        )}
        {(ready === null || ready.accounts.length === 0) && (
          <DialogFooter>
            <Button type="button" variant="outline" onClick={requestClose}>
              {t('common.form.cancel')}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}

const CANCEL_REASON_ID = 'cancel-booking-reason'
const CANCEL_REASON_MAX = 200

export function CancelBookingDialog({
  shopSlug,
  number,
  failed,
  open,
  onOpenChange,
  onDone,
  onCloseAutoFocus,
}: {
  shopSlug: string
  number: string
  // The booking failed (it closes and a new parcel can be booked); else it is `booked`.
  failed: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  onDone: () => void
  onCloseAutoFocus: (event: Event) => void
}) {
  const mutation = useApiMutation()
  const intentKey = useIntentKey<{ reason: string | null }>()
  const [reason, setReason] = useState('')
  const [problem, setProblem] = useState<Problem | null>(null)
  const [offline, setOffline] = useState(false)

  async function cancel() {
    setProblem(null)
    setOffline(false)
    const trimmed = reason.trim()
    const body = trimmed === '' ? {} : { reason: trimmed }
    const key = intentKey.for({ reason: trimmed === '' ? null : trimmed })
    const outcome = await mutation.run(() =>
      client.request('cancelCourierBooking', {
        params: { shopSlug, shopOrderNumber: number },
        body,
        headers: { 'Idempotency-Key': key },
        timeout: 30_000,
      })
    )
    if (!outcome) return
    if (outcome.ok) {
      onOpenChange(false)
      onDone()
      return
    }
    if ('offline' in outcome) {
      setOffline(true)
      return
    }
    const found = outcome.problem
    if (found.code === 'RATE_LIMITED') return
    setProblem(found)
    // The parcel moved on, or the cancellation was asked already: the page reads it again.
    if (
      found.code === 'INVALID_STATE_TRANSITION' ||
      found.code === 'NOT_FOUND' ||
      found.code === 'SHOP_NOT_ACTIVE' ||
      found.code === 'FORBIDDEN'
    ) {
      router.reload()
    }
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('seller.order.cancel_booking.title', { number })}
      consequence={
        failed
          ? t('seller.order.cancel_booking.consequence_failed')
          : t('seller.order.cancel_booking.consequence_booked')
      }
      confirmLabel={t('seller.order.cancel_booking.confirm')}
      pendingLabel={t('seller.order.cancel_booking.pending')}
      pending={mutation.pending}
      retryIn={mutation.retryIn}
      onConfirm={() => void cancel()}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <TextareaField
        id={CANCEL_REASON_ID}
        label={t('seller.order.cancel_booking.reason')}
        maxLength={CANCEL_REASON_MAX}
        value={reason}
        errors={[]}
        onChange={setReason}
        onBlur={() => undefined}
      />
      {/* A refusal's `current_status` is the shipment's: the server's detail says why. */}
      <ProblemAlert problem={problem} offline={offline} />
    </ConfirmDialog>
  )
}
