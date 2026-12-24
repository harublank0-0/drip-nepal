/*
 * The two dates of a table's date filter (docs/08 §7.2; `from` and `to` of 06 §3.3 and §6.3):
 * Kathmandu days as `YYYY-MM-DD`, each inclusive and each optional. What the server would refuse is
 * found here first, so the filter says why under the field and sends nothing. A date input that is
 * only partly filled reports an empty value, so the caller says so (`incomplete`, from the input's
 * own `validity.badInput`).
 */
export type DayRange = { from: string | null; to: string | null }
export type DayProblem = 'incomplete' | 'too_early' | 'before_from'

// The first year a list takes (06 §6.3), and the last a date input writes with four digits.
export const FIRST_DAY = '2000-01-01'
export const LAST_DAY = '9999-12-31'

const DAY = /^\d{4}-\d{2}-\d{2}$/

function problemOf(day: string, incomplete: boolean): DayProblem | null {
  if (incomplete) return 'incomplete'
  if (day === '') return null
  if (!DAY.test(day)) return 'incomplete'
  // Both are `YYYY-MM-DD`, so the text order is the date order.
  return day < FIRST_DAY ? 'too_early' : null
}

export function dayRangeProblems(
  typed: { from: string; to: string },
  incomplete: { from: boolean; to: boolean }
): { from: DayProblem | null; to: DayProblem | null } {
  const from = problemOf(typed.from, incomplete.from)
  const to = problemOf(typed.to, incomplete.to)
  const reversed = from === null && typed.from !== '' && typed.to !== '' && typed.to < typed.from
  return { from, to: to ?? (reversed ? 'before_from' : null) }
}
