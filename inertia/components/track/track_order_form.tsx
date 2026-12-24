import { useEffect, useRef, useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { router } from '@inertiajs/react'
import type { Problem } from '@shared/api/problem'
import { ACCOUNT_LIMITS } from '@shared/constants/limits'
import { normalizeOrderNumber, ORDER_NUMBER_PATTERN } from '@shared/constants/orders'
import { toNepalMobileE164 } from '@shared/format/phone'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useErrorReport } from '~/hooks/use_error_report'
import { applyServerErrors, changeAndRecheck, PENDING_BUTTON, TOUCH_BUTTON } from '~/lib/forms'
import { retryForGuest } from '~/lib/guest_session'
import { t } from '~/lib/track_text'
import { Alert, AlertDescription } from '~/components/ui/alert'
import { Button } from '~/components/ui/button'
import { TextField } from '~/components/forms/text_field'
import { NepalPhoneInput } from '~/components/forms/nepal_phone_input'
import { ErrorSummary } from '~/components/forms/error_summary'
import { ProblemAlert } from '~/components/forms/problem_alert'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'

/*
 * "Track an order" on `/track` (`lookupOrder`, name proposed; 01 §4.7, 07 §4.6; 02
 * J-07 step 1; docs/08 §7.1; R1-S part 5a): a guest finds an order with its number
 * and the mobile number given at checkout. The form pattern of docs/08 §7.1, as
 * the other forms have it: the client rules mirror the server's and run on blur
 * and submit (the number's shape, `ORDER_NUMBER_PATTERN` after trimming and
 * upper-casing, and the shared Nepal mobile rule), a failed submit keeps both
 * values and focuses the only invalid field or the error summary, and the body
 * is the normalised number and the phone in E.164 (`toNepalMobileE164`). The
 * number's field asks the phone keyboard for capitals, and has no autofill and
 * no spelling marks. `initialNumber` is what the number's field starts with,
 * from the address `/track/{number}`; the customer can change it, and nothing
 * moves focus.
 *
 * The answers of `lookupOrder`:
 * - 200: the page goes to the `url` the server gives, `/track/{number}`, with a
 *   visit, so focus moves to its heading (`useHeadingFocus`, 08 §9.1), also when
 *   the form is already at that address, since the page component changes. The
 *   button stays blocked, as while the lookup is sent, until that visit
 *   finishes, so a second press cannot spend another lookup point.
 * - 404 `NOT_FOUND`: one message for an unknown number, a wrong phone and an
 *   account's order, the server's own `detail`, under the form and focused so a
 *   screen reader reads it. It says nothing about which part was wrong.
 * - 429 `RATE_LIMITED`: the wait next to the button, which stays disabled until
 *   it ends (`useApiMutation`, `RateLimitNotice`).
 * - 422: on the fields of its paths (`order_number`, `phone`).
 * - Anything else above the button with its reference; offline says so. Nothing
 *   here visits the sign-in page: a guest has no account, so a 401 is a problem
 *   to show, not a login to ask for.
 */
const FIELDS = [
  { name: 'order_number', id: 'track-number' },
  { name: 'phone', id: 'track-phone' },
] as const
const KNOWN = new Set<string>(FIELDS.map((field) => field.name))
const RATE_LIMIT_ID = 'track-rate-limit'
const MISS_ID = 'track-miss'

function numberError(value: string) {
  return ORDER_NUMBER_PATTERN.test(normalizeOrderNumber(value))
    ? undefined
    : t('track.form.number_rule')
}

// An empty field fails the same rule: the number is required here.
function phoneError(value: string) {
  return value.length <= ACCOUNT_LIMITS.phoneInput.max && toNepalMobileE164(value) !== null
    ? undefined
    : t('track.form.phone_rule')
}

