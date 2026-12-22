// What the containers and their logs say after a run (T-PERF-001; docs/09 §7, docs/11 §12.3: a
// pool timeout fails the load test). A line is named by its event and codes, never by its values.
import { readFileSync } from 'node:fs'
import { outFile, readJsonLines } from './common.mjs'

const ERROR_LEVEL = 50
/*
 * Error lines the app writes on purpose for something it has already put right:
 * - `db.deadlock_retry` (app/modules/platform/tx.ts): a deadlock, and the transaction runs once more.
 */
const KNOWN = ['db.deadlock_retry']
const POOL_TIMEOUT = /KnexTimeoutError|Timeout acquiring a connection/
const NO_CONNECTION = /too many clients already|remaining connection slots/

const textOf = (name) => readFileSync(outFile(`${name}.log`), 'utf8')
const linesWith = (text, pattern) => text.split('\n').filter((line) => pattern.test(line)).length

function tally(names) {
  const counts = new Map()
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([name, count]) => `${name} x${count}`)
    .join(', ')
}

const nameOf = (line) =>
  [
    line.event ?? line.msg,
    line.problem_code,
    line.route,
    line.sqlstate,
    line.err?.name ?? line.error,
  ]
    .filter((part) => typeof part === 'string')
    .join(' ')

export function logChecks() {
  const texts = { web: textOf('web'), worker: textOf('worker'), postgres: textOf('postgres') }
  const lines = ['web', 'worker'].flatMap((name) => readJsonLines(outFile(`${name}.log`)))
  const errors = lines.filter((line) => line.level >= ERROR_LEVEL)
  // The worker's own logger prints text, with colours (commands/jobs_work.ts).
  const printed = texts.worker
    .replaceAll(/\u001b\[[\d;]*m/g, '')
    .split('\n')
    .filter((line) => /^\[ error \]/.test(line.trim()))
  const failures = errors.filter((line) => line.msg === 'http.error' && line.status >= 500)
  const unknown = errors.filter((line) => !KNOWN.includes(line.event) && !failures.includes(line))
  const known = errors.filter((line) => KNOWN.includes(line.event))
  const timeouts = linesWith(texts.web, POOL_TIMEOUT) + linesWith(texts.worker, POOL_TIMEOUT)
  const refused = linesWith(texts.postgres, NO_CONNECTION)
  return [
    {
      name: 'no request waited in vain for a database connection',
      ok: timeouts === 0 && refused === 0,
      detail: `${timeouts} pool timeouts, ${refused} connections refused by PostgreSQL`,
    },
    {
      name: 'no unhandled 5xx in the log',
      ok: failures.length === 0,
      detail: tally(failures.map(nameOf)) || 'none',
    },
    {
      name: 'no other error line in the logs',
      ok: unknown.length === 0 && printed.length === 0,
      detail:
        tally([...unknown.map(nameOf), ...printed.map((line) => line.trim().slice(0, 120))]) ||
        `none; known: ${tally(known.map(nameOf)) || 'none'}`,
    },
  ]
}

export function containerChecks() {
  const found = readJsonLines(outFile('containers.jsonl'))
  const bad = found.filter(
    ({ restarts, state }) => restarts > 0 || !state.Running || state.OOMKilled
  )
  return [
    {
      name: 'no container stopped, restarted or ran out of memory',
      ok: found.length === 3 && bad.length === 0,
      detail:
        bad
          .map(
            ({ name, restarts, state }) =>
              `${name.slice(1)}: ${state.Status}, exit ${state.ExitCode}, ${restarts} restarts${state.OOMKilled ? ', out of memory' : ''}`
          )
          .join('; ') || `${found.length} containers ran to the end`,
    },
  ]
}

// How late the event loop of `web` ran (scripts/load/event_loop.mjs), one entry every 5 seconds.
export const eventLoop = () =>
  readJsonLines(outFile('web.log')).filter((line) => line.event === 'load.event_loop')
