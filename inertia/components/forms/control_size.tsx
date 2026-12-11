import { createContext, useContext, type ReactNode } from 'react'
import { controlSize, type ControlDensity } from '@shared/ui/control_size'

/*
 * Which control size a form is drawn at (`shared/ui/control_size.ts`, docs/08
 * §6.4): customer pages are `comfortable`, and the seller and admin layouts
 * set `compact`. A React context, not a CSS selector, because it also reaches
 * the dialogs Radix renders in a portal outside the layout. The form wrappers
 * of this folder read it, so a page never sizes a field itself (T-UI-057).
 */
const DensityContext = createContext<ControlDensity>('comfortable')

export function ControlDensityProvider({
  density,
  children,
}: {
  density: ControlDensity
  children: ReactNode
}) {
  return <DensityContext.Provider value={density}>{children}</DensityContext.Provider>
}

export function useControlSize() {
  return controlSize(useContext(DensityContext))
}
