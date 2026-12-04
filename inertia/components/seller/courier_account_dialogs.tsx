import { useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { router } from '@inertiajs/react'
import { toast } from 'sonner'
import type { Route } from '@tuyau/core/types'
import type { Problem } from '@shared/api/problem'
import { splitServerErrors } from '@shared/api/problem'
import { COURIER_LIMITS } from '@shared/constants/limits'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useIntentKey } from '~/hooks/use_intent_key'
import { useErrorReport } from '~/hooks/use_error_report'
import { applyServerErrors, changeAndRecheck, messageFor, PENDING_BUTTON } from '~/lib/forms'
import { t } from '~/lib/i18n'
import { Button } from '~/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '~/components/ui/dialog'
import { ConfirmDialog } from '~/components/common/confirm_dialog'
import { TextField } from '~/components/forms/text_field'
import { ChoiceField } from '~/components/forms/choice_field'
import { PasswordField } from '~/components/forms/password_field'
import { ErrorSummary } from '~/components/forms/error_summary'
import { ProblemAlert } from '~/components/forms/problem_alert'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
import type { CourierAccount } from '~/components/seller/courier_accounts'

/*
 * The owner's courier account actions on the Shipping page (docs/08 §2.5 "Courier section
 * of Shipping" row; 06 §13.8; 07 §3.6 password re-entry; R1-S part 6c-i). Each asks for
 * the owner's password, which the server checks (422 `password_incorrect` under the field,
 * the `reauth` limiter's 429 as a wait next to the button), and reads the page's
 * `logistics` prop again after a change.
 *
 * - `AddCourierAccountDialog`: `createShopCourierAccount` ⚷ for Nepal Can Move (the only
 *   provider). The key is made at the first submit for the values without the password
 *   (the server's fingerprint leaves it out too) and kept across retries, so a retry after
 *   a timeout replays (06 §7.1). The token is sent once, stored encrypted and never shown
 *   again; the account shows "Checking with courier" until the courier answers its test
 *   call. The dialog owns its trigger, so focus returns to it (08 §7.3 rule 1); closing
 *   drops what was typed, except after a timeout, when the values and the key stay.
 * - `RekeyCourierAccountDialog`: `rekeyShopCourierAccount` ⟳ with `If-Match` on the
 *   account's version, a new token and the password. A suspended account stays suspended,
 *   which the dialog says. A 412, or an account disabled meanwhile, closes the dialog,
 *   says the account changed and reads the list again.
 * - `DisableCourierAccountDialog`: `disableShopCourierAccount`, irreversible, so a tier 2
 *   `ConfirmDialog` with the account's name typed to confirm (08 §7.3 rule 6) and the
 *   password. A parcel still moving on the account is 409, which the dialog explains in the
 *   seller's terms (the server's detail names a staff remedy); an account disabled
 *   meanwhile closes the dialog and reads the list again. The token fields are plain text
 *   that is not spell-checked, so a password manager never pairs a token with the
 *   password field and offers to save it.
 * The row dialogs are opened from the list's buttons, which pass `onCloseAutoFocus`.
 */
type CreateBody = Route.Body<'createShopCourierAccount'>

type CreateValues = {
  name: string
  environment: 'sandbox' | 'production'
  external_account_ref: string
  credentials: { token: string }
  password: string
}

const EMPTY: CreateValues = {
  name: '',
  environment: 'production',
  external_account_ref: '',
  credentials: { token: '' },
  password: '',
}

// In the form's order, with each input's id, for the error summary (docs/08 §7.1).
const CREATE_FIELDS = [
  { name: 'name', id: 'courier-account-name' },
  { name: 'environment', id: 'courier-account-environment' },
  { name: 'external_account_ref', id: 'courier-account-reference' },
  { name: 'credentials.token', id: 'courier-account-token' },
  { name: 'password', id: 'courier-account-password' },
] as const
const CREATE_KNOWN = new Set(CREATE_FIELDS.map((field) => field.name))

