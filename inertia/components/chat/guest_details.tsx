import { useEffect, useRef } from 'react'
import { useForm, useStore } from '@tanstack/react-form'
import { ExternalLinkIcon } from 'lucide-react'
import type { StartGuest } from '@shared/ui/chat_thread'
import {
  EMAIL_MARK,
  GUEST_NAME_MAX,
  aroundEmail,
  cleanEmail,
  emailFits,
  guestOf,
  nameFits,
  type Kept,
} from '@shared/ui/guest_chat'
import { urlFor } from '~/client'
import type { StartAnswer, StartFailure } from '~/hooks/use_chat_conversation'
import { useErrorReport } from '~/hooks/use_error_report'
import { changeAndRecheck, PENDING_BUTTON, showServerErrors, TOUCH_BUTTON } from '~/lib/forms'
import { t as commonText } from '~/lib/i18n'
import { t } from '~/lib/chat_text'
import { Button } from '~/components/ui/button'
import { CheckboxField } from '~/components/forms/checkbox_field'
import { ErrorSummary } from '~/components/forms/error_summary'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
import { TextField } from '~/components/forms/text_field'
import { FailureAlert } from '~/components/chat/failure_alert'
import { BackButton, ContinueLink, fieldTexts, SignInLink } from '~/components/chat/guest_links'

/*
 * Step 2 of a guest's first message, "Where should the reply go?" (docs/08 §3.1 "The guest's
 * steps in the chat window", §4.3 `GuestDetails`, §7.1; docs/09 §13.12 rule 14; 02 J-22; chat part
 * C3; T-UI-075): a name, an email, the box "I'm 18 or older", and the button "Send message",
 * which sends the question of step 1 with them (`startConversation` with `guest`). It takes the
 * place of the messages and the composer in the window's own dialog, so no second dialog opens,
 * and its heading takes the focus when it shows.
 *
 * The form pattern of docs/08 §7.1, as the guest checkout has it: the rules mirror the server's
 * (`nameFits`, `emailFits`) and run on blur and on submit, a failed submit focuses the only
 * invalid field or the error summary, and the 422 of the start lands on the same fields. What is
 * typed goes to the window's steps (`onKeep`), so Back and forward keep it, and the form starts
 * from it. Once the email looks like one it is shown back, as the server will keep it (trimmed,
 * in lower case), right above the button, which it describes: a typing mistake has to be seen
 * before the first message goes, since a chat opens for whoever reads that inbox.
 *
 * A start that did not go through says why above the button, in a `role="alert"`: no answer or a
 * failure ("Not sent. Try again"), a browser that keeps no cookies, or somebody signed in on this
 * browser meanwhile (with "Reload the page"). Chat paused, a product off sale and an order that
 * takes no question are not here: the window goes back to the question and says them in place of
 * the composer. A 429 shows its wait next to the button, which stays `aria-disabled` until then.
 * No email is promised: nothing here says that the shop's answer comes by email.
 */
const FIELDS = [
  { name: 'name', id: 'guest-chat-name' },
  { name: 'email', id: 'guest-chat-email' },
  { name: 'age_confirmed', id: 'guest-chat-age' },
] as const
const CHECK_ID = 'guest-chat-check'
const RATE_LIMIT_ID = 'guest-chat-rate-limit'

const FAILURE_TEXT: Record<StartFailure, () => string> = {
  retry: () => t('chat.composer.not_sent'),
  cookies: () => t('chat.guest.cookies'),
  signed_in: () => t('chat.guest.signed_in'),
}

