// T-PERF-001: the job summary of a run, in Markdown on stdout. It reads the files of `out/` only and
// never fails: a part without its file says so. scripts/load/check_run.mjs judges the run.
// Usage: LOAD_DIR=<dir> node scripts/load/summary.mjs >> "$GITHUB_STEP_SUMMARY"
import { availableParallelism, cpus, totalmem } from 'node:os'
import { CONTAINERS, outFile, readJson, readJsonLines } from './common.mjs'

const k6 = readJson(outFile('k6_summary.json'))
const results = readJson(outFile('results.json'))
const samples = readJsonLines(outFile('samples.jsonl'))
const waits = readJsonLines(outFile('waits.jsonl'))

const print = (...lines) => console.log(lines.join('\n'))
const cell = (value) => String(value).replaceAll('|', '\\|').replaceAll('\n', ' ')
const row = (values) => `| ${values.map(cell).join(' | ')} |`
function table(head, rows) {
  if (rows.length === 0) return print('Nothing was measured.', '')
  return print(row(head), row(head.map(() => '---')), ...rows.map(row), '')
}
const ms = (value) => (Number.isFinite(value) ? `${Math.round(value)}` : '-')
const most = (values) => (values.length === 0 ? null : Math.max(...values))

const { plan } = k6 ?? {}
print(
  '## T-PERF-001 load test',
  '',
  `Runner: ${availableParallelism()} CPUs (${cpus()[0]?.model ?? 'unknown'}), ${Math.round(totalmem() / 1024 ** 3)} GiB of memory. ` +
    '`web` and `worker` share 2 CPUs with 1 GiB each, PostgreSQL 18.4 has 1 CPU and 1 GiB with ' +
    '25 connections, and the load runs on the fourth CPU.',
  '',
  plan
    ? `Plan: ${plan.minutes} minutes steady, 2 minutes at ${plan.rush} times the page views, 1 minute after.`
    : 'k6 wrote no summary.',
  '',
  'Not in these numbers: the network path to Nepal, TLS, Cloudflare and Caddy, a managed database ' +
    'with its own disk and network, and a real mail provider. The CPUs belong to a shared machine, so compare runs, ' +
    'not single milliseconds.',
  ''
)

print('### Checks', '')
table(
  ['', 'Check', 'Measured'],
  (results?.checks ?? [])
    .toSorted((a, b) => Number(a.ok) - Number(b.ok))
    .map((check) => [check.ok ? 'holds' : '**FAILS**', check.name, check.detail])
)

// The requests of one set of tags: `tags` as tests/load/plan.js names them.
function requests(label, tags, target = '') {
  const time = k6?.metrics[`http_req_duration{${tags}}`]?.values
  const failed = k6?.metrics[`http_req_failed{${tags}}`]?.values
  if (!time?.count) return null
  const errors = failed ? `${Math.round(failed.rate * 10_000) / 100} %` : '-'
  return [label, time.count, ms(time.med), ms(time['p(95)']), ms(time['p(99)']), errors, target]
}
const HEAD = ['', 'Requests', 'p50 ms', 'p95 ms', 'p99 ms', 'Errors', 'Target']
const show = (title, rows) => {
  print(`### ${title}`, '')
  table(HEAD, rows.filter(Boolean))
}
const PHASES = ['steady', 'rush', 'after']

show('Pages', [
  requests('Steady', 'kind:browse,phase:steady', 'p95 <= 300 ms, errors < 1 %'),
  requests('Steady, before the flood from one address', 'kind:browse,flood:off'),
  requests('Steady, with the flood', 'kind:browse,flood:on'),
  requests('Rush', 'kind:browse,phase:rush', 'reported; no 5xx but SERVICE_BUSY'),
  requests('First 30 s after the rush', 'kind:browse,phase:settle', 'reported'),
  requests('From 30 s after the rush', 'kind:browse,phase:after', 'p95 <= 300 ms'),
])
show(
  'Pages, one by one',
  ['home', 'men', 'listing', 'search', 'product', 'cart'].flatMap((page) =>
    ['steady', 'rush'].map((phase) => requests(`${page}, ${phase}`, `step:${page},phase:${phase}`))
  )
)
show('Orders', [
  requests('Add to cart', 'step:add_to_cart'),
  requests('Quote', 'step:quote'),
  requests('placeOrder', 'step:place_order', 'p95 <= 800 ms'),
  ...PHASES.map((phase) => requests(`placeOrder, ${phase}`, `step:place_order,phase:${phase}`)),
])
show('Chat', [
  requests('Send', 'step:chat_send', 'p95 <= 300 ms'),
  ...PHASES.map((phase) => requests(`Send, ${phase}`, `step:chat_send,phase:${phase}`)),
  requests("A shop's inbox", 'step:inbox', 'reported'),
  requests('Its reload on a signal', 'step:inbox_reload', 'reported'),
  requests("A guest's messages", 'step:messages', 'reported'),
])
show('A flood from one address', [requests('50 sends a second', 'step:flood', '429, no 5xx')])

const count = (name) => k6?.metrics[name]?.values.count ?? 0
const dropped = Object.entries(k6?.metrics ?? {})
  .filter(([name, metric]) => name.startsWith('dropped_iterations{') && metric.values.count > 0)
  .map(([name, metric]) => `${/scenario:(\w+)/.exec(name)?.[1]} ${metric.values.count}`)