const REKEY_FIELDS = [
  { name: 'credentials.token', id: 'courier-rekey-token' },
  { name: 'password', id: 'courier-rekey-password' },
] as const
const REKEY_KNOWN = new Set(REKEY_FIELDS.map((field) => field.name))

const { accountName, token } = COURIER_LIMITS
const ADD_RATE_LIMIT_ID = 'courier-account-rate-limit'
const REKEY_RATE_LIMIT_ID = 'courier-rekey-rate-limit'

const nameRule = (value: string) =>
  value.trim().length < accountName.min || value.trim().length > accountName.max
    ? t('seller.shipping.courier.name_rule', accountName)
    : undefined

const tokenRule = (value: string) =>
  value.length < token.min || value.length > token.max || !token.pattern.test(value)
    ? t('seller.shipping.courier.token_rule', { min: token.min, max: token.max })
    : undefined

const passwordRule = (value: string) =>
  value === '' ? t('seller.shipping.courier.password_rule') : undefined

const reload = () => router.reload({ only: ['logistics'] })

export function AddCourierAccountDialog({ slug }: { slug: string }) {
  const [open, setOpen] = useState(false)
  const mutation = useApiMutation()
  const intentKey = useIntentKey<Omit<CreateBody, 'password'>>()
  const report = useErrorReport(CREATE_FIELDS)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [offline, setOffline] = useState(false)

  const form = useForm({
    defaultValues: EMPTY,
    // Submit re-runs every validator on the current values (docs/09 §13.5).
    canSubmitWhenInvalid: true,
    onSubmitInvalid: ({ formApi }) => {
      setProblem(null)
      setOffline(false)
      report.failed(formApi)
    },
    onSubmit: async ({ value, formApi }) => {
      setProblem(null)
      setOffline(false)
      report.clear()
      const intent = {
        provider_code: 'ncm',
        name: value.name.trim(),
        environment: value.environment,
        external_account_ref: value.external_account_ref.trim() || null,
        credentials: { token: value.credentials.token },
      } satisfies Omit<CreateBody, 'password'>
      const key = intentKey.for(intent)
      const outcome = await mutation.run(() =>
        client.request('createShopCourierAccount', {
          params: { shopSlug: slug },
          body: { ...intent, password: value.password } satisfies CreateBody,
          headers: { 'Idempotency-Key': key },
          timeout: 30_000,
        })
      )
      if (!outcome) return
      if (outcome.ok) {
        close()
        toast.success(t('seller.shipping.courier.added'))
        reload()
        return
      }
      if ('offline' in outcome) {
        setOffline(true)
        return
      }
      // useApiMutation shows the wait next to the submit button.
      if (outcome.problem.code === 'RATE_LIMITED') return
      if (outcome.problem.code === 'SHOP_NOT_ACTIVE' || outcome.problem.code === 'FORBIDDEN') {
        close()
        router.reload()
        return
      }
      if (outcome.problem.errors?.length) {
        report.failed(formApi, applyServerErrors(formApi, outcome.problem, CREATE_KNOWN))
      } else {
        setProblem(outcome.problem)
      }
    },
  })

  function close() {
    form.reset()
    intentKey.reset()
    report.clear()
    setProblem(null)
    setOffline(false)
    setOpen(false)
  }

  // Escape, the close button and Cancel. Never mid-request; after a timeout the account may
  // exist, so the values and the key stay for a retry that replays (06 §7.1).
  function requestClose() {
    if (mutation.pending) return
    if (offline) setOpen(false)
    else close()
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : requestClose())}>
      <DialogTrigger asChild>
        <Button className="h-11 text-base md:h-9 md:text-sm">
          {t('seller.shipping.courier.add')}
        </Button>
      </DialogTrigger>
      {/* A stray click outside never discards what was typed; Escape and Cancel still close. */}
      <DialogContent onInteractOutside={(event) => event.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{t('seller.shipping.courier.add_title')}</DialogTitle>
          <DialogDescription>{t('seller.shipping.courier.add_description')}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            void form.handleSubmit()
          }}
        >
          <ErrorSummary form={form} summary={report.summary} summaryRef={report.summaryRef} />
          <form.Field name="name" validators={{ onBlur: ({ value }) => nameRule(value) }}>
            {(field) => (
              <TextField
                id="courier-account-name"
                label={t('seller.shipping.courier.name')}
                value={field.state.value}
                errors={field.state.meta.errors}
                onChange={(value) => changeAndRecheck(field, value)}
                onBlur={field.handleBlur}
              />
            )}
          </form.Field>
          <form.Field name="environment">
            {(field) => (
              <ChoiceField
                id="courier-account-environment"
                label={t('seller.shipping.courier.environment')}
                value={field.state.value}
                options={[
                  {
                    value: 'production',
                    label: t('seller.shipping.courier.environment.production'),
                  },
                  { value: 'sandbox', label: t('seller.shipping.courier.environment.sandbox') },
                ]}
                errors={field.state.meta.errors}
                triggerClassName="h-11"
                onChange={(value) => field.handleChange(value)}
              />
            )}
          </form.Field>
          <form.Field name="external_account_ref">
            {(field) => (
              <TextField
                id="courier-account-reference"
                label={t('seller.shipping.courier.reference')}
                description={t('seller.shipping.courier.reference_help')}
                value={field.state.value}
                errors={field.state.meta.errors}
                onChange={(value) => changeAndRecheck(field, value)}
                onBlur={field.handleBlur}
              />
            )}
          </form.Field>
          <form.Field
            name="credentials.token"
            validators={{ onBlur: ({ value }) => tokenRule(value) }}
          >
            {(field) => (
              <TextField
                id="courier-account-token"
                autoComplete="off"
                spellCheck={false}
                label={t('seller.shipping.courier.token')}
                description={t('seller.shipping.courier.token_help')}
                value={field.state.value}
                errors={field.state.meta.errors}
                onChange={(value) => changeAndRecheck(field, value)}
                onBlur={field.handleBlur}
              />
            )}
          </form.Field>
          <form.Field name="password" validators={{ onBlur: ({ value }) => passwordRule(value) }}>
            {(field) => (
              <PasswordField
                id="courier-account-password"
                label={t('seller.shipping.courier.password')}
                description={t('seller.shipping.courier.password_help')}
                autoComplete="current-password"
                value={field.state.value}
                errors={field.state.meta.errors}
                onChange={(value) => changeAndRecheck(field, value)}
                onBlur={field.handleBlur}
              />
            )}
          </form.Field>
          <ProblemAlert problem={problem} offline={offline} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={requestClose}>
              {t('common.form.cancel')}
            </Button>
            {/* Not disabled while pending, so it keeps focus; a second press is ignored (08 §7.1). */}
            <Button
              type="submit"
              aria-disabled={mutation.pending || mutation.retryIn > 0 || undefined}
              aria-describedby={mutation.retryIn > 0 ? ADD_RATE_LIMIT_ID : undefined}
              className={PENDING_BUTTON}
            >
              {mutation.pending
                ? t('seller.shipping.courier.add_submitting')
                : t('seller.shipping.courier.add_submit')}
            </Button>
          </DialogFooter>
          <RateLimitNotice id={ADD_RATE_LIMIT_ID} seconds={mutation.retryIn} />
        </form>
      </DialogContent>
    </Dialog>
  )
}

