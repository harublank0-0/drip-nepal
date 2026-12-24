import { useEffect, useRef, useState } from 'react'
import { useForm, useStore } from '@tanstack/react-form'
import { router } from '@inertiajs/react'
import type { Problem } from '@shared/api/problem'
import {
  accountsForMode,
  changedCourierSettings,
  courierModeChoices,
  initialDefaultAccount,
  logisticsSettingsBody,
  type FulfillmentMode,
} from '@shared/ui/courier_settings'
import { sectionStep, versionToSend } from '@shared/ui/section_step'
import { restartAfterSave, typedSince } from '@shared/ui/typed_since'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useErrorReport } from '~/hooks/use_error_report'
import { applyServerErrors, PENDING_BUTTON } from '~/lib/forms'
import { t } from '~/lib/i18n'
import { Alert, AlertDescription, AlertTitle } from '~/components/ui/alert'
import { Button } from '~/components/ui/button'
import { ChoiceField } from '~/components/forms/choice_field'
import { ErrorSummary } from '~/components/forms/error_summary'
import { FormFieldError } from '~/components/forms/form_field_error'
import { ProblemAlert } from '~/components/forms/problem_alert'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
import type { CourierAccount, LogisticsSettings } from '~/components/seller/courier_accounts'

/*
 * "How you send parcels", the Courier section's settings (docs/08 §2.5 "Courier section
 * of Shipping" row; 04a §9.11; R1-S part 6c-i): the fulfilment mode and, for the two
 * courier modes, the account to book with, saved by `replaceLogisticsSettings` ⟳ with
 * `If-Match` on the settings' version (a shop with no settings row has version 0), on
 * TanStack Form with the error report of 08 §7.1. Which modes are offered is
 * `courierModeChoices` (shared/ui/courier_settings.ts); the server decides. The
 * default-account list holds the active accounts of the mode's owner type, and a single
 * one is chosen for the seller when the shop has none saved for that mode. When the saved
 * account can no longer be used (being checked again, refused or suspended), a notice says
 * so and nothing is chosen in its place.
 *
 * A 412 keeps the choice, names what the other save changed, and offers "Keep my changes"
 * (the same values on the version saved now) and "Discard mine and reload" (docs/08 §7.1). A
 * 422 shows under its field and moves focus there; a refusal of the shop's status or the
 * caller's role reads the page again. After a save the form starts from the settings the
 * answer holds, and a choice made while it ran stays, still to be saved (T-UI-086); newer
 * settings from the page, such as after the default account was disabled, are followed as
 * `sectionStep` says (T-UI-092). `onSaved`, `onDiscarded` and `onEdited` let the page say
 * "saved" and move focus to it, or to the heading (08 §7.3 rule 1). While staff have switched the shop's courier booking off
 * (`is_enabled` false), a notice says so; the choice can still be saved.
 */
type Values = { fulfillment_mode: FulfillmentMode; default_account_id: string }

const MODE_LABEL: Record<FulfillmentMode, Parameters<typeof t>[0]> = {
  manual: 'seller.shipping.courier.mode.manual',
  vendor: 'seller.shipping.courier.mode.vendor',
  platform: 'seller.shipping.courier.mode.platform',
}
const MODE_HELP: Record<FulfillmentMode, Parameters<typeof t>[0]> = {
  manual: 'seller.shipping.courier.mode.manual_help',
  vendor: 'seller.shipping.courier.mode.vendor_help',
  platform: 'seller.shipping.courier.mode.platform_help',
}
const MODE_UNAVAILABLE: Partial<Record<FulfillmentMode, Parameters<typeof t>[0]>> = {
  vendor: 'seller.shipping.courier.mode.vendor_unavailable',
  platform: 'seller.shipping.courier.mode.platform_unavailable',
}

// The account a mode starts with is the saved one only in the saved mode, so the two go together.
const TOGETHER = [['fulfillment_mode', 'default_account_id']] as const
const CHANGED_LABEL = {
  fulfillment_mode: 'seller.shipping.courier.mode_legend',
  default_account_id: 'seller.shipping.courier.conflict_account',
} as const

