import type { ReactNode } from 'react'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from '~/components/ui/empty'

/*
 * A list or page with nothing to show (docs/08 §4.3): it says why, and
 * offers the next action when there is one. The box has a solid border, and
 * a customer page sets its heading in the display face (`display`).
 */
export function EmptyState({
  heading,
  body,
  display = false,
  children,
}: {
  heading: string
  body: string
  display?: boolean
  children?: ReactNode
}) {
  return (
    <Empty className="border border-solid">
      <EmptyHeader>
        <EmptyTitle
          className={display ? 'font-display text-2xl font-semibold tracking-tight' : undefined}
        >
          {heading}
        </EmptyTitle>
        <EmptyDescription>{body}</EmptyDescription>
      </EmptyHeader>
      {children && <EmptyContent>{children}</EmptyContent>}
    </Empty>
  )
}