type RowDialogProps = {
  slug: string
  account: CourierAccount
  open: boolean
  onOpenChange: (open: boolean) => void
  onCloseAutoFocus: (event: Event) => void
}

export function RekeyCourierAccountDialog({
  slug,
  account,
  open,
  onOpenChange,
  onCloseAutoFocus,
}: RowDialogProps) {
  const mutation = useApiMutation()
  const report = useErrorReport(REKEY_FIELDS)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [offline, setOffline] = useState(false)

  // The account changed or went away since the page opened: say so and read the list again.
  function changed() {
    onOpenChange(false)
    toast.error(t('seller.shipping.courier.account_changed'))
    reload()
  }

  const form = useForm({
    defaultValues: { credentials: { token: '' }, password: '' },
    canSubmitWhenInvalid: true,
    onSubmitInvalid: ({ formApi }) => {
      setProblem(null)
      setOffline(false)
      report.failed(formApi)
    },
    onSubmit: async ({ value, formApi }) => {
      setProblem(null)
      setOffline(false)
      report.clear()
      const outcome = await mutation.run(() =>
        client.request('rekeyShopCourierAccount', {
          params: { shopSlug: slug, accountId: account.id },
          body: { credentials: { token: value.credentials.token }, password: value.password },
          headers: { 'If-Match': `"${account.version}"` },
          timeout: 30_000,
        })
      )
      if (!outcome) return
      if (outcome.ok) {
        onOpenChange(false)
        toast.success(t('seller.shipping.courier.rekeyed', { name: account.name }))
        reload()
        return
      }
      if ('offline' in outcome) {
        setOffline(true)
        return
      }
      const found = outcome.problem
      if (found.code === 'RATE_LIMITED') return
      if (
        found.code === 'VERSION_CONFLICT' ||
        found.code === 'INVALID_STATE_TRANSITION' ||
        found.code === 'NOT_FOUND'
      ) {
        changed()
        return
      }
      if (found.code === 'SHOP_NOT_ACTIVE' || found.code === 'FORBIDDEN') {
        onOpenChange(false)
        router.reload()
        return
      }
      if (found.errors?.length) {
        report.failed(formApi, applyServerErrors(formApi, found, REKEY_KNOWN))
      } else {
        setProblem(found)
      }
    },
  })

  function requestClose() {
    if (mutation.pending) return
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : requestClose())}>
      <DialogContent
        onInteractOutside={(event) => event.preventDefault()}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>
            {t('seller.shipping.courier.rekey_title', { name: account.name })}
          </DialogTitle>
          <DialogDescription>{t('seller.shipping.courier.rekey_description')}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            void form.handleSubmit()
          }}
        >
          {account.status === 'suspended' && (
            <p className="text-sm">{t('seller.shipping.courier.rekey_suspended')}</p>
          )}
          <ErrorSummary form={form} summary={report.summary} summaryRef={report.summaryRef} />
          <form.Field
            name="credentials.token"
            validators={{ onBlur: ({ value }) => tokenRule(value) }}
          >
            {(field) => (
              <TextField
                id="courier-rekey-token"
                autoComplete="off"
                spellCheck={false}
                label={t('seller.shipping.courier.token')}
                description={t('seller.shipping.courier.token_help')}
                value={field.state.value}
                errors={field.state.meta.errors}
                onChange={(value) => changeAndRecheck(field, value)}
                onBlur={field.handleBlur}
              />
            )}
          </form.Field>
          <form.Field name="password" validators={{ onBlur: ({ value }) => passwordRule(value) }}>
            {(field) => (
              <PasswordField
                id="courier-rekey-password"
                label={t('seller.shipping.courier.password')}
                description={t('seller.shipping.courier.password_help')}
                autoComplete="current-password"
                value={field.state.value}
                errors={field.state.meta.errors}
                onChange={(value) => changeAndRecheck(field, value)}
                onBlur={field.handleBlur}
              />
            )}
          </form.Field>
          <ProblemAlert problem={problem} offline={offline} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={requestClose}>
              {t('common.form.cancel')}
            </Button>
            <Button
              type="submit"
              aria-disabled={mutation.pending || mutation.retryIn > 0 || undefined}
              aria-describedby={mutation.retryIn > 0 ? REKEY_RATE_LIMIT_ID : undefined}
              className={PENDING_BUTTON}
            >
              {mutation.pending
                ? t('seller.shipping.courier.rekey_submitting')
                : t('seller.shipping.courier.rekey_submit')}
            </Button>
          </DialogFooter>
          <RateLimitNotice id={REKEY_RATE_LIMIT_ID} seconds={mutation.retryIn} />
        </form>
      </DialogContent>
    </Dialog>
  )
}

