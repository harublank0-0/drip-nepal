// What k6 and the event streams say about a run (T-PERF-001): each target of tests/load/plan.js,
// and how long a message took to reach the other side.
import { readFileSync } from 'node:fs'
import { outFile, percentile, readJson } from './common.mjs'

const SIGNAL_P95_MS = 2_000

const read = (name) => {
  try {
    return readFileSync(outFile(name), 'utf8')
  } catch {
    return ''
  }
}

// The measured value a rule is about, as the summary prints it.
export function measured(metric) {
  const values = metric?.values ?? {}
  if (metric?.type === 'trend') return `p95 ${Math.round(values['p(95)'])} ms of ${values.count}`
  if (metric?.type === 'rate') {
    const all = values.passes + values.fails
    return `${Math.round(values.rate * 10_000) / 100} % of ${all}`
  }
  return `${values.count ?? 0}`
}

// A target on something that never happened is not met: the load did not run as planned.
function neverHappened(metric) {
  if (metric === undefined) return true
  if (metric.type === 'trend') return !metric.values.count
  if (metric.type === 'rate') return !(metric.values.passes + metric.values.fails)
  return false
}

export function targetChecks(k6) {
  const exit = read('k6_exit').trim()
  if (!k6) {
    return [{ name: 'k6 wrote its summary', ok: false, detail: `it ended with ${exit || 'none'}` }]
  }
  // 99 is a target that was not met, which the lines below name.
  const checks = [
    { name: 'k6 ran to its end', ok: ['0', '99'].includes(exit), detail: `it ended with ${exit}` },
  ]
  for (const name of k6.targets) {
    const metric = k6.metrics[name]
    // A counter nobody ever added to is not in the summary: its count is zero.
    if (metric === undefined && ['server_errors', 'orders_wrong'].includes(name)) {
      checks.push({ name: `${name} count==0`, ok: true, detail: '0' })
    } else if (neverHappened(metric)) {
      checks.push({ name, ok: false, detail: 'nothing was measured' })
    } else {
      for (const [rule, { ok }] of Object.entries(metric.thresholds ?? {})) {
        checks.push({ name: `${name} ${rule}`, ok, detail: measured(metric) })
      }
    }
  }
  return checks
}

/*
 * From just before a message was sent until the last open page of the other side had its signal,
 * so the time of the request is in it. A signal that never came counts as the longest of all.
 */
export function signals() {
  const streams = readJson(outFile('streams.json'))
  const sent = [
    ...read('k6_console.log').matchAll(/sent ([0-9a-f-]{36}) (\d+) (customer|shop)/g),
  ].map(([, id, at, side]) => ({
    id,
    at: Number(at),
    other: side === 'shop' ? 'customer' : 'shop',
  }))
  const delays = sent.map(({ id, at, other }) => {
    const seen = streams?.receipts[id]?.[other]
    return seen ? seen.last - at : Number.POSITIVE_INFINITY
  })
  const value = (share) => {
    const delay = percentile(delays, share)
    return Number.isFinite(delay) ? delay : null
  }
  return {
    sent: sent.length,
    lost: delays.filter((delay) => !Number.isFinite(delay)).length,
    p50: value(0.5),
    p95: value(0.95),
    p99: value(0.99),
    streams: {
      asked: streams?.asked ?? 0,
      opened: streams?.opened ?? 0,
      dropped: streams?.dropped.length ?? 0,
      open_at_end: streams?.open_at_end ?? 0,
    },
  }
}

export function signalChecks(found) {
  const { streams } = found
  return [
    {
      name: 'every event stream opened and stayed open',
      ok: streams.opened > 0 && streams.opened === streams.asked && streams.dropped === 0,
      detail: `${streams.opened} of ${streams.asked} opened, ${streams.dropped} dropped`,
    },
    {
      name: `a message reaches the other side, p95 <= ${SIGNAL_P95_MS} ms`,
      ok: found.p95 !== null && found.p95 <= SIGNAL_P95_MS,
      detail: `p95 ${found.p95 ?? 'never'} ms of ${found.sent}, ${found.lost} never arrived`,
    },
  ]
}
