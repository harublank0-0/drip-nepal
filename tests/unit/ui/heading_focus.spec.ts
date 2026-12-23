import { test } from '@japa/runner'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/*
 * T-UI-010, the part a source can show: after a visit to another page the focus moves to
 * `#main h1` (docs/08 §9.1, `useHeadingFocus`), so every page's heading must be able to take it, the
 * error pages' too, which replace a page without a full load.
 */
const root = fileURLToPath(new URL('../../../inertia/', import.meta.url))
const read = (path: string) => readFileSync(`${root}${path}`, 'utf8')

// Not a page of the site: the generic text styles, and the sign-in list of a development server.
const EXEMPT = ['components/common/typography.tsx', 'pages/dev/sign_in.tsx']

test.group('T-UI-010 the heading of every page can take the focus', () => {
  test('T-UI-010 every <h1> has tabIndex={-1}', ({ assert }) => {
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
      (path) => path.endsWith('.tsx') && !EXEMPT.includes(path)
    )
    const headings: string[] = []
    const cannot: string[] = []
    for (const file of files) {
      const source = read(file).replace(/\/\*[\s\S]*?\*\//g, '')
      for (const [tag] of source.matchAll(/<h1\b[^>]*>/g)) {
        headings.push(file)
        if (!tag.includes('tabIndex={-1}')) cannot.push(file)
      }
    }
    assert.isAbove(headings.length, 20)
    assert.deepEqual(cannot, [])
  })

  test('T-UI-010 the error pages are inside the main region the focus rule looks in', ({
    assert,
  }) => {
    assert.match(read('components/errors/error_screen.tsx'), /<main\s+id="main"\s+tabIndex=\{-1\}/)
  })
})
