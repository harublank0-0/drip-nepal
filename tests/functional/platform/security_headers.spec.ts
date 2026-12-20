import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { test } from '@japa/runner'
import router from '@adonisjs/core/services/router'
import env from '#start/env'
import { hmacKeys } from '#config/crypto'
import { csp } from '#config/shield'
import { isTokenAddress } from '#middleware/security_headers_middleware'
import { TOKEN_PAGES } from '#modules/notifications/jobs/send_email'
import { signOrderLink } from '#modules/orders/domain/order_link'
import { insertGuestOrder } from '#tests/support/schema_rows'

/*
 * T-SEC-035, the report-only part (docs/07 §7.3, RF-34): every answer of the
 * server carries the browser headers, because they are set in the server
 * middleware stack, before the health answers. That includes an unknown URL's
 * 404 page, which never reaches the router middleware (docs/07 note 35), the
 * API's problem answers, health answers and static files. The CSP
 * headers carry one nonce, new on every request, and the root view's inline
 * theme script carries the same one. They are on in every environment except
 * development, this test run included. CSP_REPORT_URI is unset here
 * (.env.test), so no report endpoint is named unless a test sets one.
 *
 * With one set, every answer names it but those of the pages whose address holds
 * a token (docs/07 §3.8, TM-14), since a CSP report carries the address of its
 * page: no report leaves them, whatever they answer, and both policies stay in
 * force. Two checks keep the list whole: the routes with a `:token` parameter,
 * and the pages that the emails link with `?token=`.
 */

const base = () => `http://${env.get('HOST')}:${env.get('PORT')}`

const nonceOf = (policy: string | null) => /'nonce-([^']+)'/.exec(policy ?? '')?.[1]

const target = (nonce: string) =>
  `default-src 'self'; script-src 'self' 'nonce-${nonce}' 'report-sample'; style-src 'self' 'nonce-${nonce}' 'report-sample'; ` +
  `style-src-attr 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; ` +
  `connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'; ` +
  `object-src 'none'`

const enforced = (nonce: string) =>
  `default-src 'self'; script-src 'self' 'nonce-${nonce}' 'report-sample'; style-src 'self' 'unsafe-inline'; ` +
  `img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; form-action 'self'; ` +
  `frame-ancestors 'none'; base-uri 'self'; object-src 'none'`

const REPORT_URI = 'https://o1.ingest.sentry.io/api/2/security/?sentry_key=k'

// What a policy ends with when it reports.
const REPORTING = `; report-uri ${REPORT_URI}; report-to csp-endpoint`

// Runs `run` with a report endpoint configured, as staging and production have one.
async function whileReporting<T>(run: () => Promise<T>) {
  const saved = csp.reportUri
  csp.reportUri = REPORT_URI
  try {
    return await run()
  } finally {
    csp.reportUri = saved
  }
}

// The answer to a visit of `path`, redirects not followed, with a report endpoint configured.
const visitReporting = (path: string) =>
  whileReporting(async () => {
    const response = await fetch(`${base()}${path}`, {
      headers: { Accept: 'text/html' },
      redirect: 'manual',
    })
    await response.arrayBuffer()
    return response
  })

