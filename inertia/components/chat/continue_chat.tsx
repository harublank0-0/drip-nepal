import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useForm } from '@tanstack/react-form'
import type { Problem } from '@shared/api/problem'
import {
  EMAIL_MARK,
  aroundEmail,
  cleanCode,
  cleanEmail,
  codeFits,
  emailFits,
  fieldMessages,
  gotNoAnswer,
  guestMeaning,
  guestPress,
  readsBeforeNo,
  type FieldMessage,
  type FieldName,
  type GuestStep,
} from '@shared/ui/guest_chat'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useStepFailure } from '~/hooks/use_guest_steps'
import { useErrorReport } from '~/hooks/use_error_report'
import { pressIo } from '~/lib/guest_press'
import { changeAndRecheck, PENDING_BUTTON, showServerErrors, TOUCH_BUTTON } from '~/lib/forms'
import { t } from '~/lib/chat_text'
import { Button } from '~/components/ui/button'
import { ErrorSummary } from '~/components/forms/error_summary'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
import { TextField } from '~/components/forms/text_field'
import { FailureAlert } from '~/components/chat/failure_alert'
import { BackButton, fieldTexts, SignInLink } from '~/components/chat/guest_links'

/*
 * Steps 3 and 4 of a guest's chat, "Continue an earlier chat" and "Enter the code" (docs/08 §3.1
 * "The guest's steps in the chat window", §4.3 `ContinueChat`, §7.1; docs/09 §13.12 rule 14; 02
 * J-22 step 7; chat part C3; T-UI-075). A guest who chatted elsewhere asks for a 6-digit code by
 * email (`requestChatCode`) and enters it here (`verifyChatCode`), and every guest chat under
 * that address opens on this device. It is used in the chat window and on the guest's Messages
 * page, so it knows nothing of a conversation: it reports success (`onVerified`) and its caller
 * reads what is there, and `checkOpened` is the caller's way to look.
 *
 * Which step shows is the caller's (`step`, `codeKind`), since the window's Back and Escape lead
 * from step 4 to 3 and from 3 to the step that opened it, and the page's close the steps. Each
 * step's heading takes the focus when it shows. The email is the caller's too (`email`,
 * `onEmail`): it is shared with step 2 of the window, and a new one takes the place of the last.
 *
 * - Step 3: the email, then "Send code" (`requestChatCode`), whatever the address: the answer
 *   never says whether chats exist. "I already have a code" checks the typed email as a submit
 *   does and opens step 4 for it with no request, so a guest who has a code in hand never has to
 *   ask for another, which would end it; it sends nothing, so it stays usable while "Send code"
 *   waits for a 429.
 * - Step 4: the code is one field (`inputmode="numeric"`, `autocomplete="one-time-code"`) that
 *   takes a pasted code; spaces in it are dropped before it is sent. "Open my chats" sends it.
 *   "Send a new code" asks again for the same email and empties the field. Each button has its own
 *   `useApiMutation`, so the wait of one never stops the other.
 * - A code that does not work, for whatever reason, is one message ("That code didn't work. …").
 *   A try that got no answer may have used the code up, so before the window says that a code did
 *   not work, it looks whether the chats are there (`checkOpened`), and goes on as after the right
 *   code when they are.
 * - A press that is refused is sent again once as rule 14 says (`guestPress`); two refusals of a
 *   request for a code say that the browser keeps no cookies.
 * - A notice above a button is a `role="alert"`. "Chats in your account show once you sign in." is
 *   shown in the window only, since the Messages page has its line of its own (`place`).
 * - The headings are `h3` under the window's title and `h2` under the Messages page's `h1`
 *   (`headingLevel`), so no level is skipped (docs/08 §9, SC 1.3.1).
 */
const WRITE_TIMEOUT_MS = 30_000

// What a step says above its button when a request did not go through.
type CodeFailure = 'retry' | 'cookies' | 'paused' | 'signed_in' | 'gone'

