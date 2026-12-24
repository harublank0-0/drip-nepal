import { test } from '@japa/runner'
import { readListPage, type ListSeek } from '#modules/platform/list_page'

/*
 * One page of a cursor list that can also go back (docs/06 §6.2; `readListPage`,
 * app/modules/platform/list_page.ts; T-API-016). The list here is the letters `a` to `h`, ID
 * and sort value alike, read as a query would: `limit` rows after the seek in the list's order,
 * or, for a seek that goes back, the rows before it, nearest first.
 */
type Row = { id: string; sort_key: string }

const LETTERS = [...'abcdefgh']

function listOf(letters: readonly string[]) {
  const reads: { seek: ListSeek | null; limit: number }[] = []
  const read = async (seek: ListSeek | null, limit: number): Promise<Row[]> => {
    reads.push({ seek, limit })
    const rows = letters.map((letter) => ({ id: letter, sort_key: letter }))
    if (seek === null) return rows.slice(0, limit)
    if (seek.back) {
      return rows
        .filter((row) => row.id < seek.id)
        .reverse()
        .slice(0, limit)
    }
    return rows.filter((row) => row.id > seek.id).slice(0, limit)
  }
  return { read, reads }
}

const after = (letter: string): ListSeek => ({ key: letter, id: letter, back: false })
const before = (letter: string): ListSeek => ({ key: letter, id: letter, back: true })
const end = (letter: string) => ({ key: letter, id: letter })
const lettersOf = (rows: Row[]) => rows.map((row) => row.id).join('')

test.group('T-API-016 one page of a list that goes both ways', () => {
  test('T-API-016 the first page has no page before it, and names its last row for the next', async ({
    assert,
  }) => {
    const { read, reads } = listOf(LETTERS)
    const page = await readListPage(3, null, read)
    assert.equal(lettersOf(page.rows), 'abc')
    assert.isNull(page.previous)
    assert.deepEqual(page.next, end('c'))
    // One row more than the page, which is how it knows there is a next one.
    assert.deepEqual(reads, [{ seek: null, limit: 4 }])
  })

  test('T-API-016 a later page names its first row for the page before', async ({ assert }) => {
    const page = await readListPage(3, after('c'), listOf(LETTERS).read)
    assert.equal(lettersOf(page.rows), 'def')
    assert.deepEqual(page.previous, end('d'))
    assert.deepEqual(page.next, end('f'))
  })

  test('T-API-016 the last page has no next one', async ({ assert }) => {
    const page = await readListPage(3, after('f'), listOf(LETTERS).read)
    assert.equal(lettersOf(page.rows), 'gh')
    assert.deepEqual(page.previous, end('g'))
    assert.isNull(page.next)
  })

  test('T-API-016 going back gives the rows just before, in the order of the list', async ({
    assert,
  }) => {
    const page = await readListPage(3, before('g'), listOf(LETTERS).read)
    assert.equal(lettersOf(page.rows), 'def')
    assert.deepEqual(page.previous, end('d'))
    assert.deepEqual(page.next, end('f'))
  })

  test('T-API-016 going back to the start gives the first page: {label}')
    .with([
      { label: 'exactly one page before', from: 'd' },
      { label: 'fewer rows than a page before', from: 'c' },
      { label: 'no row before', from: 'a' },
    ])
    .run(async ({ assert }, { from }) => {
      const page = await readListPage(3, before(from), listOf(LETTERS).read)
      assert.equal(lettersOf(page.rows), 'abc')
      assert.isNull(page.previous)
      assert.deepEqual(page.next, end('c'))
    })

  test('T-API-016 a page whose rows have all gone is empty, with no way on or back', async ({
    assert,
  }) => {
    const page = await readListPage(3, after('h'), listOf(LETTERS).read)
    assert.deepEqual(page, { rows: [], previous: null, next: null })
    const none = await readListPage(3, before('d'), listOf([]).read)
    assert.deepEqual(none, { rows: [], previous: null, next: null })
  })
})
