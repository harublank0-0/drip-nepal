import { useEffect, useRef, useState, type RefObject } from 'react'
import { closeShows, guestPress } from '@shared/ui/guest_chat'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { pressIo } from '~/lib/guest_press'
import { t } from '~/lib/chat_text'
import { ConfirmDialog } from '~/components/common/confirm_dialog'
import { FailureAlert } from '~/components/chat/failure_alert'

/*
 * The dialog of "Close my chats on this device" (docs/08 §2.4 "Closing the chats", §7.3 tier 1;
 * docs/06 §13.8 "Closing chats on a device"; docs/09 §13.12 rule 14; 02 J-22 step 8; chat part C3):
 * a confirmation that states its consequence in one sentence, "Cancel" first, and a request,
 * `closeGuestChats`, that the page's `can_close` button opens it for. It is a chunk of its own,
 * loaded on the first press of the button, so the guest's page carries no alert dialog until then
 * (T-UI-012).
 *
 * The request goes through a press that sends it again once after a 403 `FORBIDDEN` (a page left
 * open longer than the session lives), as every guest write does. On the 204 the dialog closes
 * and the page is told (`onClosed`, which reads its props again); once the dialog is gone
 * (`onCloseAutoFocus`, after its exit, so that the page's live region is not hidden behind it) the
 * page is told again (`afterClosed`) to move the focus to its heading and say so. Anything else
 * keeps the dialog open with words of its own (`closeShows`): "still open" when the delete did not
 * run, "couldn't confirm" when there was no answer at all or the server failed (a 5xx, which a proxy
 * may give after the delete), and a wait next to the button for a 429.
 * Focus goes back to the button that opened it when nothing was closed.
 */
const WRITE_TIMEOUT_MS = 30_000

type Failure = 'failed' | 'unknown'

const FAILURE_TEXT: Record<Failure, () => string> = {
  failed: () => t('chat.close.failed'),
  unknown: () => t('chat.close.unknown'),
}

export default function CloseChatsDialog({
  open,
  onOpenChange,
  opener,
  onClosed,
  afterClosed,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  // The button that opened the dialog.
  opener: RefObject<HTMLButtonElement | null>
  // The chats are closed (the 204): the page reads its props again.
  onClosed: () => void
  // The dialog has gone after that: the page moves focus and announces.
  afterClosed: () => void
}) {
  const mutation = useApiMutation({ signInOnUnauthenticated: false })
  const [failure, setFailure] = useState<Failure | null>(null)
  const closed = useRef(false)
  const mounted = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  function change(next: boolean) {
    onOpenChange(next)
    // The next opening starts without this one's message.
    if (!next) setFailure(null)
  }

  async function close() {
    setFailure(null)
    const request = () => client.request('closeGuestChats', { timeout: WRITE_TIMEOUT_MS })
    // `send`: a 401 is its own answer and nothing here sets the cookie message; a 403 is read once and sent once more.
    const pressed = guestPress({
      call: 'send',
      send: request,
      io: pressIo(undefined, () => !mounted.current),
    })
    const outcome = await mutation.run(pressed.run)
    if (outcome === null) return
    if (outcome.ok) {
      closed.current = true
      onOpenChange(false)
      onClosed()
      return
    }
    const shown = closeShows('offline' in outcome ? 'offline' : outcome.problem)
    // `wait` is the button's own time (`retryIn`).
    if (shown !== 'wait') setFailure(shown)
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={change}
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        if (closed.current) {
          closed.current = false
          afterClosed()
          return
        }
        opener.current?.focus()
      }}
      title={t('chat.close.title')}
      consequence={t('chat.close.body')}
      confirmLabel={t('chat.close.confirm')}
      pendingLabel={t('chat.close.pending')}
      destructive={false}
      pending={mutation.pending}
      retryIn={mutation.retryIn}
      onConfirm={() => void close()}
    >
      {failure === null ? null : <FailureAlert message={FAILURE_TEXT[failure]()} />}
    </ConfirmDialog>
  )
}
