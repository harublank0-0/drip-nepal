/*
 * A CSV file a spreadsheet opens (RFC 4180): cells between commas, lines ended by CR LF, and a byte
 * order mark, without which Excel reads UTF-8 as something else and breaks a name in Nepali.
 *
 * A text that starts like a formula would be worked out by the spreadsheet, and a product's title or
 * an SKU is what somebody typed. Such a text gets an apostrophe in front, so it is read as text. A
 * number is written by this app and is left alone.
 */
export type CsvCell = string | number

const BYTE_ORDER_MARK = String.fromCharCode(0xfeff)
const LINE_END = '\r\n'
const LIKE_A_FORMULA = /^[\s]*[=+\-@]|^[\t\r\n]/
const NEEDS_QUOTES = /[",\r\n]/

function cellText(cell: CsvCell) {
  if (typeof cell === 'number') return String(cell)
  const text = LIKE_A_FORMULA.test(cell) ? `'${cell}` : cell
  return NEEDS_QUOTES.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export function csvText(columns: readonly string[], rows: readonly (readonly CsvCell[])[]) {
  const lines = [columns, ...rows].map((cells) => cells.map(cellText).join(','))
  return BYTE_ORDER_MARK + lines.map((line) => line + LINE_END).join('')
}