const FAILURE_TEXT: Record<CodeFailure, () => string> = {
  retry: () => t('chat.code.failed'),
  cookies: () => t('chat.guest.cookies'),
  paused: () => t('chat.composer.paused'),
  signed_in: () => t('chat.guest.signed_in'),
  gone: () => t('chat.code.gone'),
}

type Answer =
  | { kind: 'done' }
  | { kind: 'fields'; messages: Partial<Record<FieldName, FieldMessage>> }
  | { kind: 'other' }

export type HeadingLevel = 'h2' | 'h3'

// Where the component is: the chat window, which shows the sign-in line, or the guest's Messages page.
export type ContinuePlace =
  | { where: 'window'; returnTo: string; onFollow: (href: string) => void }
  | { where: 'messages' }

export function ContinueChat({
  step,
  codeKind,
  email,
  onEmail,
  place,
  shopSlug,
  checkOpened,
  onAsked,
  onHaveCode,
  onUnusable,
  onVerified,
  onBack,
  onBusy,
  headingLevel = 'h3',
}: {
  step: Extract<GuestStep, 'email' | 'code'>
  // How step 4 was opened: after a request for a code, or by "I already have a code".
  codeKind: 'asked' | 'have'
  email: string
  onEmail: (email: string) => void
  place: ContinuePlace
  // The shop whose list the read after a 403 asks for; none on the Messages page.
  shopSlug?: string
  // Whether the guest's chats are there now, for a try of a code that got no answer.
  checkOpened: () => Promise<boolean>
  // A code was asked for (step 3 to 4, or a new code in step 4).
  onAsked: () => void
  onHaveCode: () => void
  // A try of a code that the server no longer knows a browser for: back to step 3.
  onUnusable: () => void
  // The right code. The caller reads the conversations.
  onVerified: () => void
  onBack: () => void
  // A request of the steps runs, so the caller's Back and Escape wait for it.
  onBusy?: (busy: boolean) => void
  // The level of each step's heading: under the window's title, or under a page's `h1`.
  headingLevel?: HeadingLevel
}) {
  const ask = useApiMutation({ signInOnUnauthenticated: false })
  const open = useApiMutation({ signInOnUnauthenticated: false })
  // One notice for the component, above the button of the step: each request clears it as it
  // starts and replaces it, and a step change clears it, but for `gone` (`useStepFailure`).
  const [failure, setFailure] = useStepFailure<CodeFailure>(step)
  // The list is read before a try of a code is said not to have worked.
  const [checking, setChecking] = useState(false)
  const earlierWithoutAnswer = useRef(false)
  const mounted = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const busy = ask.pending || open.pending || checking
  useEffect(() => {
    onBusy?.(busy)
    return () => onBusy?.(false)
  }, [busy, onBusy])

  // The failure of a request that is neither a field's nor a wait: the words a step says above its button.
  function refusedWith(call: 'request_code' | 'verify_code', problem: Problem): Answer {
    const meaning = guestMeaning(call, problem)
    if (meaning === 'fields') return { kind: 'fields', messages: fieldMessages(problem) }
    // `wait` shows its own time next to the button that was pressed.
    if (meaning === 'paused') setFailure('paused')
    else if (meaning === 'signed_in') setFailure('signed_in')
    else if (meaning !== 'wait') setFailure('retry')
    return { kind: 'other' }
  }

  async function requestCode(address: string): Promise<Answer> {
    setFailure(null)
    const request = () =>
      client.request('requestChatCode', {
        body: { email: cleanEmail(address) },
        timeout: WRITE_TIMEOUT_MS,
      })
    const pressed = guestPress({
      call: 'request_code',
      send: request,
      io: pressIo(shopSlug, () => !mounted.current),
    })
    const outcome = await ask.run(pressed.run)
    if (outcome === null) return { kind: 'other' }
    if (outcome.ok) return { kind: 'done' }
    if ('offline' in outcome) {
      setFailure('retry')
      return { kind: 'other' }
    }
    if (pressed.trail.cookies) {
      setFailure('cookies')
      return { kind: 'other' }
    }
    return refusedWith('request_code', outcome.problem)
  }

  // The chats are there after all: the answer was lost, and the try had been the right one.
  async function openedMeanwhile(): Promise<boolean> {
    setChecking(true)
    const there = await checkOpened()
    if (mounted.current) setChecking(false)
    return there
  }

  async function tryCode(address: string, typed: string): Promise<Answer> {
    setFailure(null)
    const request = () =>
      client.request('verifyChatCode', {
        body: { email: cleanEmail(address), code: cleanCode(typed) },
        timeout: WRITE_TIMEOUT_MS,
      })
    const pressed = guestPress({
      call: 'verify_code',
      send: request,
      io: pressIo(shopSlug, () => !mounted.current),
    })
    const outcome = await open.run(pressed.run)
    if (outcome === null) return { kind: 'other' }
    if (outcome.ok) {
      earlierWithoutAnswer.current = false
      onVerified()
      return { kind: 'done' }
    }
    // No answer is the network, a timeout, or a failure of the server that may have followed the commit.
    if ('offline' in outcome || gotNoAnswer(outcome.problem)) {
      const earlier = earlierWithoutAnswer.current
      earlierWithoutAnswer.current = true
      if (
        readsBeforeNo({ answer: 'no_answer', earlierWithoutAnswer: earlier }) &&
        (await openedMeanwhile())
      ) {
        onVerified()
        return { kind: 'done' }
      }
      setFailure('retry')
      return { kind: 'other' }
    }
    const meaning = guestMeaning('verify_code', outcome.problem)
    if (meaning === 'email_step') {
      // The server no longer knows this browser: only a new code helps, so step 3 says so.
      earlierWithoutAnswer.current = false
      setFailure('gone')
      onUnusable()
      return { kind: 'other' }
    }
    if (meaning === 'fields') {
      const messages = fieldMessages(outcome.problem)
      if (
        messages.code === 'code_incorrect' &&
        readsBeforeNo({
          answer: 'incorrect',
          earlierWithoutAnswer: earlierWithoutAnswer.current,
        }) &&
        (await openedMeanwhile())
      ) {
        earlierWithoutAnswer.current = false
        onVerified()
        return { kind: 'done' }
      }
      earlierWithoutAnswer.current = false
      return { kind: 'fields', messages }
    }
    // A try never says "cookies": a 401 or a second 403 to it keep their own meaning (rule 14).
    return refusedWith('verify_code', outcome.problem)
  }

  const signInLine =
    place.where === 'window' ? (
      <p className="flex flex-wrap items-center gap-x-2 text-sm">
        {t('chat.mine.sign_in')}
        <SignInLink returnTo={place.returnTo} onFollow={place.onFollow} />
      </p>
    ) : null

  if (step === 'email') {
    return (
      <EmailForm
        email={email}
        onEmail={onEmail}
        pending={ask.pending}
        retryIn={ask.retryIn}
        failure={failure}
        busy={busy}
        onBack={onBack}
        requestCode={requestCode}
        onAsked={onAsked}
        onHaveCode={onHaveCode}
        signInLine={signInLine}
        level={headingLevel}
      />
    )
  }
  return (
    <CodeForm
      email={email}
      codeKind={codeKind}
      ask={{ pending: ask.pending, retryIn: ask.retryIn }}
      open={{ pending: open.pending || checking, retryIn: open.retryIn }}
      failure={failure}
      busy={busy}
      onBack={onBack}
      requestCode={requestCode}
      tryCode={tryCode}
      onAsked={onAsked}
      signInLine={signInLine}
      level={headingLevel}
    />
  )
}

