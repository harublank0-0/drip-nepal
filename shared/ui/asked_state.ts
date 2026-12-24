/*
 * What the next change of a data table builds on (docs/08 §7.2; T-UI-006): the filters last asked
 * for, not the ones last shown, so two quick changes both reach the list. The visit is passed in,
 * so the rules run without a browser.
 *
 * - `shows(state)`: the page has these filters now, whoever asked for them (a change, a link, Back).
 * - `change(update, ask, dropped)`: asks for the filters `update` makes, unless their address is the
 *   one already asked for. `ask` says once how its visit ended. When it did not land, the address is
 *   the old one again and so is what the next change builds on, so the same change can be asked for
 *   a second time; a newer change that has been asked for meanwhile, and builds on it, is left alone.
 * - `dropped` runs when the change never reached the list because the member went elsewhere first,
 *   whether its own visit was cancelled or that of a newer change that had taken it over.
 */
export type VisitEnd = 'landed' | 'failed' | 'cancelled'

export type AskedState<S> = {
  shows: (state: S) => void
  change: (
    update: (state: S) => S,
    ask: (href: string, ended: (how: VisitEnd) => void) => void,
    dropped?: () => void
  ) => void
}

export function createAskedState<S>(first: S, hrefOf: (state: S) => string): AskedState<S> {
  let shown = first
  let asked = first
  // The `dropped` of each change that is part of what is asked for and has not landed, oldest first.
  const waiting: (() => void)[] = []
  return {
    shows(state) {
      shown = state
      asked = state
    },
    change(update, ask, dropped = () => {}) {
      const next = update(asked)
      const href = hrefOf(next)
      if (href === hrefOf(asked)) return
      asked = next
      waiting.push(dropped)
      ask(href, (how) => {
        if (how === 'landed') {
          waiting.splice(0, waiting.indexOf(dropped) + 1)
          return
        }
        if (asked !== next) return
        asked = shown
        const told = waiting.splice(0)
        if (how === 'cancelled') for (const tell of told) tell()
      })
    },
  }
}
