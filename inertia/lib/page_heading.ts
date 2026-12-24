// The page's heading (docs/08 §9.1), where focus goes when the control it came from is gone.
export function focusPageHeading() {
  document.querySelector<HTMLElement>('#main h1')?.focus()
}
