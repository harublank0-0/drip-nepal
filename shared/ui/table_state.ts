/*
 * What the seller's data tables share, whatever they list (docs/08 §4.3 `DataTable`, §7.2): the
 * sort as the URL names it, the page sizes, and the query string of a page. The address holds the
 * whole state, with the operation's own parameter names (06 §6.3), and leaves out what is the
 * list's default, so one view has one address. No browser API and no React here.
 */

// A sort of 06 §6.3 is `<column>_asc` or `<column>_desc`; the table's column has the same name.
export type TableSort = { id: string; desc: boolean }

export function tableSortOf(name: string): TableSort {
  const cut = name.lastIndexOf('_')
  return { id: name.slice(0, cut), desc: name.slice(cut + 1) === 'desc' }
}

export const sortNameOf = ({ id, desc }: TableSort) => `${id}_${desc ? 'desc' : 'asc'}`

// `limit` of 06 §6.2: 25 when the address names none, at most 100.
export const PAGE_SIZES = [25, 50, 100] as const
export const DEFAULT_PAGE_SIZE = 25

/*
 * The sizes the footer offers: the three above, and the one in force when somebody typed another
 * into the address, so the control always shows what the table does.
 */
export function pageSizes(limit: number): number[] {
  const sizes: number[] = [...PAGE_SIZES]
  return sizes.includes(limit) ? sizes : [...sizes, limit].sort((a, b) => a - b)
}

export type TableQuery = Record<string, string>

export function tableHref(path: string, query: TableQuery) {
  const text = new URLSearchParams(query).toString()
  return text === '' ? path : `${path}?${text}`
}

/*
 * A search box sends its text when it holds nothing or at least two characters (08 §7.2): one
 * letter matches nearly every row. A control character inside it, such as the tab between two cells
 * copied from a sheet, is a space: the API refuses one (06 §6.3). Null is no search; undefined is
 * not yet a search.
 */
export function searchTermOf(typed: string): string | null | undefined {
  // eslint-disable-next-line no-control-regex -- the characters `q` refuses
  const term = typed.replaceAll(/[\u0000-\u001f\u007f]+/g, ' ').trim()
  if (term === '') return null
  return [...term].length < 2 ? undefined : term
}
