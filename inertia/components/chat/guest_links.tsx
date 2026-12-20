import { ChevronLeftIcon } from 'lucide-react'
import { plainClick } from '@shared/ui/chat_thread'
import { GUEST_NAME_MAX, type FieldMessage, type FieldName } from '@shared/ui/guest_chat'
import { t } from '~/lib/chat_text'
import { cn } from '~/lib/utils'
import { Button } from '~/components/ui/button'
import { ErrorMessage } from '~/components/forms/form_field_error'

/*
 * The small controls that the guest's steps share (docs/08 §3.1 "The guest's steps in the chat
 * window"; chat part C3): "Back" above a step's heading, the link-looking button "Chatted with us
 * before? Continue that chat", and the link "Sign in" that comes back to the page. They are in the
 * window's chunk with the steps; no page imports them.
 */

// Link text has `text-link` and `underline` (docs/08 §1.3, §5.2; T-UI-003); the class list is one line.
const LINK_LOOK =
  'text-link underline underline-offset-4 focus-visible:outline-ring inline-flex min-h-11 items-center text-left text-sm focus-visible:outline-2 focus-visible:outline-offset-2'

/*
 * "Back" goes one step back, as Escape does. While a request of the step runs it is `aria-disabled`
 * and does nothing, as the buttons with a wait are, so it keeps its place and the focus (docs/08
 * §7.1) and says why it waits by looking like them.
 */
export function BackButton({ busy, onBack }: { busy: boolean; onBack: () => void }) {
  return (
    <button
      type="button"
      aria-disabled={busy || undefined}
      onClick={() => {
        if (!busy) onBack()
      }}
      className={cn(
        'hover:bg-muted focus-visible:outline-ring -ml-2 inline-flex min-h-11 items-center gap-1',
        'self-start rounded-md px-2 text-sm font-medium focus-visible:outline-2',
        'focus-visible:outline-offset-2 aria-disabled:cursor-progress aria-disabled:opacity-50'
      )}
    >
      <ChevronLeftIcon aria-hidden="true" className="size-4" />
      {t('chat.guest.back')}
    </button>
  )
}

/*
 * "Chatted with us before? Continue that chat". Like "Back" it waits while a request of a step
 * runs, `aria-disabled` and doing nothing, so that its answer cannot pull the guest out of step 3
 * or hide a field's 422 (docs/08 §3.1).
 */
export function ContinueLink({ onClick, busy }: { onClick: () => void; busy: boolean }) {
  return (
    <button
      type="button"
      aria-disabled={busy || undefined}
      onClick={() => {
        if (!busy) onClick()
      }}
      className={cn(LINK_LOOK, 'aria-disabled:cursor-progress aria-disabled:opacity-50')}
    >
      {t('chat.guest.continue')}
    </button>
  )
}

// "Sign in" comes back to the page. A plain click goes through the window, so it closes first; a new tab is the browser's own.
export function SignInLink({
  returnTo,
  onFollow,
}: {
  returnTo: string
  onFollow: (href: string) => void
}) {
  const href = `/login?return_to=${encodeURIComponent(returnTo)}`
  return (
    <a
      href={href}
      onClick={(event) => {
        if (!plainClick(event)) return
        event.preventDefault()
        onFollow(href)
      }}
      className={LINK_LOOK}
    >
      {t('chat.guest.sign_in')}
    </a>
  )
}

// The words of each message a 422 or a check puts on a field (`fieldMessages`, `shared/ui/guest_chat.ts`).
const FIELD_TEXT: Record<FieldMessage, () => string> = {
  name_rule: () => t('chat.guest.name_rule', { max: GUEST_NAME_MAX }),
  email_rule: () => t('chat.guest.email_rule'),
  age_rule: () => t('chat.guest.age_rule'),
  code_rule: () => t('chat.code.rule'),
  code_incorrect: () => t('chat.code.incorrect'),
}

export const fieldText = (message: FieldMessage) => FIELD_TEXT[message]()

// The server's 422, as the text each of the form's fields shows.
export function fieldTexts(
  messages: Partial<Record<FieldName, FieldMessage>>
): Record<string, string> {
  const texts: Record<string, string> = {}
  for (const [name, message] of Object.entries(messages)) texts[name] = fieldText(message)
  return texts
}

/*
 * A notice above a step's button (docs/08 §3.1 "Notices are announced"): a `role="alert"`, in text
 * after an icon. "Signed in meanwhile" also offers "Reload the page", which is the way on.
 */
export function FailureAlert({ message, reload = false }: { message: string; reload?: boolean }) {
  return (
    <div role="alert" className="text-destructive space-y-2 text-sm">
      <ErrorMessage message={message} />
      {reload ? (
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          onClick={() => window.location.reload()}
        >
          {t('chat.guest.reload')}
        </Button>
      ) : null}
    </div>
  )
}

// "Track an order": where a guest looks an order up again, when the one asked about is not theirs here any more.
export function TrackLink({ onFollow }: { onFollow: (href: string) => void }) {
  return (
    <a
      href="/track"
      onClick={(event) => {
        if (!plainClick(event)) return
        event.preventDefault()
        onFollow('/track')
      }}
      className={LINK_LOOK}
    >
      {t('chat.guest.order_link')}
    </a>
  )
}
