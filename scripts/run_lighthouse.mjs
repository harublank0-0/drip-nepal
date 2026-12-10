// T-PERF-003 (docs/10 §6, docs/08 §10.1, docs/11 §12.3): Lighthouse on the
// storefront pages, report only.
//
//   node scripts/run_lighthouse.mjs --base <url> [--out <dir>] [--runs <n>] [path ...]
//
// Without paths it measures the home page `/`, the listing `/men`, the first
// product page the home page links to, and `/cart` and `/checkout` with a guest
// cart. Each page is measured --runs times (default 3) with Lighthouse's mobile
// defaults (a mid-range phone: simulated slow 4G and a 4× slower CPU), and the
// run with the median performance score is reported.
//
// The cart (scripts/lighthouse_cart.mjs): before the first of those two pages
// the script makes a guest cart through the app, as a browser would: it gets the
// product page for the session and `XSRF-TOKEN` cookies, reads the first variant
// that can be bought from the page's Inertia props, posts `addCartItem` with
// `X-XSRF-TOKEN`, and keeps the `dripnepal_cart` cookie of the answer. Lighthouse
// then sends all those cookies with every request of the two page loads
// (`--extra-headers`), so each is measured as a guest with one line in the cart.
// `/checkout` renders the delivery step, whose forms load on demand after
// hydration: that is what is measured. The cookie values are written into the
// reports as part of the run's settings, so they are removed from every report
// file Lighthouse wrote for such a page, before anything else is done with it, a
// failed run's files included (the job uploads the whole folder); a file that
// cannot be scrubbed is deleted, and one that cannot be deleted either fails the
// run (scripts/lighthouse_report.mjs). A cart that cannot be made is reported on
// stderr and in the table, and the two pages are skipped: that is not a failure,
// since the script is report-only.
//
// A page is measured as the page it was asked for: when the report says the load
// ended elsewhere (a `/checkout` that redirected to `/cart`, say), its row is
// "failed" with that reason and shows no figures. That counts as a page that
// cannot be measured, for any page of the run, so the script exits 1: a redirect
// the pages were not meant to make is a defect to be seen, like a page that does
// not load (the job is not a required check, docs/10 §5.4).
//
// The app is reached through a gzip proxy started here: production's Caddy
// compresses responses (`encode zstd gzip`, docker/Caddyfile) and the app
// does not, so without it the transfer sizes would be those of no proxy.
// Chrome offers zstd over HTTPS only, so plain-HTTP gzip is the closer
// stand-in. Product photos come from MEDIA_PUBLIC_URL, outside the proxy.
//
// It writes <out>/<page>.report.html and .json for each reported run and a
// Markdown table, to stdout and to $GITHUB_STEP_SUMMARY when set, beside the
// budgets of docs/08 §10.1. A missed budget is reported, never failed; the
// script exits 1 only when a page cannot be measured (a page skipped for want
// of a cart was not measured, and does not count). Lighthouse runs with error
// reporting off, so nothing is sent to a third party.
import { spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { createGzip } from 'node:zlib'
import { makeCart } from './lighthouse_cart.mjs'
import { scrubFiles, wrongPage } from './lighthouse_report.mjs'

const { values: args, positionals } = parseArgs({
  options: {
    base: { type: 'string' },
    out: { type: 'string', default: 'tmp/lighthouse' },
    runs: { type: 'string', default: '3' },
  },
  allowPositionals: true,
})
if (!args.base) {
  process.stderr.write(
    'usage: node scripts/run_lighthouse.mjs --base <url> [--out <dir>] [--runs <n>] [path ...]\n'
  )
  process.exit(2)
}
const base = new URL(args.base)
const out = resolve(args.out)
const runs = Math.max(1, Number.parseInt(args.runs, 10) || 1)
const LIGHTHOUSE = resolve('node_modules/.bin/lighthouse')

// docs/08 §10.1, the lab run's budgets: a regression guard (decided 2026-12-10, risks §2.3), not
// NFR-PERF-001's real-phone LCP p75 of 2.5 s. INP needs a person's input, so a lab run reports
// Total Blocking Time beside it.
const KB = 1024
const BUDGETS = { lcp: 4500, tbt: 200, cls: 0.1, transfer: 1024 * KB }

// The pages measured with a guest cart (the default list names them, and so does a path given on the command line).
const CART_PAGES = new Set(['/cart', '/checkout'])

// Text responses are gzip-compressed for a client that accepts it, as Caddy's `encode` does.
const COMPRESSIBLE = /^(text\/|application\/(javascript|json|manifest\+json|xml)|image\/svg\+xml)/

function startProxy() {
  const server = createServer((incoming, outgoing) => {
    const upstream = request(
      new URL(incoming.url ?? '/', base),
      { method: incoming.method, headers: { ...incoming.headers, host: base.host } },
      (response) => {
        response.on('error', () => outgoing.destroy())
        const headers = { ...response.headers }
        const type = String(headers['content-type'] ?? '')
        const accepts = /\bgzip\b/.test(String(incoming.headers['accept-encoding'] ?? ''))
        const body = incoming.method !== 'HEAD' && ![204, 304].includes(response.statusCode ?? 0)
        if (body && accepts && COMPRESSIBLE.test(type) && !headers['content-encoding']) {
          delete headers['content-length']
          headers['content-encoding'] = 'gzip'
          // The compressed bytes differ, so a strong ETag becomes weak, as a compressing proxy does.
          if (headers.etag && !headers.etag.startsWith('W/')) headers.etag = `W/${headers.etag}`
          headers.vary = headers.vary ? `${headers.vary}, Accept-Encoding` : 'Accept-Encoding'
          outgoing.writeHead(response.statusCode ?? 502, headers)
          response.pipe(createGzip()).pipe(outgoing)
        } else {
          outgoing.writeHead(response.statusCode ?? 502, headers)
          response.pipe(outgoing)
        }
      }
    )
    upstream.on('error', (error) => {
      outgoing.writeHead(502)
      outgoing.end(String(error))
    })
    incoming.pipe(upstream)
  })
  return new Promise((done) => {
    server.listen(0, '127.0.0.1', () => done(server))
  })
}

// One Lighthouse run of `path`, its report files at `<prefix>.report.{json,html}`. It runs
// asynchronously: the proxy in this process answers Chrome while it runs. `cart`, when the
// page needs one, is what `makeCart` answered: its cookies go with every request of the load,
// and are removed from the report files as soon as the run ends, whatever its exit code.
async function lighthouse(path, prefix, cart = null) {
  const child = spawn(
    LIGHTHOUSE,
    [
      `${proxy}${path}`,
      '--quiet',
      '--only-categories=performance',
      '--output=json',
      '--output=html',
      `--output-path=${prefix}`,
      '--no-enable-error-reporting',
      ...(cart ? [`--extra-headers=${JSON.stringify({ Cookie: cart.cookie })}`] : []),
      '--chrome-flags=--headless=new --no-sandbox',
    ],
    { stdio: ['ignore', 'inherit', 'inherit'] }
  )
  const exit = await new Promise((done) => {
    child.on('error', (error) => done(String(error)))
    child.on('close', (code, signal) => done(code ?? signal))
  })
  // Before the exit code is looked at: a run that failed can still have written its files.
  if (cart) {
    const kept = scrubFiles(
      ['json', 'html'].map((extension) => `${prefix}.report.${extension}`),
      [cart.cookie, ...cart.secrets]
    )
    if (kept.length > 0) {
      return { error: `the cookies could not be removed from ${kept.join(' and ')}` }
    }
  }
  if (exit !== 0) return { error: `Lighthouse exited with ${exit}` }
  let report
  try {
    report = JSON.parse(readFileSync(`${prefix}.report.json`, 'utf8'))
  } catch (error) {
    // Missing (deleted above, or never written) or not JSON: this page fails, the others go on.
    return {
      error: `no readable report: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
  if (report.runtimeError)
    return { error: `${report.runtimeError.code}: ${report.runtimeError.message}` }
  // The page measured is the page named, not one it redirected to.
  const elsewhere = wrongPage(report, path)
  if (elsewhere) return { error: elsewhere }
  // A run without a score or one of the metrics is a failed run, never a row of blanks.
  const score = report.categories.performance.score
  if (typeof score !== 'number') return { error: 'no performance score' }
  const metrics = {
    lcp: 'largest-contentful-paint',
    tbt: 'total-blocking-time',
    cls: 'cumulative-layout-shift',
    transfer: 'total-byte-weight',
  }
  const result = { score: Math.round(score * 100) }
  for (const [name, id] of Object.entries(metrics)) {
    const value = report.audits[id]?.numericValue
    if (!Number.isFinite(value)) return { error: `no ${id}` }
    result[name] = value
  }
  return result
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`
const mark = (text, over) => (over ? `${text} (over)` : text)

const server = await startProxy()
const proxy = `http://127.0.0.1:${server.address().port}`
let failed = false
try {
  mkdirSync(out, { recursive: true })
  let pages = positionals.map((path) => ({
    name: path.replace(/[^a-z0-9]+/gi, '_') || 'home',
    path,
  }))
  // The first product page the home page links to.
  let product = null
  const productOfHome = async () => {
    const home = await fetch(`${proxy}/`).then((response) => response.text())
    return home.match(/href="(\/p\/[^"?#]+)"/)?.[1] ?? null
  }
  if (pages.length === 0) {
    product = await productOfHome()
    if (!product) throw new Error('the home page links to no product: is the catalogue seeded?')
    pages = [
      { name: 'home', path: '/' },
      { name: 'listing', path: '/men' },
      { name: 'product', path: product },
      { name: 'cart', path: '/cart' },
      { name: 'checkout', path: '/checkout' },
    ]
  }

  // The guest cart of the cart pages, made once, when the first of them comes up.
  let cart = null
  async function guestCart() {
    if (cart) return cart
    try {
      product ??= await productOfHome()
      cart = product
        ? await makeCart(proxy, product)
        : { ok: false, reason: 'the home page links to no product' }
    } catch (error) {
      cart = { ok: false, reason: error instanceof Error ? error.message : String(error) }
    }
    if (!cart.ok) {
      process.stderr.write(
        `T-PERF-003: no guest cart (${cart.reason}); ${[...CART_PAGES].join(' and ')} are skipped\n`
      )
    }
    return cart
  }

  const rows = []
  for (const page of pages) {
    let held = null
    if (CART_PAGES.has(page.path)) {
      held = await guestCart()
      if (!held.ok) {
        // Not measured, and not a failure: the figures of the other pages stand.
        const cells = [
          `\`${page.path}\``,
          `skipped: no guest cart (${held.reason})`,
          '',
          '',
          '',
          '',
        ]
        rows.push(`| ${cells.join(' | ')} |`)
        continue
      }
    }
    const measured = []
    for (let run = 1; run <= runs; run++) {
      const prefix = join(out, `${page.name}-${run}`)
      const result = await lighthouse(page.path, prefix, held)
      if (result.error) {
        failed = true
        rows.push(`| \`${page.path}\` | failed: ${result.error} | | | | | |`)
        break
      }
      measured.push({ ...result, prefix })
    }
    if (measured.length < runs) continue
    // The run with the median performance score is reported; the others' files are removed.
    measured.sort((a, b) => a.score - b.score)
    const median = measured[Math.floor(measured.length / 2)]
    for (const run of measured) {
      for (const extension of ['json', 'html']) {
        const file = `${run.prefix}.report.${extension}`
        if (run === median) renameSync(file, join(out, `${page.name}.report.${extension}`))
        else rmSync(file)
      }
    }
    const listing = page.name === 'listing'
    const cells = [
      `\`${page.path}\``,
      median.score,
      mark(seconds(median.lcp), median.lcp > BUDGETS.lcp),
      mark(`${Math.round(median.tbt)} ms`, median.tbt > BUDGETS.tbt),
      mark(median.cls.toFixed(3), median.cls > BUDGETS.cls),
      mark(`${Math.round(median.transfer / KB)} KB`, listing && median.transfer > BUDGETS.transfer),
    ]
    rows.push(`| ${cells.join(' | ')} |`)
  }

  const summary = [
    `### Lighthouse, mobile (T-PERF-003, report only)`,
    '',
    `Median of ${runs} run(s) per page; simulated slow 4G and a 4× slower CPU. Lab budgets (docs/08 §10.1), a guard against regressions: LCP ≤ 4.5 s, CLS ≤ 0.1, the listing's first-load transfer ≤ 1 MB; INP ≤ 200 ms needs real input, so Total Blocking Time stands in for it here. NFR-PERF-001's LCP p75 ≤ 2.5 s is a target for real phones, which this run does not measure.`,
    '',
    ...(pages.some((page) => CART_PAGES.has(page.path))
      ? [
          `\`/cart\` and \`/checkout\` are measured as a guest with one line in the cart: the first variant of the product page that can be bought, added through the app as a browser adds it (the page's cookies, then \`addCartItem\`). \`/checkout\` shows the delivery step, whose forms load on demand after hydration. 08 §10.1's lab row names the cart and the checkout.`,
          '',
        ]
      : []),
    `A lab run, unlike production: HTTP/1.1 without TLS behind a gzip proxy (Caddy serves HTTP/2 over TLS), the runner's Chrome, a synthetic catalogue, and development mode, which has no CSP. Compare its figures from run to run, not with field data.`,
    '',
    '| Page | Score | LCP | TBT | CLS | Transfer |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
  ].join('\n')
  process.stdout.write(`${summary}\n`)
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`)
} catch (error) {
  failed = true
  process.stderr.write(`T-PERF-003: ${error instanceof Error ? error.message : String(error)}\n`)
} finally {
  server.close()
}
process.exit(failed ? 1 : 0)
