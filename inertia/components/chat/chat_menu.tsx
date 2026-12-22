import { useRef, type RefObject } from 'react'
import { EllipsisVerticalIcon } from 'lucide-react'
import { t } from '~/lib/chat_text'
import { Button } from '~/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'

/*
 * The ⋮ button "Chat options" and its menu, in the header of the chat window and of the seller's
 * thread (docs/08 §3.1 "The ⋮ menu, blocks and emails in chat", §4.3 `ChatMenu`, §9.2; chat part
 * C6). It names no operation: `customerMenu` and `shopMenu` (`shared/ui/chat_block.ts`) say which
 * items there are, and with none nothing is drawn.
 *
 * A choice runs once the menu has closed and given the focus back to the button, so a dialog that
 * it opens takes the focus from there. In the chat window the menu is the top layer of the sheet:
 * Escape closes the menu alone.
 */
export function ChatMenu({
  items,
  disabled,
  buttonRef,
}: {
  items: readonly { key: string; label: string; onSelect: () => void }[]
  // A call runs, or a `RATE_LIMITED` wait does: the menu opens, its items do nothing.
  disabled: boolean
  // Where a dialog gives the focus back.
  buttonRef?: RefObject<HTMLButtonElement | null>
}) {
  const chosen = useRef<(() => void) | null>(null)

  function run() {
    const press = chosen.current
    chosen.current = null
    // The menu gives the focus back right after this, and the choice comes after that.
    if (press !== null) queueMicrotask(press)
  }

  if (items.length === 0) return null

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        // Opened again while it was still fading: the choice before it has not run yet.
        if (open) run()
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          ref={buttonRef}
          type="button"
          variant="ghost"
          size="icon"
          className="size-11 shrink-0"
        >
          <EllipsisVerticalIcon aria-hidden="true" />
          <span className="sr-only">{t('chat.menu.options')}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        collisionPadding={8}
        className="w-auto"
        onCloseAutoFocus={run}
      >
        {items.map((item) => (
          <DropdownMenuItem
            key={item.key}
            disabled={disabled}
            onSelect={() => {
              // One choice, also when a second item is pressed while the menu fades.
              if (!disabled && chosen.current === null) chosen.current = item.onSelect
            }}
            className="min-h-11 px-3"
          >
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
