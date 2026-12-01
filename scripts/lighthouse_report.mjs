// What scripts/run_lighthouse.mjs checks of a Lighthouse report's files and
// content, apart from the figures (T-PERF-003, docs/08 §10.1; R1-S part
// 4g-iii-b). Node built-ins only, and nothing runs on import:
// tests/unit/scripts/lighthouse_report.spec.ts calls the pieces.
//
// - `wrongPage`: whether the report is of the page that was asked for. A page
//   that redirects (a `/checkout` that sends an empty cart to `/cart`) is
//   measured as the page it landed on, and its figures would be shown under
//   the wrong name. The report names where the page ended up in
//   `finalDisplayedUrl` (Lighthouse 13: the URL shown after the load, which a
//   client-side redirect changes) and `mainDocumentUrl` (its deprecated twin is
//   `finalUrl`: the last document request, which a server redirect changes). Each
//   of those present must be the page asked for, and a report with none is not
//   trusted; only the path is compared, since the proxy's port is the run's own.
// - `scrubFiles`: the reports record the run's settings, `extraHeaders` among
//   them, and a page measured with a cart sent its cookies there. The report files
//   are uploaded by the job, so the cookie values are replaced in every file
//   Lighthouse wrote, and a file that cannot be scrubbed is deleted, never kept as
//   written.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

// The path of a URL or of a path, without a trailing slash (the root stays `/`); null when it is neither.
export function pathOf(value) {
  if (typeof value !== 'string') return null
  try {
    const { pathname } = new URL(value, 'http://lab.invalid')
    return pathname.length > 1 ? pathname.replace(/\/+$/, '') || '/' : pathname
  } catch {
    return null
  }
}

// The paths a report says the page ended up on: where the load ended (`finalDisplayedUrl`, which a
// client-side redirect changes) and the last document request (`mainDocumentUrl`, which a server
// redirect changes, and `finalUrl`, its deprecated twin); those it names, without repeats.
export function landedPaths(report) {
  const urls = [report?.finalDisplayedUrl, report?.mainDocumentUrl, report?.finalUrl]
  return [...new Set(urls.map(pathOf).filter((path) => path !== null))]
}

// Null when the report is of the page named by `path`; otherwise why it is not.
export function wrongPage(report, path) {
  const wanted = pathOf(path)
  const landed = landedPaths(report)
  if (landed.length === 0) {
    return 'the report names no final URL, so the page it measured is not known'
  }
  const elsewhere = landed.find((landedOn) => landedOn !== wanted)
  return elsewhere === undefined ? null : `the page landed on ${elsewhere}, not ${wanted}`
}

// `text` with each of `secrets` replaced, the longest first (the whole `Cookie` header before the values in it).
export function scrubbed(text, secrets) {
  let result = text
  const longestFirst = [...secrets].filter((secret) => secret !== '')
  longestFirst.sort((a, b) => b.length - a.length)
  for (const secret of longestFirst) result = result.split(secret).join('[redacted]')
  return result
}

const fileIo = {
  exists: existsSync,
  read: (file) => readFileSync(file, 'utf8'),
  write: writeFileSync,
  remove: (file) => rmSync(file, { force: true }),
}

/*
 * Scrubs each of `files` that exists. One that cannot be read or written is deleted; the files
 * that could be neither scrubbed nor deleted are returned, which the caller treats as a failed
 * run, since the job would upload them. `io` is the file system, replaceable in a test.
 */
export function scrubFiles(files, secrets, io = fileIo) {
  const kept = []
  for (const file of files) {
    if (!io.exists(file)) continue
    try {
      io.write(file, scrubbed(io.read(file), secrets))
    } catch {
      try {
        io.remove(file)
      } catch {
        kept.push(file)
      }
    }
  }
  return kept
}
