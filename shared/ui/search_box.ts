import { searchTermOf } from './table_state.js'

/*
 * What a data table's search box shows (docs/08 §7.2; T-UI-006), without a browser: the text typed,
 * the search it last sent, and the search the list last had in force.
 *
 * - The answer to the box's own search leaves alone what was typed since.
 * - A search in force that came another way (Back, a removed filter) replaces the text.
 * - A search dropped because the member went elsewhere before it landed (Next, say) goes back to
 *   the one in force, unless more was typed: the box never names a search the list does not have.
 *   One that failed stays, so Enter sends it again.
 */
export type SearchBox = { typed: string; sent: string | null; inForce: string | null }

export const searchBox = (term: string | null): SearchBox => ({
  typed: term ?? '',
  sent: term,
  inForce: term,
})

export const boxTyped = (box: SearchBox, typed: string): SearchBox => ({ ...box, typed })

export const boxSent = (box: SearchBox, term: string | null): SearchBox => ({ ...box, sent: term })

// The list has this search in force now; the same box when that is no news.
export function boxShows(box: SearchBox, term: string | null): SearchBox {
  if (term === box.inForce) return box
  return term === box.sent ? { ...box, inForce: term } : searchBox(term)
}

// `termOf` is the rule of the box: what it searches for the text typed.
export function boxDropped(
  box: SearchBox,
  term: string | null,
  termOf: (typed: string) => string | null | undefined = searchTermOf
): SearchBox {
  if (box.sent !== term) return box
  return termOf(box.typed) === term ? searchBox(box.inForce) : { ...box, sent: box.inForce }
}