export function TrackOrderForm({ initialNumber }: { initialNumber: string }) {
  const mutation = useApiMutation({ signInOnUnauthenticated: false })
  const report = useErrorReport(FIELDS)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [offline, setOffline] = useState(false)
  // The server's words for a lookup that found nothing; cleared by the next submit.
  const [miss, setMiss] = useState<string | null>(null)
  const missRef = useRef<HTMLDivElement>(null)
  // From a 200 until the visit to its page finishes: the state blocks the button, the ref a second submit.
  const [opening, setOpening] = useState(false)
  const openingRef = useRef(false)

  useEffect(() => {
    if (miss) missRef.current?.focus()
  }, [miss])

  const form = useForm({
    defaultValues: { order_number: initialNumber, phone: '' },
    // Submit re-runs every validator on the current values (docs/09 §13.5).
    canSubmitWhenInvalid: true,
    onSubmitInvalid: ({ formApi }) => {
      setProblem(null)
      setOffline(false)
      setMiss(null)
      report.failed(formApi)
    },
    onSubmit: async ({ value, formApi }) => {
      if (mutation.pending || openingRef.current) return
      setProblem(null)
      setOffline(false)
      setMiss(null)
      report.clear()
      const phone = value.phone.trim()
      // The normalised number and E.164 when the shared rules read them; anything else goes as typed, for the server to refuse.
      const body = {
        order_number: normalizeOrderNumber(value.order_number),
        phone: toNepalMobileE164(phone) ?? phone,
      }
      const outcome = await mutation.run(
        retryForGuest(true, () => client.request('lookupOrder', { body, timeout: 30_000 }))
      )
      if (!outcome) return
      if (outcome.ok) {
        openingRef.current = true
        setOpening(true)
        router.visit(outcome.data.data.url, {
          onFinish: () => {
            openingRef.current = false
            setOpening(false)
          },
        })
        return
      }
      if ('offline' in outcome) {
        setOffline(true)
        return
      }
      // useApiMutation shows the wait next to the button.
      if (outcome.problem.code === 'RATE_LIMITED') return
      if (outcome.problem.code === 'NOT_FOUND') {
        setMiss(outcome.problem.detail ?? outcome.problem.title)
        return
      }
      if (outcome.problem.errors?.length) {
        report.failed(formApi, applyServerErrors(formApi, outcome.problem, KNOWN))
      } else {
        setProblem(outcome.problem)
      }
    },
  })

  const busy = mutation.pending || opening
  const blocked = busy || mutation.retryIn > 0

  return (
    <form
      className="space-y-5"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void form.handleSubmit()
      }}
    >
      <ErrorSummary form={form} summary={report.summary} summaryRef={report.summaryRef} />
      <form.Field name="order_number" validators={{ onBlur: ({ value }) => numberError(value) }}>
        {(field) => (
          <TextField
            id="track-number"
            label={t('track.form.number')}
            description={t('track.form.number_help')}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            value={field.state.value}
            errors={field.state.meta.errors}
            onChange={(value) => changeAndRecheck(field, value)}
            onBlur={field.handleBlur}
          />
        )}
      </form.Field>
      <form.Field name="phone" validators={{ onBlur: ({ value }) => phoneError(value) }}>
        {(field) => (
          <NepalPhoneInput
            id="track-phone"
            label={t('track.form.phone')}
            description={t('track.form.phone_help')}
            value={field.state.value}
            errors={field.state.meta.errors}
            onChange={(value) => changeAndRecheck(field, value)}
            onBlur={field.handleBlur}
          />
        )}
      </form.Field>
      {miss ? (
        <Alert id={MISS_ID} ref={missRef} tabIndex={-1} role="alert" variant="destructive">
          <AlertDescription>{miss}</AlertDescription>
        </Alert>
      ) : null}
      <ProblemAlert problem={problem} offline={offline} />
      <div className="space-y-2">
        {/* aria-disabled, not disabled, while busy: it keeps focus (08 §7.1). */}
        <Button
          type="submit"
          className={`${TOUCH_BUTTON} w-full sm:w-auto ${PENDING_BUTTON}`}
          aria-disabled={blocked || undefined}
          aria-describedby={mutation.retryIn > 0 ? RATE_LIMIT_ID : undefined}
        >
          {busy ? t('track.form.submitting') : t('track.form.submit')}
        </Button>
        <RateLimitNotice id={RATE_LIMIT_ID} seconds={mutation.retryIn} />
      </div>
    </form>
  )
}
