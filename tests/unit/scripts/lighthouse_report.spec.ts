import { test } from '@japa/runner'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/*
 * T-PERF-003: what scripts/run_lighthouse.mjs checks of a report's content and
 * files apart from the figures (scripts/lighthouse_report.mjs; docs/08 §10.1; R1-S
 * part 4g-iii-b). A report is of the page that was asked for: the paths that
 * `finalDisplayedUrl`, `mainDocumentUrl` and `finalUrl` name must all be the page's
 * own (a `/checkout` that redirected to `/cart` is a failed row, not the cart's
 * figures under the checkout's name), and a report that names none is not trusted.
 * The cookie values of a cart are replaced in every report file, a file that cannot
 * be scrubbed is deleted, and one that cannot be deleted either is returned so the
 * run fails. Lighthouse itself is not run: the CI job's table is its evidence.
 */
type Io = {
  exists(file: string): boolean
  read(file: string): string
  write(file: string, text: string): void
  remove(file: string): void
}
type ReportScript = {
  pathOf(value: unknown): string | null
  landedPaths(report: unknown): string[]
  wrongPage(report: unknown, path: string): string | null
  scrubbed(text: string, secrets: string[]): string
  scrubFiles(files: string[], secrets: string[], io?: Io): string[]
}

// A dynamic import by URL: the script is plain JavaScript, with no declaration file.
const script = (await import(
  pathToFileURL(join(process.cwd(), 'scripts', 'lighthouse_report.mjs')).href
)) as ReportScript

const ORIGIN = 'http://127.0.0.1:41877'
const report = (path: string, extra: Record<string, unknown> = {}) => ({
  requestedUrl: `${ORIGIN}${path}`,
  mainDocumentUrl: `${ORIGIN}${path}`,
  finalUrl: `${ORIGIN}${path}`,
  finalDisplayedUrl: `${ORIGIN}${path}`,
  ...extra,
})

test.group('T-PERF-003 the page a report measured', () => {
  test('T-PERF-003 a path is read from a URL or a path, with no trailing slash, query or fragment', ({
    assert,
  }) => {
    assert.equal(script.pathOf('http://127.0.0.1:1/checkout'), '/checkout')
    assert.equal(script.pathOf('/checkout'), '/checkout')
    assert.equal(script.pathOf('/checkout/'), '/checkout')
    assert.equal(script.pathOf('/men?page=2#top'), '/men')
    assert.equal(script.pathOf('http://127.0.0.1:1/'), '/')
    assert.equal(script.pathOf('/'), '/')
    assert.isNull(script.pathOf(undefined))
    assert.isNull(script.pathOf(42))
    assert.isNull(script.pathOf('http://'))
  })

  test('T-PERF-003 a report of the page asked for is not wrong, whatever port the proxy had', ({
    assert,
  }) => {
    assert.isNull(script.wrongPage(report('/checkout'), '/checkout'))
    assert.isNull(script.wrongPage(report('/'), '/'))
    assert.isNull(script.wrongPage(report('/men'), '/men?page=1'))
    assert.isNull(script.wrongPage(report('/p/field-tee-abcd1234'), '/p/field-tee-abcd1234'))
  })

  test('T-PERF-003 a server redirect, which moves the document URL, is another page [/checkout to /cart]', ({
    assert,
  }) => {
    const redirected = report('/cart', { requestedUrl: `${ORIGIN}/checkout` })
    assert.equal(
      script.wrongPage(redirected, '/checkout'),
      'the page landed on /cart, not /checkout'
    )
    assert.isNull(script.wrongPage(redirected, '/cart'))
  })

  test('T-PERF-003 a client-side redirect, which moves only the displayed URL, is another page', ({
    assert,
  }) => {
    const clientSide = report('/checkout', { finalDisplayedUrl: `${ORIGIN}/cart` })
    assert.equal(
      script.wrongPage(clientSide, '/checkout'),
      'the page landed on /cart, not /checkout'
    )
    // And the other way round: a displayed URL that is right does not excuse a document that is not.
    const documentElsewhere = report('/cart', { finalDisplayedUrl: `${ORIGIN}/checkout` })
    assert.equal(
      script.wrongPage(documentElsewhere, '/checkout'),
      'the page landed on /cart, not /checkout'
    )
  })

  test('T-PERF-003 the one URL a report names is enough; none is not trusted', ({ assert }) => {
    assert.isNull(script.wrongPage({ finalUrl: `${ORIGIN}/cart` }, '/cart'))
    assert.equal(
      script.wrongPage({ finalDisplayedUrl: `${ORIGIN}/login` }, '/cart'),
      'the page landed on /login, not /cart'
    )
    assert.match(script.wrongPage({}, '/cart') ?? '', /names no final URL/)
    assert.match(script.wrongPage(null, '/cart') ?? '', /names no final URL/)
    assert.match(script.wrongPage({ finalDisplayedUrl: 7 }, '/cart') ?? '', /names no final URL/)
  })

  test('T-PERF-003 the paths a report names are listed without repeats', ({ assert }) => {
    assert.deepEqual(script.landedPaths(report('/cart')), ['/cart'])
    assert.deepEqual(
      script.landedPaths(report('/checkout', { finalDisplayedUrl: `${ORIGIN}/cart` })),
      ['/cart', '/checkout']
    )
    assert.deepEqual(script.landedPaths({}), [])
  })
})

