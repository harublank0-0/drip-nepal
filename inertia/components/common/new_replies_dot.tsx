import { cn } from '~/lib/utils'

/*
 * The red dot of the storefront header and its phone menu while a shop has answered a customer's
 * chat and they have not read it (docs/08 §2.7; docs/09 §13.12 rule 12; `chat.unread` above 0).
 * It is decoration: the name of what carries it says "new replies" in words ("Messages, new
 * replies", "Menu, new replies"), so a screen reader never meets it, and a dot that colour alone
 * shows is also a shape that is there or not (WCAG 1.4.1). `data-new-replies-dot` is for the tests
 * and the browser pass. In forced colours a background is dropped, so the dot keeps its colour
 * there as the system's highlight.
 */
export function NewRepliesDot({ className }: { className?: string }) {
  return (
    <span
      data-new-replies-dot=""
      aria-hidden="true"
      className={cn(
        'bg-primary size-2 rounded-full forced-color-adjust-none forced-colors:bg-[Highlight]',
        className
      )}
    />
  )
}
