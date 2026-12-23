// T-ARCH-002 (docs/03 §3.3, docs/09 §13.8): a running production server
// renders its server-rendered pages without `X-Inertia`, and React hydrates
// them in a browser with no error or warning.
//
//   node scripts/check_hydration.mjs [--base <url>] [--storefront]
//
// Without `--storefront` the page is the 404 page of an unknown URL, which
// needs no database, so it runs against the bare image. For each theme (no cookie, `dark`, and
// `system` under a light and a dark colour scheme) it checks:
// 1. the HTML answer: status 404, the page object as a JSON data block,
//    `#app` already holding the rendered page, and for `system` the inline
//    theme script's nonce equal to the one in both CSP headers;
// 2. in headless Chromium: React's root appears on `#app` and no node the
//    server rendered into `#app` is removed, so React adopted the markup
//    (hydrateRoot) instead of painting again (createRoot clears the
//    container, RF-08; so does a hydration error's client-side fallback),
//    no console error or warning, no page error, no violation of either
//    CSP policy (enforced or report-only, docs/07 §7.3), the theme class on
//    <html>, and the chrome colour of the theme-color tags.
// CI runs it against the production image (scripts/check_image.sh) after
// installing Chromium (`pnpm exec playwright install chromium`).
//
// With `--storefront` it opens the pages a shopper meets, which need a database
// with a catalogue: the home page, a listing, a search, the first product the
// home page links to, the cart, the order lookup and the sign-in pages. Each is
// opened once, by a browser with another time zone and language than the
// server's, since a date or a number written in the browser's own way is what
// makes the two disagree (docs/09 §13.8 rule 2), and must pass the browser
// checks of 2. CI runs it on the build that Lighthouse measures.
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'

const { values: args } = parseArgs({
  options: {
    base: { type: 'string', default: 'http://127.0.0.1:3399' },
    storefront: { type: 'boolean', default: false },
  },
})
const url = new URL('/t-arch-002-no-such-page', args.base).href
const STOREFRONT = [
  '/',
  '/men',
  '/search?q=shirt',
  '/cart',
  '/track',
  '/login',
  '/signup',
  '/forgot-password',
]
// THEME_COLORS of shared/ui/theme.ts, which T-UI-001 ties to the root view and
// T-UI-003 ties to this copy and to the `--background` tokens.
const COLORS = { light: '#ffffff', dark: '#121212' }
const CASES = [
  { label: 'no cookie', cookie: null, scheme: 'light', expected: 'light' },
  { label: 'dark', cookie: 'dark', scheme: 'light', expected: 'dark' },
  { label: 'system, light scheme', cookie: 'system', scheme: 'light', expected: 'light' },
  { label: 'system, dark scheme', cookie: 'system', scheme: 'dark', expected: 'dark' },
]

/*
 * The one violation the page is known to cause (docs/08 §5.7): sonner inserts
 * its stylesheet as a <style> element without the nonce, which the report-only
 * target policy refuses. The same CSS is in the CSS bundle, so toasts keep
 * their styles once M7 enforces the target; before then the injection has to
 * stop, or every page load sends a report (docs/07 note 36). sonner inserts
 * it once, when its module loads, appending the element empty and then
 * writing its text, so it gives two reports in a row: one with no sample,
 * then one whose sample ('report-sample') is the start of sonner's CSS. Only
 * that one adjacent pair is excused; any other report fails the check.
 */
const SONNER_SAMPLE = '[data-sonner-toaster]'
const isStyleReport = (violation) =>
  violation.disposition === 'report' && violation.directive === 'style-src-elem'
function unexpectedViolations(violations) {
  const pair = violations.findIndex(
    (violation, index) =>
      index > 0 &&
      isStyleReport(violation) &&
      violation.sample.startsWith(SONNER_SAMPLE) &&
      isStyleReport(violations[index - 1]) &&
      violations[index - 1].sample === ''
  )
  return pair === -1
    ? violations
    : violations.filter((_, index) => index !== pair && index !== pair - 1)
}

const problems = []

// The storefront's pages as cases of the browser check, the first product of the home page among them.
async function storefrontCases() {
  const home = await fetch(new URL('/', args.base), { headers: { Accept: 'text/html' } })
  const product = /href="(\/p\/[^"?#]+)"/.exec(await home.text())?.[1]
  if (!product) problems.push('the home page links to no product: is the catalogue there?')
  return [...STOREFRONT, ...(product ? [product] : [])].map((path) => ({
    label: path,
    page: new URL(path, args.base).href,
    cookie: null,
    scheme: 'light',
    expected: 'light',
    options: { timezoneId: 'America/New_York', locale: 'ne-NP' },
  }))
}

if (!args.storefront) await checkAnswer()