test.group('T-PERF-003 the cookies removed from the reports', () => {
  test('T-PERF-003 every occurrence of a secret is replaced, the whole header before the values in it', ({
    assert,
  }) => {
    const header = 'adonis-session=sess-value-123456; dripnepal_cart=cart-token-1234567890'
    const text = `{"extraHeaders":{"Cookie":"${header}"},"again":"cart-token-1234567890"}`
    assert.equal(
      script.scrubbed(text, ['sess-value-123456', 'cart-token-1234567890', header]),
      '{"extraHeaders":{"Cookie":"[redacted]"},"again":"[redacted]"}'
    )
    // Without the header among them, the values go and the names stay.
    assert.equal(
      script.scrubbed(text, ['sess-value-123456', 'cart-token-1234567890']),
      '{"extraHeaders":{"Cookie":"adonis-session=[redacted]; dripnepal_cart=[redacted]"},"again":"[redacted]"}'
    )
  })

  test('T-PERF-003 an empty secret is skipped, and no secret changes nothing', ({ assert }) => {
    assert.equal(script.scrubbed('abc', ['']), 'abc')
    assert.equal(script.scrubbed('abc', []), 'abc')
  })

  // A file system that keeps files in a Map and fails where it is told to.
  function fake(
    files: Record<string, string>,
    failing: { read?: string[]; write?: string[]; remove?: string[] } = {}
  ) {
    const held = new Map(Object.entries(files))
    const refuse = (list: string[] | undefined, file: string) => {
      if (list?.includes(file)) throw new Error('refused')
    }
    const io: Io = {
      exists: (file) => held.has(file),
      read: (file) => {
        refuse(failing.read, file)
        return held.get(file) ?? ''
      },
      write: (file, text) => {
        refuse(failing.write, file)
        held.set(file, text)
      },
      remove: (file) => {
        refuse(failing.remove, file)
        held.delete(file)
      },
    }
    return { held, io }
  }

  test('T-PERF-003 every report file that exists is scrubbed, and a file that was never written is skipped', ({
    assert,
  }) => {
    const { held, io } = fake({
      'a.report.json': 'x SECRET-VALUE y',
      'a.report.html': 'SECRET-VALUE',
    })
    const kept = script.scrubFiles(
      ['a.report.json', 'a.report.html', 'a.report.missing'],
      ['SECRET-VALUE'],
      io
    )
    assert.deepEqual(kept, [])
    assert.equal(held.get('a.report.json'), 'x [redacted] y')
    assert.equal(held.get('a.report.html'), '[redacted]')
    assert.isFalse(held.has('a.report.missing'))
  })

  test('T-PERF-003 a file that cannot be written or read is deleted, never kept as written', ({
    assert,
  }) => {
    const { held, io } = fake(
      { 'a.report.json': 'SECRET-VALUE', 'a.report.html': 'SECRET-VALUE' },
      { write: ['a.report.json'], read: ['a.report.html'] }
    )
    const kept = script.scrubFiles(['a.report.json', 'a.report.html'], ['SECRET-VALUE'], io)
    assert.deepEqual(kept, [])
    assert.isFalse(held.has('a.report.json'))
    assert.isFalse(held.has('a.report.html'))
  })

  test('T-PERF-003 a file that can be neither scrubbed nor deleted is returned, and the others are still done', ({
    assert,
  }) => {
    const { held, io } = fake(
      { 'a.report.json': 'SECRET-VALUE', 'a.report.html': 'SECRET-VALUE' },
      { write: ['a.report.json'], remove: ['a.report.json'] }
    )
    const kept = script.scrubFiles(['a.report.json', 'a.report.html'], ['SECRET-VALUE'], io)
    assert.deepEqual(kept, ['a.report.json'])
    assert.equal(held.get('a.report.html'), '[redacted]')
  })

  test('T-PERF-003 on the real file system the files are rewritten in place', ({ assert }) => {
    const folder = mkdtempSync(join(tmpdir(), 'lighthouse-report-'))
    try {
      const json = join(folder, 'page-1.report.json')
      const html = join(folder, 'page-1.report.html')
      writeFileSync(json, '{"Cookie":"dripnepal_cart=cart-token-1234567890"}')
      writeFileSync(html, '<script>cart-token-1234567890</script>')
      const kept = script.scrubFiles(
        [json, html, join(folder, 'page-1.report.none')],
        ['cart-token-1234567890']
      )
      assert.deepEqual(kept, [])
      assert.equal(readFileSync(json, 'utf8'), '{"Cookie":"dripnepal_cart=[redacted]"}')
      assert.equal(readFileSync(html, 'utf8'), '<script>[redacted]</script>')
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})
