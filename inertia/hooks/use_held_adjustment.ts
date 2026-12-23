import { useEffect, useRef } from 'react'
import { adjustmentRead } from '@shared/ui/stock'
import type { Intent } from '~/hooks/use_intent_key'

/*
 * The key of a stock adjustment whose answer was lost, held by the page for its next dialog
 * (`AdjustStockDialog`; T-UI-090). It is let go once no dialog is open and the page has read
 * another number for that variant: the seller sees what was saved, so the same change again is a
 * second one, also when the number has come back to what it was. An open dialog keeps it, since
 * pressing its button again is the first change tried again.
 *
 * `onHandOf` gives the number the page shows for a variant, undefined for one it does not show.
 */
export function useHeldAdjustment(
  dialogOpen: boolean,
  onHandOf: (variantId: string) => number | undefined
) {
  const held = useRef<Intent | null>(null)
  useEffect(() => {
    if (dialogOpen || !held.current) return
    if (adjustmentRead(held.current.body, onHandOf)) held.current = null
  })
  return held
}