test.group('T-SEC-035 browser headers on every answer', () => {
  test('T-SEC-035 {label} carries the browser headers')
    .with([
      { label: 'an unknown URL (the 404 page)', path: '/t-sec-035-no-such-page', status: 404 },
      { label: 'a routed page', path: '/dev/design-system', status: 200 },
      { label: 'a static file', path: '/favicon.png', status: 200 },
      { label: 'a health answer', path: '/health/live', status: 200 },
      { label: 'an API problem answer', path: '/api/v1/t-sec-035-no-such-operation', status: 404 },
    ])
    .run(async ({ assert }, { path, status }) => {
      const response = await fetch(`${base()}${path}`, { headers: { Accept: 'text/html' } })
      await response.arrayBuffer()
      assert.equal(response.status, status)
      assert.equal(response.headers.get('x-frame-options'), 'DENY')
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
      assert.equal(
        response.headers.get('strict-transport-security'),
        'max-age=15552000; includeSubDomains'
      )
      const enforcedHeader = response.headers.get('content-security-policy')
      const nonce = nonceOf(enforcedHeader)
      assert.match(nonce ?? '', /^[\w-]{16,}$/)
      assert.equal(enforcedHeader, enforced(nonce!))
      assert.equal(response.headers.get('content-security-policy-report-only'), target(nonce!))
      assert.isNull(response.headers.get('reporting-endpoints'))
      // The headers come without a session: health answers create none (T-SEC-009).
      if (path === '/health/live') assert.isNull(response.headers.get('set-cookie'))
    })

  test('T-SEC-035 the theme script carries the header nonce, new on every request', async ({
    assert,
  }) => {
    const nonces = []
    for (let visit = 0; visit < 2; visit++) {
      const response = await fetch(`${base()}/t-sec-035-no-such-page`, {
        headers: { Accept: 'text/html', Cookie: 'dn_theme=system' },
      })
      const html = await response.text()
      const scriptNonce = /<script nonce="([^"]*)">document\.documentElement/.exec(html)?.[1]
      const headerNonce = nonceOf(response.headers.get('content-security-policy'))
      const reportOnlyNonce = nonceOf(response.headers.get('content-security-policy-report-only'))
      assert.isString(scriptNonce)
      assert.equal(scriptNonce, headerNonce)
      assert.equal(scriptNonce, reportOnlyNonce)
      nonces.push(scriptNonce)
    }
    assert.notEqual(nonces[0], nonces[1])
  })

  test('T-SEC-035 a report endpoint is named in both policies and Reporting-Endpoints', async ({
    assert,
  }) => {
    const response = await visitReporting('/t-sec-035-no-such-page')
    const enforcedHeader = response.headers.get('content-security-policy')
    const nonce = nonceOf(enforcedHeader)!
    assert.equal(enforcedHeader, enforced(nonce) + REPORTING)
    assert.equal(
      response.headers.get('content-security-policy-report-only'),
      target(nonce) + REPORTING
    )
    assert.equal(response.headers.get('reporting-endpoints'), `csp-endpoint="${REPORT_URI}"`)
  })

  // Every inline script the server writes must carry the nonce, or the enforced
  // policy refuses it: here the Vite refresh preamble, written because the dev
  // server runs under `node ace test`, and the theme script for `system`.
  test('T-SEC-035 every inline script of a page carries the header nonce', async ({ assert }) => {
    const response = await fetch(`${base()}/dev/design-system`, {
      headers: { Accept: 'text/html', Cookie: 'dn_theme=system' },
    })
    const html = await response.text()
    const nonce = nonceOf(response.headers.get('content-security-policy'))
    const inline = [...html.matchAll(/<script\b([^>]*)>/g)]
      .map((match) => match[1])
      .filter(
        (attributes) => !/\bsrc=/.test(attributes) && !/type="application\/json"/.test(attributes)
      )
    assert.isAtLeast(inline.length, 2)
    for (const attributes of inline) assert.include(attributes, `nonce="${nonce}"`)
  })
})

// A token of no kind: it opens nothing, and its page is a token page all the same.
const TOKEN = 'a-token-that-opens-nothing'

type Visit = { label: string; status: number; path: () => string | Promise<string> }

const TOKEN_VISITS: Visit[] = [
  { label: 'the link of a chat’s email', status: 200, path: () => `/messages/open/${TOKEN}` },
  {
    label: 'the stop link of a chat’s email',
    status: 200,
    path: () => `/messages/emails/${TOKEN}`,
  },
  { label: 'the tracking link', status: 200, path: () => `/track/open/${TOKEN}` },
  {
    label: 'the link that confirms an email',
    status: 200,
    path: () => `/verify-email?token=${TOKEN}`,
  },
  { label: 'the password reset', status: 200, path: () => `/reset-password?token=${TOKEN}` },
  { label: 'the two-step set-up', status: 200, path: () => `/mfa?token=${TOKEN}` },
  // An unknown URL, which never reaches the router middleware.
  { label: 'a 404 under a token’s page', status: 404, path: () => `/messages/open/${TOKEN}/more` },
  { label: 'a 404 under a page with ?token=', status: 404, path: () => `/verify-email/${TOKEN}` },
  {
    label: 'a redirect from a token’s page',
    status: 302,
    path: async () => {
      const order = await insertGuestOrder()
      const inAnHour = new Date(Date.now() + 3_600_000)
      return `/track/open/${signOrderLink(hmacKeys.orderLink.release(), order.number, inAnHour)}`
    },
  },
]

