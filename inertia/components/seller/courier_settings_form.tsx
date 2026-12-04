import { useEffect, useRef, useState } from 'react'
import { useForm, useStore } from '@tanstack/react-form'
import { router } from '@inertiajs/react'
import type { Problem } from '@shared/api/problem'
import {
  accountsForMode,
  courierModeChoices,
  initialDefaultAccount,
  logisticsSettingsBody,
  type FulfillmentMode,
} from '@shared/ui/courier_settings'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useErrorReport } from '~/hooks/use_error_report'
import { applyServerErrors, PENDING_BUTTON } from '~/lib/forms'
import { t } from '~/lib/i18n'
import { Alert, AlertDescription, AlertTitle } from '~/components/ui/alert'
import { Button } from '~/components/ui/button'
import { ChoiceField } from '~/components/forms/choice_field'
import { ErrorSummary } from '~/components/forms/error_summary'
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
 * A 412 keeps the choice and offers "Keep my changes" (the same values on the version
 * saved now) and "Discard mine and reload" (docs/08 §7.1). A 422 shows under its field and
 * moves focus there; a refusal of the shop's status or the caller's role reads the page
 * again. The page mounts the form per settings version (`key`), so a reload after a save,
 * a discard or a disabled default account starts it from what is saved; `onSaved`,
 * `onDiscarded` and `onEdited` let the page say "saved" and move focus to what outlives
 * the form (08 §7.3 rule 1). While staff have switched the shop's courier booking off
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
  const savedMode = asMode(settings.fulfillment_mode)
  // The saved account is out of use: a courier mode whose account is not among those it lists.
  const savedUnusable =
    savedMode !== 'manual' &&
    !accountsForMode(savedMode, accounts).some(
      (account) => account.id === settings.default_account_id
    )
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
    initialDefaultAccount(mode, mode === savedMode ? settings.default_account_id : null, accounts)

  const form = useForm({
    defaultValues: {
      fulfillment_mode: savedMode,
      default_account_id: startingAccount(savedMode),
    } as Values,
    canSubmitWhenInvalid: true,
    onSubmitInvalid: ({ formApi }) => {
      setProblem(null)
      setOffline(false)
      report.failed(formApi)
    },
    onSubmit: async ({ value, formApi }) => {
      if (mutation.pending || mutation.retryIn > 0) return
      setProblem(null)
      setOffline(false)
      report.clear()
      const version = conflict?.version ?? settings.version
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
        setConflict(null)
        onSaved()
        router.reload({ only: ['logistics'] })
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
  const choices = courierModeChoices(settings.fulfillment_mode, accounts)
  const listed = accountsForMode(mode, accounts)
  const blocked = mutation.pending || mutation.retryIn > 0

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
                    className="has-[:checked]:border-primary has-[:checked]:bg-muted/40 has-[:focus-visible]:ring-ring/50 has-[:disabled]:text-muted-foreground grid min-h-11 cursor-pointer grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 rounded-lg border p-3 text-sm has-[:disabled]:cursor-not-allowed has-[:focus-visible]:ring-3"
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
              {messages.length > 0 && (
                <p id={`${MODE_GROUP_ID}-error`} className="text-destructive text-sm">
                  {messages.join(' ')}
                </p>
              )}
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
              triggerClassName="h-11"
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
                  onDiscarded()
                  router.reload({ only: ['logistics'] })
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
