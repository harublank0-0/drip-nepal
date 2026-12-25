/*
 * Where each list was left, for the way back from the page of one of its rows (docs/08 §4.3
 * `BackToList`, §7.2; T-UI-104), without a browser.
 *
 * - `wayBack` gives the list's last address, so its filters and its page are kept, and whether the
 *   browser's own Back leads there: the row's page was opened from the open list, by a visit. Back
 *   then also keeps the place on the page. A row's page that was itself reached by a step through
 *   the history has something else before it, so it gets the address alone.
 * - `latestOf` picks, of the lists a page can be opened from, the one shown last: the first of them
 *   when none was.
 * - `afterStep` is for a list reached by such a step: what it shows is then what it showed when it
 *   was left, so it reads its rows again, but only once the page stands where it was left (`landed`).
 *   A visit that starts earlier writes the place of that moment, the top, over the one to restore.
 *   A list reached by a visit runs nothing.
 */
export function createListPlaces() {
  const addresses = new Map<string, string>()
  let open: string | null = null
  let byHistory = false
  let landing = false
  let waiting: (() => void) | null = null
  return {
    shows(path: string, address: string) {
      // Put last, so the order of the map is the order the lists were shown in.
      addresses.delete(path)
      addresses.set(path, address)
      open = path
    },
    leaves(path: string) {
      if (open === path) open = null
    },
    // Back or Forward was pressed.
    historyStep() {
      byHistory = true
      landing = true
    },
    // The page stands where it belongs: at its old place after a step, at the top after a visit.
    landed() {
      landing = false
      const run = waiting
      waiting = null
      run?.()
    },
    // A visit of the member's own.
    visitStarts() {
      byHistory = false
    },
    // Returns how to call it off, for a list that goes before then.
    afterStep(run: () => void): () => void {
      if (!byHistory) return () => {}
      if (!landing) {
        run()
        return () => {}
      }
      waiting = run
      return () => {
        if (waiting === run) waiting = null
      }
    },
    latestOf: (paths: readonly [string, ...string[]]) =>
      [...addresses.keys()].findLast((path) => paths.includes(path)) ?? paths[0],
    wayBack: (path: string) => ({
      address: addresses.get(path) ?? path,
      isStepBack: open === path && !byHistory,
    }),
  }
}