function EmailForm({
  email,
  onEmail,
  pending,
  retryIn,
  failure,
  busy,
  onBack,
  requestCode,
  onAsked,
  onHaveCode,
  signInLine,
  level,
}: {
  email: string
  onEmail: (email: string) => void
  pending: boolean
  retryIn: number
  failure: CodeFailure | null
  busy: boolean
  onBack: () => void
  requestCode: (email: string) => Promise<Answer>
  onAsked: () => void
  onHaveCode: () => void
  signInLine: ReactNode
  level: HeadingLevel
}) {
  const Heading = level
  const heading = useRef<HTMLHeadingElement>(null)
  const report = useErrorReport([{ name: 'email', id: 'guest-chat-code-email' }])

  // The step's heading takes the focus when it shows (docs/08 §9.1).
  useEffect(() => {
    heading.current?.focus()
  }, [])

  const form = useForm({
    defaultValues: { email },
    // Submit re-runs every validator on the current values (docs/09 §13.5).
    canSubmitWhenInvalid: true,
    onSubmitInvalid: ({ formApi }) => report.failed(formApi),
    onSubmit: async ({ value, formApi }) => {
      if (pending) return
      report.clear()
      const answer = await requestCode(value.email)
      if (answer.kind === 'done') onAsked()
      else if (answer.kind === 'fields') {
        showServerErrors(formApi, fieldTexts(answer.messages))
        report.failed(formApi)
      }
    },
  })

  // "I already have a code" checks the email as a submit does, and asks for nothing.
  function haveCode() {
    if (pending) return
    if (!emailFits(form.state.values.email)) {
      showServerErrors(form, { email: t('chat.guest.email_rule') })
      report.failed(form)
      return
    }
    report.clear()
    onHaveCode()
  }

  const blocked = pending || retryIn > 0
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
      <Heading ref={heading} tabIndex={-1} className="text-lg font-semibold">
        {t('chat.code.email_heading')}
      </Heading>
      <p className="text-sm">{t('chat.code.email_body')}</p>
      <ErrorSummary form={form} summary={report.summary} summaryRef={report.summaryRef} />
      <form.Field
        name="email"
        validators={{
          onBlur: ({ value }) => (emailFits(value) ? undefined : t('chat.guest.email_rule')),
        }}
      >
        {(field) => (
          <TextField
            id="guest-chat-code-email"
            type="email"
            label={t('chat.guest.email')}
            description={t('chat.code.email_help')}
            autoComplete="email"
            value={field.state.value}
            errors={field.state.meta.errors}
            onChange={(value) => {
              changeAndRecheck(field, value)
              onEmail(value)
            }}
            onBlur={field.handleBlur}
          />
        )}
      </form.Field>
      {failure === null ? null : (
        <FailureAlert message={FAILURE_TEXT[failure]()} reload={failure === 'signed_in'} />
      )}
      <div className="space-y-2">
        <div className="flex flex-wrap gap-2">
          {/* aria-disabled, not disabled, while busy: it keeps focus (08 §7.1). */}
          <Button
            type="submit"
            className={`${TOUCH_BUTTON} ${PENDING_BUTTON}`}
            aria-disabled={blocked || undefined}
            aria-describedby={retryIn > 0 ? 'guest-chat-code-wait' : undefined}
          >
            {pending ? t('chat.code.sending') : t('chat.code.send')}
          </Button>
          <Button
            type="button"
            variant="outline"
            className={`${TOUCH_BUTTON} aria-disabled:opacity-50`}
            aria-disabled={pending || undefined}
            onClick={haveCode}
          >
            {t('chat.code.have_code')}
          </Button>
        </div>
        <RateLimitNotice id="guest-chat-code-wait" seconds={retryIn} />
      </div>
      {signInLine}
    </form>
  )
}