const MODE_GROUP_ID = 'courier-mode'
const DEFAULT_ACCOUNT_ID = 'courier-default-account'
const RATE_LIMIT_ID = 'courier-settings-rate-limit'
// In the form's order, with each input's id, for the error summary (docs/08 §7.1).
const FIELDS = [
  { name: 'fulfillment_mode', id: MODE_GROUP_ID },
  { name: 'default_account_id', id: DEFAULT_ACCOUNT_ID },
] as const
const KNOWN = new Set(FIELDS.map((field) => field.name))

// The 412's `current`, when it is the settings; anything else reads as "reload".
function conflictSettings(problem: Problem): LogisticsSettings | null {
  const current = problem.current
  return typeof current === 'object' && current !== null && 'fulfillment_mode' in current
    ? (current as LogisticsSettings)
    : null
}

const asMode = (value: string): FulfillmentMode =>
  value === 'vendor' || value === 'platform' ? value : 'manual'

// The values the form starts with: what is saved, or the only account the saved mode can have.
function valuesFrom(settings: LogisticsSettings, accounts: CourierAccount[]): Values {
  const mode = asMode(settings.fulfillment_mode)
  return {
    fulfillment_mode: mode,
    default_account_id: initialDefaultAccount(mode, settings.default_account_id, accounts),
  }
}

const messagesOf = (errors: unknown[]) =>
  errors.filter((error): error is string => typeof error === 'string')