// 1. The server's answer, as any client without JavaScript gets it.
async function checkAnswer() {
  const response = await fetch(url, { headers: { Accept: 'text/html' } })
  const html = await response.text()
  if (response.status !== 404) problems.push(`${url} answered ${response.status}, not 404`)
  if (response.headers.get('x-inertia')) problems.push('the HTML answer carries X-Inertia')
  if (!/<script data-page="app" type="application\/json">/.test(html)) {
    problems.push('the page object is not a JSON data block')
  }
  if (!/<div(?=[^>]*\bid="app")(?=[^>]*\bdata-server-rendered="true")[^>]*>\s*<[a-z]/i.test(html)) {
    problems.push('#app is empty: the server did not render the page')
  }

  // The nonce (docs/07 §7.3): the `system` page's inline theme script carries
  // the nonce of both CSP headers, which every answer has, this unknown URL's
  // included (docs/07 note 35). Browsers hide a nonce from the DOM, so the raw
  // HTML is read.
  const nonceOf = (policy) => /'nonce-([^']+)'/.exec(policy ?? '')?.[1]
  const system = await fetch(url, { headers: { Accept: 'text/html', Cookie: 'dn_theme=system' } })
  const systemHtml = await system.text()
  const scriptNonce = /<script nonce="([^"]*)">document\.documentElement/.exec(systemHtml)?.[1]
  const enforcedNonce = nonceOf(system.headers.get('content-security-policy'))
  const reportOnlyNonce = nonceOf(system.headers.get('content-security-policy-report-only'))
  if (!enforcedNonce) problems.push('the system page has no Content-Security-Policy nonce')
  if (!reportOnlyNonce) {
    problems.push('the system page has no Content-Security-Policy-Report-Only nonce')
  }
  if (!scriptNonce || scriptNonce !== enforcedNonce || scriptNonce !== reportOnlyNonce) {
    problems.push(
      `the theme script's nonce "${scriptNonce ?? '(none)'}" differs from the CSP headers' "${enforcedNonce}" and "${reportOnlyNonce}"`
    )
  }
}

// 2. Hydration in a browser. Both CSP headers apply. A violation of either
//    fires `securitypolicyviolation`, which the check collects: Chromium logs
//    a report-only violation at console level `info` only.
const cases = args.storefront ? await storefrontCases() : CASES
const browser = await chromium.launch()
try {
  for (const { label, page: address = url, cookie, scheme, expected, options } of cases) {
    const context = await browser.newContext({ colorScheme: scheme, ...options })
    if (cookie) await context.addCookies([{ name: 'dn_theme', value: cookie, url }])
    const page = await context.newPage()
    // Counts the nodes removed from #app from the first byte of the document:
    // the parser only adds them, and hydration keeps them.
    await page.addInitScript(() => {
      window.__cspViolations = []
      document.addEventListener('securitypolicyviolation', (event) => {
        window.__cspViolations.push({
          disposition: event.disposition,
          directive: event.violatedDirective,
          blocked: event.blockedURI || '(inline)',
          sample: event.sample,
        })
      })
      window.__appRemovals = 0
      new MutationObserver((records) => {
        for (const record of records) {
          if (record.target.id === 'app') window.__appRemovals += record.removedNodes.length
        }
      }).observe(document, { childList: true, subtree: true })
    })
    const messages = []
    page.on('console', (message) => {
      // The page itself answers 404 on purpose, and Chromium logs that.
      const ownStatus = message.location().url === url && message.text().includes('status of 404')
      if (!ownStatus && (message.type() === 'error' || message.type() === 'warning')) {
        messages.push(`console ${message.type()}: ${message.text()}`)
      }
    })
    page.on('pageerror', (error) => messages.push(`page error: ${error.message}`))
    const answer = await page.goto(address, { waitUntil: 'load' })
    if (args.storefront && !answer?.ok()) {
      problems.push(`${label}: answered ${answer?.status() ?? 'nothing'}`)
    }
    const hydrated = await page
      .waitForFunction(
        () =>
          Object.keys(document.querySelector('#app') ?? {}).some((key) =>
            key.startsWith('__reactContainer$')
          ),
        undefined,
        { timeout: 10_000 }
      )
      .then(() => true)
      .catch(() => false)
    // A hydration mismatch is reported after the first commit.
    await page.waitForTimeout(500)
    const state = await page.evaluate(() => ({
      violations: window.__cspViolations,
      removals: window.__appRemovals,
      className: document.documentElement.className,
      chrome: [...document.querySelectorAll('meta[name="theme-color"]')]
        .filter((meta) => !meta.media || matchMedia(meta.media).matches)
        .map((meta) => meta.getAttribute('content')),
    }))
    if (!hydrated) problems.push(`${label}: React did not start on #app within 10 s`)
    if (state.removals !== 0) {
      problems.push(
        `${label}: ${state.removals} server-rendered node(s) removed from #app: React painted again instead of hydrating`
      )
    }
    for (const message of messages) problems.push(`${label}: ${message}`)
    for (const violation of unexpectedViolations(state.violations)) {
      const { disposition, directive, blocked, sample } = violation
      problems.push(`${label}: CSP violation (${disposition} ${directive} ${blocked} "${sample}")`)
    }
    if (state.className !== expected) {
      problems.push(`${label}: <html class="${state.className}">, expected "${expected}"`)
    }
    if (state.chrome.join() !== COLORS[expected]) {
      problems.push(
        `${label}: theme-color ${state.chrome.join() || '(none)'}, expected ${COLORS[expected]}`
      )
    }
    await context.close()
  }
} finally {
  await browser.close()
}

if (problems.length > 0) {
  process.stderr.write(`T-ARCH-002:\n${problems.join('\n')}\n`)
  process.exit(1)
}
process.stdout.write(
  args.storefront
    ? `T-ARCH-002: ${cases.length} storefront pages hydrate with no error\n`
    : `T-ARCH-002: ${url} is server-rendered and hydrates with no error in ${CASES.length} theme cases\n`
)
