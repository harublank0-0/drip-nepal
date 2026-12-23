/*
 * Why a seller's list shows nothing (docs/08 §8.2), so that the page never says "first use" to a
 * shop that has rows elsewhere (T-UI-093):
 * - `later_page`: the rows of this page have moved or left it; the list starts on the first page;
 * - `no_match`: the filters match nothing;
 * - `only_archived`: the list leaves archived products out, and the shop has no others;
 * - `first_use`: there is nothing at all.
 */
export type EmptyList = 'later_page' | 'no_match' | 'only_archived' | 'first_use'

export function emptyList({
  laterPage,
  filtered,
  onlyArchived = false,
}: {
  laterPage: boolean
  filtered: boolean
  onlyArchived?: boolean
}): EmptyList {
  if (laterPage) return 'later_page'
  if (filtered) return 'no_match'
  return onlyArchived ? 'only_archived' : 'first_use'
}