const DISABLE_PASSWORD_ID = 'courier-disable-password'

export function DisableCourierAccountDialog({
  slug,
  account,
  open,
  onOpenChange,
  onCloseAutoFocus,
  onGone,
}: RowDialogProps & {
  // The account leaves the list (disabled now or already): focus then goes to the list's heading.
  onGone: () => void
}) {
  const mutation = useApiMutation()
  const [password, setPassword] = useState('')
  const [passwordErrors, setPasswordErrors] = useState<string[]>([])
  const [problem, setProblem] = useState<Problem | null>(null)
  const [offline, setOffline] = useState(false)

  async function disable() {
    setProblem(null)
    setOffline(false)
    setPasswordErrors([])
    const missing = passwordRule(password)
    if (missing) {
      setPasswordErrors([missing])
      document.getElementById(DISABLE_PASSWORD_ID)?.focus()
      return
    }
    const outcome = await mutation.run(() =>
      client.request('disableShopCourierAccount', {
        params: { shopSlug: slug, accountId: account.id },
        body: { password },
        timeout: 30_000,
      })
    )
    if (!outcome) return
    if (outcome.ok) {
      onGone()
      onOpenChange(false)
      toast.success(t('seller.shipping.courier.disabled', { name: account.name }))
      reload()
      return
    }
    // The account may be disabled already: the list is read again, the dialog says so.
    if ('offline' in outcome) {
      setOffline(true)
      return
    }
    const found = outcome.problem
    if (found.code === 'RATE_LIMITED') return
    if (found.code === 'SHOP_NOT_ACTIVE' || found.code === 'FORBIDDEN') {
      onOpenChange(false)
      router.reload()
      return
    }
    // Disabled already, or gone: the account changed since the page opened.
    if (
      found.code === 'NOT_FOUND' ||
      (found.code === 'INVALID_STATE_TRANSITION' && found.current_status === 'disabled')
    ) {
      onGone()
      onOpenChange(false)
      toast.error(t('seller.shipping.courier.account_changed'))
      reload()
      return
    }
    // A parcel still moving on it: the server's detail names a staff remedy, so say the seller's.
    if (found.code === 'INVALID_STATE_TRANSITION') {
      setProblem({ ...found, detail: t('seller.shipping.courier.disable_parcels_moving') })
      return
    }
    const split = splitServerErrors(found, new Set(['password']), messageFor)
    const wrong = split.fields.get('password') ?? []
    setPasswordErrors(wrong)
    setProblem(split.fields.size > 0 && split.formLevel.length === 0 ? null : found)
    // One field error moves focus to that field (08 §7.1).
    if (wrong.length > 0) document.getElementById(DISABLE_PASSWORD_ID)?.focus()
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('seller.shipping.courier.disable_title', { name: account.name })}
      consequence={t('seller.shipping.courier.disable_consequence')}
      confirmLabel={t('seller.shipping.courier.disable_confirm')}
      pendingLabel={t('seller.shipping.courier.disable_pending')}
      identifier={account.name}
      identifierLabel={t('seller.shipping.courier.disable_type_name', { name: account.name })}
      pending={mutation.pending}
      retryIn={mutation.retryIn}
      onConfirm={() => void disable()}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <PasswordField
        id={DISABLE_PASSWORD_ID}
        label={t('seller.shipping.courier.password')}
        description={t('seller.shipping.courier.password_help')}
        autoComplete="current-password"
        value={password}
        errors={passwordErrors}
        onChange={(next) => {
          setPassword(next)
          setPasswordErrors([])
        }}
        onBlur={() => undefined}
      />
      <ProblemAlert problem={problem} offline={offline} />
    </ConfirmDialog>
  )
}
