import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react'
import { SendHorizontalIcon } from 'lucide-react'
import { MESSAGE_MAX, draftState, noteTakesFocus, sendsOnEnter } from '@shared/ui/chat_thread'
import { t } from '~/lib/chat_text'
import { cn } from '~/lib/utils'
import { Button } from '~/components/ui/button'
import { Textarea } from '~/components/ui/textarea'
import { useControlSize } from '~/components/forms/control_size'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'

/*
 * The field and the Send button under a conversation, in the chat window and in the seller's
 * `InboxThread` (docs/08 §4.3 `Composer`, §9.2; chat part C2). It knows nothing of who writes:
 * `label` names the field ("Message to {shop}", visually hidden as the search field's is), and
 * the parent sends, keeps the `client_message_id` of a retry and says whether the last send failed.
 *
 * - Enter sends where the pointer is fine and Shift+Enter makes a new line; with a coarse pointer
 *   (a touch screen) Enter makes a new line and only Send sends; Enter never sends while an input
 *   method is composing (`sendsOnEnter`, T-UI-071).
 * - 1 to 2,000 characters, counted as the server counts them (code points of the trimmed NFC
 *   text), with a counter in the last 200; a text that is too long is kept, with the counter in
 *   error and Send off, never cut.
 * - One send at a time: while `pending`, Send does nothing, and the field stays editable, so the
 *   next message can be typed (the parent clears only what was sent, `draftAfterSend`). A failed
 *   send keeps the text and says "Not sent. Try again"; a `RATE_LIMITED` answer says how long to
 *   wait (`retryIn`).
 * - `note` replaces the field and Send when the conversation cannot take a message (chat paused,
 *   a shop that is not `active`). When it replaces a field and the focus was lost with it, it
 *   takes the focus, so it is read out; a note that is there from the first render leaves the
 *   focus where the page put it (docs/08 §9.1; `noteTakesFocus`). `noteExtra` is what sits under
 *   the note (a link, for an order that takes no question here); it is part of the note, so it is
 *   there with it and the note's focus covers both.
 */
export function Composer({
  value,
  onChange,
  onSend,
  label,
  note = null,
  noteExtra,
  pending,
  failed,
  retryIn = 0,
  inputRef,
}: {
  value: string
  onChange: (value: string) => void
  onSend: () => void
  label: string
  note?: string | null
  noteExtra?: ReactNode
  pending: boolean
  failed: boolean
  retryIn?: number
  inputRef?: RefObject<HTMLTextAreaElement | null>
}) {
  const id = useId()
  const size = useControlSize()
  const hintId = `${id}-hint`
  const noteRef = useRef<HTMLParagraphElement>(null)
  const draft = draftState(value)
  const canSend = !pending && !draft.empty && draft.over === 0 && retryIn === 0

  // Whether the field has been on screen: a note that replaces it may take the focus it lost.
  const hadField = useRef(false)
  useEffect(() => {
    if (note === null) {
      hadField.current = true
      return
    }
    const active = document.activeElement
    const focusLost =
      active === null || active === document.body || active.getAttribute('role') === 'dialog'
    if (noteTakesFocus({ replacedField: hadField.current, focusLost })) noteRef.current?.focus()
    hadField.current = false
  }, [note])

  if (note !== null) {
    return (
      <div className="border-t p-4">
        <p ref={noteRef} tabIndex={-1} role="status" className="text-sm outline-none">
          {note}
        </p>
        {noteExtra}
      </div>
    )
  }

  const submit = () => {
    if (canSend) onSend()
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-2 border-t p-3"
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <div className="flex items-end gap-2">
        <label htmlFor={id} className="sr-only">
          {label}
        </label>
        <Textarea
          id={id}
          ref={inputRef}
          rows={1}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return
            const pointerFine = window.matchMedia('(pointer: fine)').matches
            // Safari's Enter that commits a word has `isComposing` false and `keyCode` 229.
            const { isComposing: composing, keyCode } = event.nativeEvent
            if (!sendsOnEnter({ pointerFine, shiftKey: event.shiftKey, composing, keyCode })) return
            event.preventDefault()
            submit()
          }}
          aria-invalid={draft.over > 0}
          aria-describedby={draft.counter ? hintId : undefined}
          className={cn(size.text, 'max-h-32 min-h-11 resize-none rounded-2xl py-2.5')}
        />
        <Button
          type="submit"
          size="icon"
          aria-disabled={!canSend}
          className="size-11 shrink-0 rounded-full aria-disabled:opacity-50"
        >
          <SendHorizontalIcon aria-hidden="true" />
          <span className="sr-only">{t('chat.composer.send')}</span>
        </Button>
      </div>
      {draft.counter ? (
        <p
          id={hintId}
          className={cn('text-xs', draft.over > 0 ? 'text-destructive' : 'text-muted-foreground')}
        >
          {draft.over > 0
            ? t('chat.composer.too_long', { over: draft.over })
            : t('chat.composer.counter', { count: draft.length, max: MESSAGE_MAX })}
        </p>
      ) : null}
      {failed ? (
        <p role="alert" className="text-destructive text-sm">
          {t('chat.composer.not_sent')}
        </p>
      ) : null}
      <RateLimitNotice seconds={retryIn} />
    </form>
  )
}
