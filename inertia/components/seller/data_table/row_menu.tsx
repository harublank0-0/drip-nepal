import { useRef } from 'react'
import { EllipsisIcon, Loader2Icon } from 'lucide-react'
import { Button } from '~/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'

/*
 * The "..." menu of a data table's row, for what is done on the page itself (docs/08 §7.2, §7.3):
 * a move of a product, a change of stock. The button is named with its row ("Actions for TEE-S")
 * and is a full touch target on a phone. A choice runs once the menu has given focus back to the
 * button, so a dialog it opens takes focus after it and can hand it back (08 §7.3 rule 1).
 * `useRowFocus` finds the button by its row.
 */
export function RowMenu<Choice extends string>({
  rowId,
  label,
  choices,
  working = false,
  blocked = false,
  describedBy,
  onChoose,
}: {
  rowId: string
  label: string
  choices: { id: Choice; label: string }[]
  // A choice of this row is on its way.
  working?: boolean
  // Shown as unavailable, while another row's choice runs or a wait lasts.
  blocked?: boolean
  describedBy?: string
  onChoose: (choice: Choice) => void
}) {
  const chosen = useRef<Choice | null>(null)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          data-row-menu={rowId}
          type="button"
          variant="ghost"
          size="icon-lg"
          aria-label={label}
          aria-describedby={describedBy}
          className="size-11 @2xl/table:size-9"
        >
          {working ? (
            <Loader2Icon aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
          ) : (
            <EllipsisIcon aria-hidden="true" />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-44 animate-none!"
        onCloseAutoFocus={() => {
          // The default still returns focus to the button first; then the choice runs.
          const choice = chosen.current
          chosen.current = null
          if (choice) queueMicrotask(() => onChoose(choice))
        }}
      >
        {choices.map((choice) => (
          <DropdownMenuItem
            key={choice.id}
            disabled={blocked}
            className="min-h-11 md:min-h-8"
            onSelect={() => {
              if (!blocked) chosen.current = choice.id
            }}
          >
            {choice.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