test.group('T-SEC-035 no page whose address holds a token reports it', () => {
  test(
    'T-SEC-035 {label} names no report endpoint, sends no referrer, and both policies stay in force'
  )
    .with(TOKEN_VISITS)
    .run(async ({ assert }, { path, status }) => {
      const response = await visitReporting(await path())
      assert.equal(response.status, status)
      // Also the answers that no controller wrote: a 404 under a token's page, and a redirect.
      assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
      const enforcedHeader = response.headers.get('content-security-policy')
      const nonce = nonceOf(enforcedHeader)!
      assert.equal(enforcedHeader, enforced(nonce))
      assert.equal(response.headers.get('content-security-policy-report-only'), target(nonce))
      assert.isNull(response.headers.get('reporting-endpoints'))
    })

  test('T-SEC-035 the ordinary pages beside them still report: {path}')
    .with([
      { path: '/login', status: 200 },
      { path: '/track', status: 200 },
      { path: '/forgot-password', status: 200 },
      // A whole segment is compared, so these are no token pages.
      { path: '/messages/opening', status: 404 },
      { path: '/mfa-help', status: 404 },
    ])
    .run(async ({ assert }, { path, status }) => {
      const response = await visitReporting(path)
      assert.equal(response.status, status)
      const enforcedHeader = response.headers.get('content-security-policy')
      const nonce = nonceOf(enforcedHeader)!
      assert.equal(enforcedHeader, enforced(nonce) + REPORTING)
      assert.equal(
        response.headers.get('content-security-policy-report-only'),
        target(nonce) + REPORTING
      )
      assert.equal(response.headers.get('reporting-endpoints'), `csp-endpoint="${REPORT_URI}"`)
    })

  test('T-SEC-035 an ordinary page near them sets no referrer policy of its own: {path}')
    .with([
      { path: '/messages/opening' },
      { path: '/mfa-help' },
      { path: '/t-sec-035-no-such-page' },
    ])
    .run(async ({ assert }, { path }) => {
      const response = await visitReporting(path)
      assert.equal(response.status, 404)
      assert.isNull(response.headers.get('referrer-policy'))
    })

  test('T-SEC-035 every route with a token in its address is in the list', ({ assert }) => {
    // In a full run other specs have added routes of their own, under `/__test__/`: no page of the app.
    const patterns = Object.values(router.toJSON())
      .flat()
      .map((route) => route.pattern)
      .filter((pattern) => /:\w*token/i.test(pattern) && !pattern.startsWith('/__test__/'))
    // The three that exist today, so the search is known to find them.
    assert.includeMembers(patterns, [
      '/track/open/:token',
      '/messages/open/:token',
      '/messages/emails/:token',
    ])
    assert.deepEqual(
      patterns.filter((pattern) => !isTokenAddress(pattern)),
      [],
      'add the page to TOKEN_ADDRESS_PREFIXES: its address would go out in CSP reports'
    )
  })

  test('T-SEC-035 every page that an email links with ?token= is in the list, and one place makes those links', async ({
    assert,
  }) => {
    const pages = Object.values(TOKEN_PAGES)
    assert.isNotEmpty(pages)
    assert.deepEqual(
      pages.filter((page) => !isTokenAddress(page)),
      [],
      'add the page to TOKEN_ADDRESS_PREFIXES: its address would go out in CSP reports'
    )

    // The links are made by `tokenLink` of the send job, which reads TOKEN_PAGES. Another line that puts
    // a token into a query would escape the check above, so it fails here first.
    const found: string[] = []
    for (const folder of ['app', 'resources/views/emails']) {
      const root = join(process.cwd(), folder)
      for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
        if (!entry.isFile()) continue
        const file = join(entry.parentPath, entry.name)
        const source = await readFile(file, 'utf8')
        const code = source
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/\{\{--[\s\S]*?--\}\}/g, '')
          .replace(/(^|\s)\/\/.*$/gm, '$1')
        for (const line of code.split('\n')) {
          if (/[?&]token=|searchParams\.(?:set|append)\(\s*['"`]token/i.test(line)) {
            found.push(`${relative(process.cwd(), file)}: ${line.trim()}`)
          }
        }
      }
    }
    assert.deepEqual(found.sort(), [
      // The address a courier calls (docs/06 §12), which no browser opens: a seller's page shows it as text.
      "app/controllers/support/shop_logistics.ts: return `${appUrl.replace(/\\/$/, '')}/api/v1/webhooks/couriers/${providerCode}/${accountId}?token=${token}`",
      "app/modules/notifications/jobs/send_email.ts: url.searchParams.set('token', token)",
    ])
  })
})
