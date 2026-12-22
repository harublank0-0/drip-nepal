// Every 5 seconds, until SIGTERM: the memory and CPU of each container, the app's database
// connections, and the jobs that are due and not yet done (T-PERF-001). One JSON line each time,
// in `out/samples.jsonl`. The database is asked over one connection that stays open.
import { appendFileSync } from 'node:fs'
import { CONTAINERS, database, docker, outFile, sleep } from './common.mjs'

const EVERY_MS = 5_000
const UNITS = { B: 1, kB: 1e3, KiB: 1024, MB: 1e6, MiB: 1024 ** 2, GB: 1e9, GiB: 1024 ** 3 }

// `512.3MiB / 1GiB` as mebibytes in use.
function mebibytes(usage) {
  const match = /^([\d.]+)\s*([A-Za-z]+)/.exec(usage)
  const unit = match && UNITS[match[2]]
  return unit ? Math.round(((Number(match[1]) * unit) / UNITS.MiB) * 10) / 10 : null
}

async function containers() {
  const lines = await docker('stats', '--no-stream', '--format', '{{json .}}', ...CONTAINERS)
  const found = {}
  for (const line of lines.trim().split('\n')) {
    const stat = JSON.parse(line)
    // 100 % is one CPU.
    found[stat.Name] = { memory: mebibytes(stat.MemUsage), cpu: Number.parseFloat(stat.CPUPerc) }
  }
  return found
}

const client = await database()

async function connections() {
  const { rows } = await client.query(
    `SELECT count(*)::int AS held, count(*) FILTER (WHERE state = 'active')::int AS active
       FROM pg_stat_activity
      WHERE backend_type = 'client backend' AND usename LIKE 'dripnepal%'`
  )
  return rows[0]
}

async function jobsDue() {
  const { rows } = await client.query(
    `SELECT count(*)::int AS due FROM pgboss.job
      WHERE state IN ('created', 'retry') AND start_after <= now() AND name NOT LIKE 'dlq.%'`
  )
  return rows[0].due
}

for (;;) {
  const time = Date.now()
  const [stats, held, due] = await Promise.allSettled([containers(), connections(), jobsDue()])
  const line = { time, containers: stats.value, connections: held.value, jobs_due: due.value }
  appendFileSync(outFile('samples.jsonl'), `${JSON.stringify(line)}\n`)
  await sleep(Math.max(0, EVERY_MS - (Date.now() - time)))
}
