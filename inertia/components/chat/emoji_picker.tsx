import { useRef, useState, type RefObject } from 'react'
import { SmileIcon } from 'lucide-react'
import { CHAT_EMOJI, emojiStep, insertEmoji } from '@shared/ui/chat_emoji'
import { t } from '~/lib/chat_text'
import { Button } from '~/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover'

/*
 * "Add an emoji" in the composer of both sides (docs/08 §3.1 "The ⋮ menu, blocks and emails in
 * chat", §4.3 `EmojiPicker`, §9.2). Shown only where the pointer is fine, by CSS: a phone's
 * keyboard has emoji of its own.
 *
 * The grid is one tab stop. A press puts the emoji at the caret or over the selection, and the
 * field has the focus again with the caret after it. The popover is not modal: in the chat window
 * it is the top layer of the sheet, so Escape closes it alone.
 *
 * The buttons are 36 px, not 44, so that 8 of them fit a window 320 px wide.
 */
export function EmojiPicker({
  value,
  onChange,
  field,
  caretField,
}: {
  value: string
  onChange: (value: string) => void
  field: RefObject<HTMLTextAreaElement | null>
  // The field that has had the focus: one that has not has no caret yet.
  caretField: RefObject<HTMLTextAreaElement | null>
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  // Where the caret goes once the popover has closed after a press; null after any other close.
  const caret = useRef<number | null>(null)

  function change(next: boolean) {
    if (next) {
      caret.current = null
      setActive(0)
    }
    setOpen(next)
  }

  function pick(emoji: string) {
    const input = field.current
    // The popover is still there while it fades: a second press must not add a second emoji.
    if (input === null || caret.current !== null) return
    const hasCaret = caretField.current === input
    const next = insertEmoji(
      value,
      hasCaret ? input.selectionStart : value.length,
      hasCaret ? input.selectionEnd : value.length,
      emoji
    )
    caret.current = next.caret
    onChange(next.text)
    setOpen(false)
  }

  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="hidden size-11 shrink-0 rounded-full pointer-fine:inline-flex"
        >
          <SmileIcon aria-hidden="true" />
          <span className="sr-only">{t('chat.emoji.add')}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        collisionPadding={8}
        aria-label={t('chat.emoji.title')}
        className="w-auto p-2"
        onCloseAutoFocus={(event) => {
          const input = field.current
          if (caret.current === null || input === null) return
          event.preventDefault()
          input.focus()
          input.setSelectionRange(caret.current, caret.current)
        }}
      >
        <div className="grid grid-cols-[repeat(8,2.25rem)]">
          {CHAT_EMOJI.map(({ emoji, name }, index) => (
            <button
              key={emoji}
              ref={(element) => {
                buttons.current[index] = element
              }}
              type="button"
              tabIndex={index === active ? 0 : -1}
              onFocus={() => setActive(index)}
              onClick={() => pick(emoji)}
              onKeyDown={(event) => {
                const to = emojiStep(index, event.key)
                if (to === null) return
                event.preventDefault()
                buttons.current[to]?.focus()
              }}
              className="hover:bg-muted focus-visible:outline-ring flex size-9 items-center justify-center rounded-md text-xl focus-visible:outline-2 focus-visible:-outline-offset-2"
            >
              <span aria-hidden="true">{emoji}</span>
              <span className="sr-only">{t(name)}</span>
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}
