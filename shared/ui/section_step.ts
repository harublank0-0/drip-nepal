/*
 * One record, several forms (docs/08 §7.1 "Concurrent edits"; T-UI-092). The product editor's
 * details, variants and photos share the product's version, so each save here gives the others a
 * newer product. A form that sent that newest version with values taken from an older product would
 * put back what someone else saved in between, and the server could not tell.
 *
 * So each form keeps the product its values came from (`from`) and sends that version. When the
 * page learns of a newer product (`newest`), the form:
 * - `restart`s from it when the user has changed nothing in the form;
 * - `advance`s when the user has, but the form's own part of the record is the same in both: only
 *   the version moves, so saving another section first never looks like someone else's change;
 * - `stay`s when that part differs as well: the save then answers 412, and the form asks.
 */
export type SectionStep = 'stay' | 'advance' | 'restart'

export function sectionStep({
  from,
  newest,
  edited,
  differs,
}: {
  from: { version: number }
  newest: { version: number }
  // The user changed something in the form that is not saved.
  edited: boolean
  // The form's own part of the record is not the same in `from` and `newest`.
  differs: () => boolean
}): SectionStep {
  if (newest.version <= from.version) return 'stay'
  if (!edited) return 'restart'
  return differs() ? 'stay' : 'advance'
}

/*
 * The version a save sends: that of the product the form's values came from or, once a 412 has
 * shown another (`conflict`) and the user keeps their own changes, that one. A later save of
 * another part here moves the product on again; while the form's own part is still as the 412
 * showed it, its save goes out on `newest`, so nobody is asked twice about one change.
 */
export function versionToSend<Product extends { version: number }>({
  from,
  conflict,
  newest,
  differs,
}: {
  from: Product
  conflict: Product | null
  newest: Product
  // The form's own part of the record is not the same in the two.
  differs: (a: Product, b: Product) => boolean
}): number {
  if (!conflict) return from.version
  return newest.version > conflict.version && !differs(conflict, newest)
    ? newest.version
    : conflict.version
}
