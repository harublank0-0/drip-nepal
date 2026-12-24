import { createContext, useContext, type ReactNode } from 'react'
import {
  formatNPR,
  formatWorkspaceNPR,
  NPR_DISPLAY_PREFIX,
  WORKSPACE_DISPLAY_PREFIX,
} from '@shared/format/money'

/*
 * How the parts that customers and sellers share write an amount (docs/08 §5.11): "Rs 1,299" on
 * the storefront, "NPR 1,299" in the seller's workspace, whose layout sets it. A React context,
 * because it also reaches the dialogs drawn outside the layout. A component of one surface only
 * calls its own formatter.
 */
type MoneyStyle = { prefix: string; format: (minor: number) => string }

const CUSTOMER: MoneyStyle = { prefix: NPR_DISPLAY_PREFIX, format: formatNPR }
const WORKSPACE: MoneyStyle = { prefix: WORKSPACE_DISPLAY_PREFIX, format: formatWorkspaceNPR }

const MoneyStyleContext = createContext(CUSTOMER)

export function WorkspaceMoney({ children }: { children: ReactNode }) {
  return <MoneyStyleContext.Provider value={WORKSPACE}>{children}</MoneyStyleContext.Provider>
}

export const useMoneyStyle = () => useContext(MoneyStyleContext)
