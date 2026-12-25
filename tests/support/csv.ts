// A CSV file as a program reads it (RFC 4180): its rows by the names of its columns, and an amount of
// rupees as paisa. For the seller's files (T-ORD-123 to T-ORD-125); no cell of them holds a line end.
function cellsOf(line: string) {
  const cells: string[] = []
  let rest = `${line},`
  while (rest !== '') {
    const [whole, quoted, plain] = /^(?:"((?:[^"]|"")*)"|([^",]*)),/.exec(rest) ?? []
    if (whole === undefined) throw new Error(`not a line of a CSV file: ${line}`)
    cells.push(quoted === undefined ? plain : quoted.replaceAll('""', '"'))
    rest = rest.slice(whole.length)
  }
  return cells
}

export function csvRows(csv: string): Record<string, string>[] {
  const [columns, ...rows] = csv
    .replace(/^\uFEFF/, '')
    .trimEnd()
    .split('\r\n')
    .map(cellsOf)
  return rows.map((cells) => {
    if (cells.length !== columns.length) throw new Error(`a row of ${cells.length} cells`)
    return Object.fromEntries(columns.map((name, index) => [name, cells[index]]))
  })
}

// Of an amount as the files write it: never negative, always with two decimals.
export function csvPaisa(rupees: string) {
  const [whole, part] = rupees.split('.')
  return Number(whole) * 100 + Number(part)
}