const { signals } = results ?? {}
print(
  `Orders: ${count('orders_placed')} placed, ${count('orders_refused')} refused as sold out, ` +
    `${count('orders_turned_away')} buyers never got past the busy page.`,
  '',
  `Answers: ${count('server_errors')} 5xx, ${count('busy_answers')} \`SERVICE_BUSY\`, ` +
    `${count('unanswered')} requests with no answer within 30 s ` +
    `(${count('unanswered{kind:browse}')} of them page views).`,
  '',
  dropped.length === 0
    ? 'k6 started everything it had planned.'
    : `**k6 could not start all it had planned**, because every one of its users was waiting for an answer: ${dropped.join(', ')}.`,
  '',
  signals
    ? `Event streams: ${signals.streams.opened} opened, ${signals.streams.open_at_end} open at the end. ` +
        `From a send to its signal in the last open page of the other side: p50 ${ms(signals.p50 ?? NaN)} ms, ` +
        `p95 ${ms(signals.p95 ?? NaN)} ms, p99 ${ms(signals.p99 ?? NaN)} ms of ${signals.sent}; ${signals.lost} never arrived.`
    : 'Nothing is known of the event streams.',
  ''
)

print('### Containers', '')
const usage = (name, what) =>
  samples.map((sample) => sample.containers?.[name]?.[what]).filter(Number.isFinite)
table(
  ['', 'Memory, peak MiB', 'Memory, end MiB', 'CPU, peak %', 'CPU, end %'],
  CONTAINERS.filter((name) => usage(name, 'memory').length > 0).map((name) => {
    const [memory, cpu] = [usage(name, 'memory'), usage(name, 'cpu')]
    return [name.slice(5), most(memory), memory.at(-1), most(cpu), cpu.at(-1)]
  })
)
const held = samples.map((sample) => sample.connections).filter(Boolean)
const late = results?.event_loop ?? []
print(
  '100 % is one CPU. Taken every 5 seconds.',
  '',
  `Database connections of the app: at most ${most(held.map((entry) => entry.held)) ?? '-'} of 22, ` +
    `at most ${most(held.map((entry) => entry.active)) ?? '-'} working at the same moment.`,
  '',
  `Event loop of \`web\`: at worst ${ms(most(late.map((entry) => entry.p99_ms)) ?? NaN)} ms late at p99 ` +
    `of 5 seconds, ${ms(most(late.map((entry) => entry.max_ms)) ?? NaN)} ms at most.`,
  '',
  `Jobs due and not yet done: at most ${most(samples.map((sample) => sample.jobs_due).filter(Number.isFinite)) ?? '-'}.`,
  ''
)

// The share of the working connections' time, and the most at one moment, for each thing.
const waited = new Map()
for (const { waits: found } of waits) {
  for (const [what, connections] of Object.entries(found)) {
    const seen = waited.get(what) ?? { all: 0, most: 0 }
    waited.set(what, {
      all: seen.all + connections,
      most: Math.max(seen.most, connections),
    })
  }
}
const working = [...waited.values()].reduce((sum, { all }) => sum + all, 0)
print("### What the app's working connections were waiting for", '')
table(
  ['', 'Share of their time', 'Connections at once, at most'],
  [...waited]
    .toSorted((a, b) => b[1].all - a[1].all)
    .slice(0, 10)
    .map(([what, { all, most: peak }]) => [what, `${Math.round((all / working) * 100)} %`, peak])
)
// Between two samples, so the slowest five seconds of the disk show.
const syncs = samples.map((sample) => sample.log_syncs).filter(Boolean)
const slowest = most(
  syncs
    .slice(1)
    .map((sync, at) => (sync.ms - syncs[at].ms) / (sync.count - syncs[at].count))
    .filter(Number.isFinite)
)
const last = syncs.at(-1)
print(
  last
    ? `PostgreSQL made its log safe on the disk ${last.count} times, ${(last.ms / last.count).toFixed(2)} ms each; ` +
        `in the slowest 5 seconds ${(slowest ?? NaN).toFixed(2)} ms each.`
    : 'Nothing is known of the disk.',
  ''
)

print('### Jobs, seconds from due to started', '')
const seconds = (value) => (Number.isFinite(value) ? value.toFixed(1) : '-')
table(
  ['Queue', 'Jobs', 'p50', 'p95', 'Longest'],
  (results?.pickups ?? []).map((wait) => [
    wait.queue,
    wait.jobs,
    seconds(wait.p50),
    seconds(wait.p95),
    seconds(wait.longest),
  ])
)

print('### The 15 statements with the most time', '')
table(
  ['Total s', 'Calls', 'Mean ms', 'Statement'],
  (results?.statements ?? []).map((statement) => [
    (statement.total_ms / 1000).toFixed(1),
    statement.calls,
    statement.mean_ms.toFixed(2),
    `\`${statement.text.replaceAll('`', "'")}\``,
  ])
)

print('### Tables', '')
table(
  ['Table', 'MiB', 'Rows', 'Sequential scans', 'Rows read by them'],
  (results?.tables ?? []).map((entry) => [
    entry.name,
    (entry.bytes / 1024 ** 2).toFixed(1),
    entry.rows,
    entry.scans,
    entry.scanned,
  ])
)