export function GuestDetails({
  kept,
  onKeep,
  pending,
  retryIn,
  failure,
  busy,
  onBack,
  onContinue,
  onSubmit,
  signIn,
}: {
  // What the steps hold of the name, the email and the box, which the form starts from.
  kept: Kept
  onKeep: (change: Partial<Kept>) => void
  // The start is on its way ("Sending…"), or a 429 wait of `retryIn` seconds runs.
  pending: boolean
  retryIn: number
  failure: StartFailure | null
  // A request of a step runs: "Back" waits for its answer.
  busy: boolean
  onBack: () => void
  onContinue: () => void
  // Sends the start; it never throws, and answers `fields` for a 422 on the form's fields.
  onSubmit: (guest: StartGuest) => Promise<StartAnswer>
  signIn: { returnTo: string; onFollow: (href: string) => void }
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  const report = useErrorReport(FIELDS)

  // The step's heading takes the focus when it shows (docs/08 §9.1).
  useEffect(() => {
    heading.current?.focus()
  }, [])

  const form = useForm({
    defaultValues: { name: kept.name, email: kept.email, age_confirmed: kept.ageConfirmed },
    // Submit re-runs every validator on the current values (docs/09 §13.5).
    canSubmitWhenInvalid: true,
    onSubmitInvalid: ({ formApi }) => report.failed(formApi),
    onSubmit: async ({ value, formApi }) => {
      if (pending) return
      report.clear()
      const answer = await onSubmit(
        guestOf({ name: value.name, email: value.email, ageConfirmed: value.age_confirmed })
      )
      if (answer.kind === 'fields') {
        showServerErrors(formApi, fieldTexts(answer.messages))
        report.failed(formApi)
      }
    },
  })

  const typed = useStore(form.store, (state) => state.values.email)
  const shown = emailFits(typed) ? cleanEmail(typed) : null
  // The address sits in the message as a mark, so that it can be set in bold.
  const around = aroundEmail(t('chat.guest.check_email', { email: EMAIL_MARK }))
  const blocked = pending || retryIn > 0
  const describedBy = [shown === null ? null : CHECK_ID, retryIn > 0 ? RATE_LIMIT_ID : null]
    .filter(Boolean)
    .join(' ')

  return (
    <form
      className="flex flex-col gap-5 p-4"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void form.handleSubmit()
      }}
    >
      <BackButton busy={busy} onBack={onBack} />
      <h3 ref={heading} tabIndex={-1} className="text-lg font-semibold">
        {t('chat.guest.heading')}
      </h3>
      <ErrorSummary form={form} summary={report.summary} summaryRef={report.summaryRef} />
      <form.Field
        name="name"
        validators={{
          onBlur: ({ value }) =>
            nameFits(value) ? undefined : t('chat.guest.name_rule', { max: GUEST_NAME_MAX }),
        }}
      >
        {(field) => (
          <TextField
            id="guest-chat-name"
            label={t('chat.guest.name')}
            autoComplete="name"
            value={field.state.value}
            errors={field.state.meta.errors}
            onChange={(value) => {
              changeAndRecheck(field, value)
              onKeep({ name: value })
            }}
            onBlur={field.handleBlur}
          />
        )}
      </form.Field>
      <form.Field
        name="email"
        validators={{
          onBlur: ({ value }) => (emailFits(value) ? undefined : t('chat.guest.email_rule')),
        }}
      >
        {(field) => (
          <TextField
            id="guest-chat-email"
            type="email"
            label={t('chat.guest.email')}
            description={t('chat.guest.email_help')}
            autoComplete="email"
            value={field.state.value}
            errors={field.state.meta.errors}
            onChange={(value) => {
              changeAndRecheck(field, value)
              onKeep({ email: value })
            }}
            onBlur={field.handleBlur}
          />
        )}
      </form.Field>
      <form.Field
        name="age_confirmed"
        validators={{
          onBlur: ({ value }) => (value ? undefined : t('chat.guest.age_rule')),
        }}
      >
        {(field) => (
          <CheckboxField
            id="guest-chat-age"
            label={t('chat.guest.age')}
            checked={field.state.value}
            errors={field.state.meta.errors}
            onChange={(value) => {
              changeAndRecheck(field, value)
              onKeep({ ageConfirmed: value })
            }}
            onBlur={field.handleBlur}
          />
        )}
      </form.Field>
      {shown === null ? null : (
        <p id={CHECK_ID} className="text-sm">
          {around.before}
          <strong className="font-semibold [overflow-wrap:anywhere]">{shown}</strong>
          {around.after}
        </p>
      )}
      {failure === null ? null : (
        <FailureAlert message={FAILURE_TEXT[failure]()} reload={failure === 'signed_in'} />
      )}
      <div className="space-y-2">
        {/* aria-disabled, not disabled, while busy: it keeps focus (08 §7.1). */}
        <Button
          type="submit"
          className={`${TOUCH_BUTTON} w-full sm:w-auto ${PENDING_BUTTON}`}
          aria-disabled={blocked || undefined}
          aria-describedby={describedBy || undefined}
        >
          {pending ? t('chat.guest.sending') : t('chat.guest.send')}
        </Button>
        <RateLimitNotice id={RATE_LIMIT_ID} seconds={retryIn} />
      </div>
      <p className="text-muted-foreground text-sm">
        {t('chat.guest.accept')}{' '}
        <a
          href={urlFor('legal.document', { documentSlug: 'privacy' })}
          target="_blank"
          rel="noopener noreferrer"
          className="text-link inline-flex items-center gap-1 font-medium underline underline-offset-4"
        >
          {t('chat.guest.accept_link')}
          <ExternalLinkIcon aria-hidden="true" className="size-3.5" />
          <span className="sr-only">{commonText('common.new_tab')}</span>
        </a>
      </p>
      <div className="flex flex-col items-start">
        <ContinueLink onClick={onContinue} busy={busy} />
        <p className="flex flex-wrap items-center gap-x-2 text-sm">
          {t('chat.guest.have_account')}
          <SignInLink returnTo={signIn.returnTo} onFollow={signIn.onFollow} />
        </p>
      </div>
    </form>
  )
}
