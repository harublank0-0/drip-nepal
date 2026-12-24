import { useRef, useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { router } from '@inertiajs/react'
import { toast } from 'sonner'
import type { Problem } from '@shared/api/problem'
import { SETTING_LIMITS } from '@shared/constants/limits'
import { TOTP_CODE_PATTERN, totpInput } from '@shared/constants/auth'
import {
  hasMessage,
  refusesMessage,
  requestsFor,
  SETTING_CHANGES,
  type SettingChange,
} from '@shared/ui/setting_changes'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useErrorReport } from '~/hooks/use_error_report'
import { isStepUpRefusal, useStepUp } from '~/hooks/use_step_up'
import { applyServerErrors, changeAndRecheck } from '~/lib/forms'
import { t } from '~/lib/i18n'
import { ConfirmDialog } from '~/components/common/confirm_dialog'
import { ErrorSummary } from '~/components/forms/error_summary'
import { ProblemAlert } from '~/components/forms/problem_alert'
import { StepUpField } from '~/components/forms/step_up_field'
import { TextareaField } from '~/components/forms/textarea_field'
import { TotpField } from '~/components/forms/totp_field'
import { Alert, AlertDescription } from '~/components/ui/alert'

/*
 * One change of the settings page in a `ConfirmDialog` (docs/08 §7.3 tier 1;
 * `updatePlatformSetting`, docs/06 §13.6): what it does, and the reason the
 * audit log keeps. Turning checkout off also has the message to customers, and
 * sends the switch before the message: when only the message fails, the dialog
 * says that checkout is off already and sends the message alone the next time.
 * A message that is too long is such a failure, so it never holds the switch.
 * Turning checkout on shows the code field from the start, and the code goes in
 * the body (docs/07 §3.10). Turning it off asks for none. An admin whose
 * 12-hour or 2-hour MFA has run out meanwhile gets the step-up field, as in
 * every admin dialog; where the dialog already has a code field, the page is
 * loaded again instead, and the server sends them to verify first, since one
 * code cannot be used twice.
 */
const FIELDS = [
  { name: 'value', id: 'setting-message' },
  { name: 'reason', id: 'setting-reason' },
  { name: 'totp_code', id: 'setting-totp-code' },
] as const
const KNOWN = new Set(FIELDS.map((field) => field.name))
const { min, max } = SETTING_LIMITS.reason

