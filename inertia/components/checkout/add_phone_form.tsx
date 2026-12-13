import { useState } from 'react'
import { useForm } from '@tanstack/react-form'
import type { Problem } from '@shared/api/problem'
import { ACCOUNT_LIMITS } from '@shared/constants/limits'
import { toNepalMobileE164 } from '@shared/format/phone'
import { sessionEnded } from '@shared/ui/checkout_review'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useErrorReport } from '~/hooks/use_error_report'
import { retryWhileSignedIn } from '~/lib/fresh_session'
import { applyServerErrors, changeAndRecheck, PENDING_BUTTON, TOUCH_BUTTON } from '~/lib/forms'
import { t as accountText } from '~/lib/i18n'
import { t } from '~/lib/checkout_text'
import { Button } from '~/components/ui/button'
import { NepalPhoneInput } from '~/components/forms/nepal_phone_input'
import { ErrorSummary } from '~/components/forms/error_summary'
import { ProblemAlert } from '~/components/forms/problem_alert'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'

/*
 * "Add your mobile number" on the checkout page (`updateMe`, docs/06 §13.3; 01
 * AC-FR-CHK-001-2, AC-FR-IAM-001-5; 02 J-05 "Validation" row; R1-S part 4g-ii):
 * an account made before the number was required has none, and the order needs
 * one, so the page asks before the address and the review. It sends `{ phone }`
 * as the profile form does (`ProfileForm`): the same client rule
 * (`toNepalMobileE164`, at most `ACCOUNT_LIMITS.phoneInput` characters), the same
 * E.164 body, the same handling of a 422 and of `RATE_LIMITED`. The number can
 * be changed later on `/account`, not removed.
 *
 * `onSaved` hands the page the outcome; it reloads `account`, which then says
 * the account has a number. The form pattern of docs/08 §7.1: the rule runs on
 * blur and submit, a failed submit keeps the value, any other problem shows
 * above the button with its reference. `updateMe` still needs an account, so a
 * session that ended answers it 401 (or 403 for a stale token, which goes out once
 * more if a reload of `account` finds the session alive, `retryWhileSignedIn`): the
 * form does not visit the sign-in page itself (`signInOnUnauthenticated: false`) but hands the
 * page `onSessionEnded`, which keeps its draft and says why the customer must sign
 * in (07 §3.3, 08 §7.1 "Session expiry"; R1-S part 4g-iii-b).
 */
const FIELDS = [{ name: 'phone', id: 'checkout-phone' }] as const
const KNOWN = new Set<string>(FIELDS.map((field) => field.name))
const RATE_LIMIT_ID = 'checkout-phone-rate-limit'

// An empty field fails the same rule: the number is required here.
function phoneError(value: string) {
  return value.length <= ACCOUNT_LIMITS.phoneInput.max && toNepalMobileE164(value) !== null
    ? undefined
    : accountText('account.profile.phone_rule')
}

export function AddPhoneForm({
  onSaved,
  onSessionEnded,
}: {
  onSaved: () => void
  onSessionEnded: () => void
}) {
  const mutation = useApiMutation({ signInOnUnauthenticated: false })
  const report = useErrorReport(FIELDS)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [offline, setOffline] = useState(false)

  const form = useForm({
    defaultValues: { phone: '' },
    // Submit re-runs every validator on the current values (docs/09 §13.5).
    canSubmitWhenInvalid: true,
    onSubmitInvalid: ({ formApi }) => {
      setProblem(null)
      setOffline(false)
      report.failed(formApi)
    },
    onSubmit: async ({ value, formApi }) => {
      if (mutation.pending) return
      setProblem(null)
      setOffline(false)
      report.clear()
      const phone = value.phone.trim()
      // E.164 when the shared rule reads it; anything else goes as typed, for the server to refuse.
      const body = { phone: toNepalMobileE164(phone) ?? phone }
      // A 403 for a stale token goes out once more if the account is still there (07 §3.3).
      const outcome = await mutation.run(
        retryWhileSignedIn(() => client.request('updateMe', { body, timeout: 30_000 }))
      )
      if (!outcome) return
      if (outcome.ok) {
        onSaved()
        return
      }
      if ('offline' in outcome) {
        setOffline(true)
        return
      }
      // useApiMutation shows the wait next to the button.
      if (outcome.problem.code === 'RATE_LIMITED') return
      // The account is gone: the page keeps its draft and asks the customer to sign in again.
      if (sessionEnded(outcome.problem)) {
        onSessionEnded()
        return
      }
      if (outcome.problem.errors?.length) {
        report.failed(formApi, applyServerErrors(formApi, outcome.problem, KNOWN))
      } else {
        setProblem(outcome.problem)
      }
    },
  })

  const blocked = mutation.pending || mutation.retryIn > 0

  return (
    <section aria-labelledby="checkout-phone-heading" className="space-y-4">
      <h3 id="checkout-phone-heading" className="text-base font-semibold">
        {t('checkout.page.phone.heading')}
      </h3>
      <p>{t('checkout.page.phone.body')}</p>
      <form
        className="space-y-5"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          void form.handleSubmit()
        }}
      >
        <ErrorSummary form={form} summary={report.summary} summaryRef={report.summaryRef} />
        <form.Field name="phone" validators={{ onBlur: ({ value }) => phoneError(value) }}>
          {(field) => (
            <NepalPhoneInput
              id="checkout-phone"
              label={accountText('account.profile.phone')}
              description={accountText('account.profile.phone_help_none')}
              value={field.state.value}
              errors={field.state.meta.errors}
              onChange={(value) => changeAndRecheck(field, value)}
              onBlur={field.handleBlur}
            />
          )}
        </form.Field>
        <ProblemAlert problem={problem} offline={offline} />
        <div className="space-y-2">
          {/* aria-disabled, not disabled, while busy: it keeps focus (08 §7.1). */}
          <Button
            type="submit"
            className={`${TOUCH_BUTTON} w-full sm:w-auto ${PENDING_BUTTON}`}
            aria-disabled={blocked || undefined}
            aria-describedby={mutation.retryIn > 0 ? RATE_LIMIT_ID : undefined}
          >
            {mutation.pending
              ? t('checkout.page.phone.submitting')
              : t('checkout.page.phone.submit')}
          </Button>
          <RateLimitNotice id={RATE_LIMIT_ID} seconds={mutation.retryIn} />
        </div>
      </form>
    </section>
  )
}