export function CourierSettingsForm({
  settings,
  accounts,
  slug,
  onSaved,
  onDiscarded,
  onEdited,
}: {
  settings: LogisticsSettings
  accounts: CourierAccount[]
  slug: string
  // The page says "saved" once a save goes through, until the next change, and takes focus.
  onSaved: () => void
  onDiscarded: () => void
  onEdited: () => void
}) {
  const mutation = useApiMutation()
  const report = useErrorReport(FIELDS)
  // The settings a save returned or a discard adopted, until the props catch up with them.
  const [latest, setLatest] = useState<LogisticsSettings | null>(null)
  const newest = latest && latest.version > settings.version ? latest : settings
  // The settings the form's values came from, whose version a save sends (`sectionStep`).
  const [base, setBase] = useState(settings)
  // The newer settings' values, which a form without changes starts again from.
  const [restart, setRestart] = useState<Values | null>(null)
  // While the props are read again after a save or a discard.
  const [reloading, setReloading] = useState(false)
  const savedMode = asMode(base.fulfillment_mode)
  // The saved account is out of use: a courier mode whose account is not among those it lists.
  const savedUnusable =
    savedMode !== 'manual' &&
    !accountsForMode(savedMode, accounts).some((account) => account.id === base.default_account_id)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [offline, setOffline] = useState(false)
  // The settings as saved now, after a 412; null otherwise.
  const [conflict, setConflict] = useState<LogisticsSettings | null>(null)
  const conflictRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (conflict) conflictRef.current?.focus()
  }, [conflict])

  // The account a mode starts with: the saved one for the saved mode, else the only one.
  const startingAccount = (mode: FulfillmentMode) =>
    initialDefaultAccount(mode, mode === savedMode ? base.default_account_id : null, accounts)

  // Starts the form from `next`, the settings as now saved, then reads the props again.
  function restartFrom(
    formApi: { state: { values: Values }; reset: (values: Values) => void },
    next: LogisticsSettings,
    // The values a save sent: a choice made since stays. Without them the form is `next` alone.
    sent?: Values
  ) {
    setLatest(next)
    setBase(next)
    setConflict(null)
    const saved = valuesFrom(next, accounts)
    if (sent) restartAfterSave(formApi, sent, saved, TOGETHER)
    else formApi.reset(saved)
    setReloading(true)
    router.reload({ only: ['logistics'], onFinish: () => setReloading(false) })
  }

  const form = useForm({
    defaultValues: valuesFrom(base, accounts),
    canSubmitWhenInvalid: true,
    onSubmitInvalid: ({ formApi }) => {
      setProblem(null)
      setOffline(false)
      report.failed(formApi)
    },
    onSubmit: async ({ value, formApi }) => {
      if (mutation.pending || reloading || mutation.retryIn > 0) return
      setProblem(null)
      setOffline(false)
      report.clear()
      // After a 412, "Keep my changes" sends the same choice on the version now saved.
      const version = versionToSend({
        from: base,
        conflict,
        newest,
        differs: (a, b) => changedCourierSettings(a, b).length > 0,
      })
      const outcome = await mutation.run(() =>
        client.request('replaceLogisticsSettings', {
          params: { shopSlug: slug },
          body: logisticsSettingsBody(value.fulfillment_mode, value.default_account_id),
          headers: { 'If-Match': `"${version}"` },
          timeout: 30_000,
        })
      )
      if (!outcome) return
      if (outcome.ok) {
        // Another choice made while this one was saved is on the page and not saved: no "saved".
        const settled = typedSince(value, formApi.state.values).length === 0
        restartFrom(formApi, outcome.data.data, value)
        if (settled) onSaved()
        return
      }
      if ('offline' in outcome) {
        setOffline(true)
        return
      }
      const found = outcome.problem
      // useApiMutation shows the wait next to the button.
      if (found.code === 'RATE_LIMITED') return
      if (found.code === 'VERSION_CONFLICT') {
        const current = conflictSettings(found)
        if (current) setConflict(current)
        else setProblem(found)
        return
      }
      // Suspended, closed or the role changed since the page opened: the page reads its props again.
      if (found.code === 'SHOP_NOT_ACTIVE' || found.code === 'FORBIDDEN') {
        router.reload()
        return
      }
      if (found.errors?.length) {
        report.failed(formApi, applyServerErrors(formApi, found, KNOWN))
      } else {
        setProblem(found)
      }
    },
  })

  const mode = useStore(form.store, (state) => state.values.fulfillment_mode)
  const edited = useStore(form.store, (state) => !state.isDefaultValue)
  const step = sectionStep({
    from: base,
    newest,
    edited,
    differs: () => changedCourierSettings(base, newest).length > 0,
  })
  if (step !== 'stay') setBase(newest)
  if (step === 'restart') setRestart(valuesFrom(newest, accounts))
  useEffect(() => {
    if (restart) form.reset(restart)
  }, [restart, form])
  const choices = courierModeChoices(base.fulfillment_mode, accounts)
  const listed = accountsForMode(mode, accounts)
  const blocked = mutation.pending || reloading || mutation.retryIn > 0
  const changed = conflict ? changedCourierSettings(base, conflict) : []

  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void form.handleSubmit()
      }}
    >
      <ErrorSummary form={form} summary={report.summary} summaryRef={report.summaryRef} />
      {!settings.is_enabled && (
        <Alert role="status">
          <AlertDescription>{t('seller.shipping.courier.booking_off')}</AlertDescription>
        </Alert>
      )}
      {savedUnusable && (
        <Alert role="status">
          <AlertDescription>{t('seller.shipping.courier.saved_account_unusable')}</AlertDescription>
        </Alert>
      )}
      <form.Field name="fulfillment_mode">
        {(field) => {
          const messages = messagesOf(field.state.meta.errors)
          return (
            <fieldset
              id={MODE_GROUP_ID}
              tabIndex={-1}
              className="space-y-3 outline-none"
              aria-describedby={messages.length > 0 ? `${MODE_GROUP_ID}-error` : undefined}
            >
              <legend className="sr-only">{t('seller.shipping.courier.mode_legend')}</legend>
              {choices.map((choice) => {
                const id = `${MODE_GROUP_ID}-${choice.mode}`
                const unavailable = choice.enabled ? undefined : MODE_UNAVAILABLE[choice.mode]
                return (
                  <label
                    key={choice.mode}
                    htmlFor={id}
                    className="has-[:checked]:border-foreground has-[:checked]:bg-muted/40 has-[:focus-visible]:ring-ring/50 has-[:disabled]:text-muted-foreground grid min-h-11 cursor-pointer grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 rounded-lg border p-3 text-sm has-[:disabled]:cursor-not-allowed has-[:focus-visible]:ring-3"
                  >
                    <input
                      id={id}
                      type="radio"
                      name="courier-mode"
                      value={choice.mode}
                      checked={field.state.value === choice.mode}
                      disabled={!choice.enabled}
                      aria-describedby={`${id}-help`}
                      onChange={() => {
                        onEdited()
                        field.handleChange(choice.mode)
                        form.setFieldValue('default_account_id', startingAccount(choice.mode))
                        form.setFieldMeta('default_account_id', (meta) => ({
                          ...meta,
                          errorMap: {},
                        }))
                      }}
                      className="accent-primary row-span-2 mt-0.5 size-4 shrink-0"
                    />
                    <span className="font-medium">{t(MODE_LABEL[choice.mode])}</span>
                    <span id={`${id}-help`}>{t(unavailable ?? MODE_HELP[choice.mode])}</span>
                  </label>
                )
              })}
              <FormFieldError id={`${MODE_GROUP_ID}-error`} messages={messages} />
            </fieldset>
          )
        }}
      </form.Field>
      {mode !== 'manual' && (
        <form.Field name="default_account_id">
          {(field) => (
            <ChoiceField
              id={DEFAULT_ACCOUNT_ID}
              label={t('seller.shipping.courier.default_account')}
              placeholder={t('seller.shipping.courier.default_account_placeholder')}
              value={field.state.value}
              options={listed.map((account) => ({ value: account.id, label: account.name }))}
              errors={field.state.meta.errors}
              onChange={(next) => {
                onEdited()
                field.handleChange(next)
              }}
            />
          )}
        </form.Field>
      )}
      {conflict && (
        <Alert ref={conflictRef} tabIndex={-1} role="alert" className="outline-none">
          <AlertTitle>{t('seller.shipping.courier.conflict_title')}</AlertTitle>
          <AlertDescription>
            <p>{t('seller.shipping.courier.conflict_body')}</p>
            {changed.length > 0 ? (
              <>
                <p>{t('seller.shipping.courier.conflict_fields')}</p>
                <ul className="ml-4 list-disc">
                  {changed.map((member) => (
                    <li key={member}>{t(CHANGED_LABEL[member])}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p>{t('seller.shipping.courier.conflict_elsewhere')}</p>
            )}
            <div className="mt-2 flex flex-col gap-3 sm:flex-row">
              <Button
                type="submit"
                className={`h-11 w-full text-base sm:w-auto ${PENDING_BUTTON}`}
                aria-disabled={blocked || undefined}
                aria-describedby={mutation.retryIn > 0 ? RATE_LIMIT_ID : undefined}
              >
                {t('seller.shipping.courier.conflict_keep')}
              </Button>
              <Button
                type="button"
                variant="outline"
                className={`h-11 w-full text-base sm:w-auto ${PENDING_BUTTON}`}
                aria-disabled={blocked || undefined}
                onClick={() => {
                  if (blocked) return
                  setProblem(null)
                  setOffline(false)
                  report.clear()
                  restartFrom(form, conflict)
                  onDiscarded()
                }}
              >
                {t('seller.shipping.courier.conflict_discard')}
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      )}
      <ProblemAlert problem={problem} offline={offline} />
      {!conflict && (
        <Button
          type="submit"
          className={`h-11 w-full text-base sm:w-auto ${PENDING_BUTTON}`}
          aria-disabled={blocked || undefined}
          aria-describedby={mutation.retryIn > 0 ? RATE_LIMIT_ID : undefined}
        >
          {mutation.pending
            ? t('seller.shipping.courier.saving')
            : t('seller.shipping.courier.save')}
        </Button>
      )}
      <RateLimitNotice id={RATE_LIMIT_ID} seconds={mutation.retryIn} />
    </form>
  )
}
