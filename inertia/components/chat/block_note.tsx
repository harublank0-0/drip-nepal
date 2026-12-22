import { t } from '~/lib/chat_text'
import { PENDING_BUTTON } from '~/lib/forms'
import { cn } from '~/lib/utils'
import { Button } from '~/components/ui/button'

/*
 * "Unblock" under the note of the reader's own block, on both sides of a chat (docs/08 §3.1 "The ⋮
 * menu, blocks and emails in chat"; chat part C6): it goes into the composer's `noteExtra`, so it
 * is a part of the note. While a call of the menu runs, or a `RATE_LIMITED` wait does, it is
 * `aria-disabled` and does nothing, so it keeps its place and the focus (docs/08 §7.1).
 */
export function UnblockButton({
  pending,
  disabled,
  onPress,
}: {
  // The unblock itself is on its way.
  pending: boolean
  disabled: boolean
  onPress: () => void
}) {
  const waits = pending || disabled
  return (
    <Button
      type="button"
      variant="outline"
      aria-disabled={waits || undefined}
      onClick={(event) => {
        if (waits) return
        // Safari gives a clicked button no focus, and the window looks at where it was when this goes.
        event.currentTarget.focus()
        onPress()
      }}
      className={cn('mt-3 min-h-11 px-4', PENDING_BUTTON)}
    >
      {pending ? t('chat.block.unblocking') : t('chat.block.unblock')}
    </Button>
  )
}
