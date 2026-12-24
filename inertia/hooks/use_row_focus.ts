import { useEffect, useState } from 'react'
import { focusPageHeading } from '~/lib/page_heading'

/*
 * Where focus goes around a change made from a row's "..." menu (`RowMenu`; docs/08 §7.3 rule 1).
 *
 * - `focusRow(id)`, when a dialog of the row closes: to the row's button, or to the page's heading
 *   when the row has none any more.
 * - `readAgain(id)`, after a change: reads the list again through the table's own reload. The focus
 *   has fallen to the page if the button went with its row, and then goes to the heading. A button
 *   still there keeps it, also when its row moved (React gives it back), unless the member has
 *   pressed elsewhere since.
 */
const rowButton = (rowId: string) =>
  document.querySelector<HTMLElement>(`[data-row-menu="${rowId}"]`)

function focusRow(rowId: string) {
  const button = rowButton(rowId)
  if (button) button.focus()
  else focusPageHeading()
}

export function useRowFocus(
  // The table's own (`useTableVisits`): `then` runs once the rows have been read again.
  reload: (then?: () => void) => void
) {
  // Set once the rows are here, so the effect runs after they are drawn.
  const [readFor, setReadFor] = useState<{ id: string } | null>(null)
  useEffect(() => {
    if (!readFor || rowButton(readFor.id)) return
    if (document.activeElement === document.body) focusPageHeading()
  }, [readFor])
  return { focusRow, readAgain: (id: string) => reload(() => setReadFor({ id })) }
}