export function SettingDialog({
  change,
  open,
  storedMessage,
  onClose,
  onCloseAutoFocus,
}: {
  change: SettingChange
  open: boolean
  storedMessage: string
  onClose: () => void
  onCloseAutoFocus: (event: Event) => void
}) {
  const mutation = useApiMutation()
  const stepUp = useStepUp()
  const report = useErrorReport(FIELDS)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [offline, setOffline] = useState(false)
  // The keys this dialog has changed; more than none while it is open means that a later one failed.
  const done = useRef(new Set<string>())
  const [checkoutIsOff, setCheckoutIsOff] = useState(false)
  const { asksCode } = SETTING_CHANGES[change]

  const form = useForm({
    defaultValues: { value: storedMessage, reason: '', totp_code: '' },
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
      if (!(await stepUp.ready())) return
      const message = { typed: value.value, stored: storedMessage }
      for (const request of requestsFor(change, message, done.current)) {
        const outcome = await mutation.run(() =>
          client.request('updatePlatformSetting', {
            params: { key: request.key },
            body: {
              value: request.value,
              reason: value.reason.trim(),
              ...(asksCode ? { totp_code: totpInput(value.totp_code) } : {}),
            },
            timeout: 30_000,
          })
        )
        if (!outcome) return
        if (outcome.ok) {
          done.current.add(request.key)
          continue
        }
        // The switch went through and the message did not: the page behind shows it already.
        if (done.current.has('checkout_enabled')) {
          setCheckoutIsOff(true)
          router.reload({ only: ['settings'] })
        }
        if ('offline' in outcome) {
          setOffline(true)
          return
        }
        if (outcome.problem.errors?.length) {
          if (outcome.problem.errors.some((item) => item.code === 'code_incorrect')) {
            formApi.setFieldValue('totp_code', '')
          }
          report.failed(formApi, applyServerErrors(formApi, outcome.problem, KNOWN))
          return
        }
        // useApiMutation shows the wait next to the confirm button.
        if (outcome.problem.code === 'RATE_LIMITED') return
        if (asksCode && isStepUpRefusal(outcome.problem)) {
          router.reload()
          return
        }
        if (stepUp.refused(outcome.problem)) return
        setProblem(outcome.problem)
        return
      }
      toast.success(t(`admin.settings.${change}.done`))
      router.reload({ only: ['settings'] })
      close()
    },
  })

  function close() {
    form.reset()
    stepUp.reset()
    report.clear()
    setProblem(null)
    setOffline(false)
    setCheckoutIsOff(false)
    done.current.clear()
    onClose()
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close()
      }}
      title={t(`admin.settings.${change}.title`)}
      consequence={t(`admin.settings.${change}.consequence`)}
      confirmLabel={
        checkoutIsOff ? t('admin.settings.save_message') : t(`admin.settings.${change}.confirm`)
      }
      pendingLabel={t('admin.settings.saving')}
      destructive={SETTING_CHANGES[change].value === false && !checkoutIsOff}
      pending={mutation.pending || stepUp.pending}
      retryIn={Math.max(mutation.retryIn, stepUp.retryIn)}
      onConfirm={() => void form.handleSubmit()}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <ErrorSummary form={form} summary={report.summary} summaryRef={report.summaryRef} />
      {checkoutIsOff && (
        <Alert role="status">
          <AlertDescription>{t('admin.settings.checkout_off.half_done')}</AlertDescription>
        </Alert>
      )}
      {hasMessage(change) && (
        <form.Field
          name="value"
          validators={{
            onBlur: ({ value }) =>
              refusesMessage(change, value, checkoutIsOff)
                ? t('admin.settings.message.rule', { max: SETTING_LIMITS.banner.max })
                : undefined,
          }}
        >
          {(field) => (
            <TextareaField
              id="setting-message"
              label={t('admin.settings.message.label')}
              description={t('admin.settings.message.help', {
                max: SETTING_LIMITS.banner.max,
                text: t('storefront.site_banner.default'),
              })}
              value={field.state.value}
              errors={field.state.meta.errors}
              onChange={(value) => changeAndRecheck(field, value)}
              onBlur={field.handleBlur}
            />
          )}
        </form.Field>
      )}
      <form.Field
        name="reason"
        validators={{
          onBlur: ({ value }) =>
            value.trim().length < min || value.trim().length > max
              ? t('admin.settings.reason_rule', { min, max })
              : undefined,
        }}
      >
        {(field) => (
          <TextareaField
            id="setting-reason"
            label={t('admin.settings.reason')}
            description={t('common.form.permanent_note')}
            value={field.state.value}
            maxLength={max}
            errors={field.state.meta.errors}
            onChange={(value) => changeAndRecheck(field, value)}
            onBlur={field.handleBlur}
          />
        )}
      </form.Field>
      {asksCode ? (
        <form.Field
          name="totp_code"
          validators={{
            onSubmit: ({ value }) =>
              TOTP_CODE_PATTERN.test(totpInput(value)) ? undefined : t('common.step_up.code_rule'),
          }}
        >
          {(field) => (
            <TotpField
              id="setting-totp-code"
              label={t('common.step_up.code')}
              description={t('common.step_up.code_help')}
              value={field.state.value}
              errors={field.state.meta.errors}
              onChange={(value) => field.handleChange(value)}
              onBlur={field.handleBlur}
            />
          )}
        </form.Field>
      ) : (
        <StepUpField view={stepUp.view} fieldRef={stepUp.fieldRef} id="setting-step-up" />
      )}
      <ProblemAlert problem={problem} offline={offline} />
    </ConfirmDialog>
  )
}
