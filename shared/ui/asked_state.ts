/*
 * What the next change of a data table builds on (docs/08 §7.2; T-UI-006): the filters last asked
 * for, not the ones last shown, so two quick changes both reach the list. The visit is passed in,
 * so the rules run without a browser.
 *
 * - `shows(state)`: the page has these filters now, whoever asked for them (a change, a link, Back).
 * - `change(update, ask)`: asks for the filters `update` makes, unless their address is the one
 *   already asked for. `ask` says once, when its visit has ended, whether the page now shows them.
 *   When it does not (it failed, or was cancelled), the address is the old one again and so is what
 *   the next change builds on, so the same change can be asked for a second time; a newer change
 *   that has been asked for meanwhile is left alone. `ended` answers whether the change was given up
 *   that way, rather than landed or taken over by a newer one, which builds on it.
 */
export type AskedState<S> = {
  shows: (state: S) => void
  change: (
    update: (state: S) => S,
    ask: (href: string, ended: (landed: boolean) => boolean) => void
  ) => void
}

export function createAskedState<S>(first: S, hrefOf: (state: S) => string): AskedState<S> {
  let shown = first
  let asked = first
  return {
    shows(state) {
      shown = state
      asked = state
    },
    change(update, ask) {
      const next = update(asked)
      const href = hrefOf(next)
      if (href === hrefOf(asked)) return
      asked = next
      ask(href, (landed) => {
        if (landed || asked !== next) return false
        asked = shown
        return true
      })
    },
  }
}