function CodeForm({
  email,
  codeKind,
  ask,
  open,
  failure,
  busy,
  onBack,
  requestCode,
  tryCode,
  onAsked,
  signInLine,
  level,
}: {
  email: string
  codeKind: 'asked' | 'have'
  ask: { pending: boolean; retryIn: number }
  open: { pending: boolean; retryIn: number }
  failure: CodeFailure | null
  busy: boolean
  onBack: () => void
  requestCode: (email: string) => Promise<Answer>
  tryCode: (email: string, code: string) => Promise<Answer>
  onAsked: () => void
  signInLine: ReactNode
  level: HeadingLevel
}) {
  const Heading = level
  const heading = useRef<HTMLHeadingElement>(null)
  const report = useErrorReport([{ name: 'code', id: 'guest-chat-code' }])
  // "Send a new code" has been answered: the status line says so, politely.
  const [sentAgain, setSentAgain] = useState(false)

  // The step's heading takes the focus when it shows (docs/08 §9.1).
  useEffect(() => {
    heading.current?.focus()
  }, [])

  // The code is this form's own: it is never kept, and a new one starts empty.
  const form = useForm({
    defaultValues: { code: '' },
    canSubmitWhenInvalid: true,
    onSubmitInvalid: ({ formApi }) => report.failed(formApi),
    onSubmit: async ({ value, formApi }) => {
      if (open.pending) return
      report.clear()
      setSentAgain(false)
      const answer = await tryCode(email, value.code)
      if (answer.kind === 'fields') {
        showServerErrors(formApi, fieldTexts(answer.messages))
        report.failed(formApi)
      }
    },
  })

  async function sendAgain() {
    if (ask.pending || ask.retryIn > 0) return
    report.clear()
    // The line of the last one goes first, so that a new answer is read out again.
    setSentAgain(false)
    const answer = await requestCode(email)
    if (answer.kind !== 'done') return
    form.setFieldValue('code', '')
    form.setFieldMeta('code', (prev) => ({ ...prev, errorMap: {} }))
    setSentAgain(true)
    onAsked()
  }

  const shown = cleanEmail(email)
  const around = aroundEmail(
    codeKind === 'have'
      ? t('chat.code.have_body', { email: EMAIL_MARK })
      : t('chat.code.body', { email: EMAIL_MARK })
  )
  const openBlocked = open.pending || open.retryIn > 0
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
      <Heading ref={heading} tabIndex={-1} className="text-lg font-semibold">
        {t('chat.code.heading')}
      </Heading>
      <p className="text-sm">
        {around.before}
        <strong className="font-semibold [overflow-wrap:anywhere]">{shown}</strong>
        {around.after}
      </p>
      {/* A live region that is there before its text is: "a new code was asked for" is read out politely (08 §7.4). */}
      <p role="status" className="text-sm">
        {sentAgain ? t('chat.code.sent_again') : null}
      </p>
      <ErrorSummary form={form} summary={report.summary} summaryRef={report.summaryRef} />
      <form.Field
        name="code"
        validators={{
          onBlur: ({ value }) => (codeFits(value) ? undefined : t('chat.code.rule')),
        }}
      >
        {(field) => (
          <TextField
            id="guest-chat-code"
            label={t('chat.code.field')}
            description={t('chat.code.help')}
            autoComplete="one-time-code"
            inputMode="numeric"
            autoCapitalize="off"
            spellCheck={false}
            value={field.state.value}
            errors={field.state.meta.errors}
            onChange={(value) => changeAndRecheck(field, value)}
            onBlur={field.handleBlur}
          />
        )}
      </form.Field>
      {failure === null ? null : (
        <FailureAlert message={FAILURE_TEXT[failure]()} reload={failure === 'signed_in'} />
      )}
      <div className="space-y-3">
        <div className="space-y-2">
          <Button
            type="submit"
            className={`${TOUCH_BUTTON} w-full sm:w-auto ${PENDING_BUTTON}`}
            aria-disabled={openBlocked || undefined}
            aria-describedby={open.retryIn > 0 ? 'guest-chat-open-wait' : undefined}
          >
            {open.pending ? t('chat.code.opening') : t('chat.code.open')}
          </Button>
          <RateLimitNotice id="guest-chat-open-wait" seconds={open.retryIn} />
        </div>
        <div className="space-y-2">
          <Button
            type="button"
            variant="outline"
            className={`${TOUCH_BUTTON} w-full sm:w-auto ${PENDING_BUTTON}`}
            aria-disabled={ask.pending || ask.retryIn > 0 || undefined}
            aria-describedby={ask.retryIn > 0 ? 'guest-chat-again-wait' : undefined}
            onClick={() => void sendAgain()}
          >
            {ask.pending ? t('chat.code.sending') : t('chat.code.again')}
          </Button>
          <RateLimitNotice id="guest-chat-again-wait" seconds={ask.retryIn} />
        </div>
      </div>
      {signInLine}
    </form>
  )
}
