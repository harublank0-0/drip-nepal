// Every 5 seconds, until SIGTERM: the memory and CPU of each container, the app's database
// connections, the time PostgreSQL has spent on saving its log to the disk, and the jobs that are
// due and not yet done (T-PERF-001). One JSON line each time, in `out/samples.jsonl`. Four times a
// second: what the app's connections that are at work wait for, in `out/waits.jsonl`; a page that is
// slow while the CPUs are not is waiting for something. Each of the two has a connection of its own.
import { appendFileSync } from 'node:fs'
import { CONTAINERS, database, docker, outFile, sleep } from './common.mjs'

const EVERY_MS = 5_000
const WAITS_EVERY_MS = 250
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

// Since the counters were last reset: how often the log was made safe on the disk, and for how long.
async function logSyncs() {
  const { rows } = await client.query(
    `SELECT sum(fsyncs)::float8 AS count, sum(fsync_time)::float8 AS ms
       FROM pg_stat_io WHERE object = 'wal'`
  )
  return rows[0]
}

/*
 * `idle in transaction` is the app at work between two statements. A connection with nothing to wait
 * for is on the CPU, or waits for its turn there.
 */
async function sampleWaits() {
  const watcher = await database()
  for (;;) {
    const time = Date.now()
    try {
      const { rows } = await watcher.query(
        `SELECT CASE WHEN state LIKE 'idle in transaction%' THEN 'the app, in a transaction'
                     ELSE COALESCE(wait_event_type || ': ' || wait_event, 'on the CPU') END AS what,
                count(*)::int AS connections
           FROM pg_stat_activity
          WHERE backend_type = 'client backend' AND usename LIKE 'dripnepal%' AND state <> 'idle'
          GROUP BY 1`
      )
      const waits = Object.fromEntries(rows.map((row) => [row.what, row.connections]))
      appendFileSync(outFile('waits.jsonl'), `${JSON.stringify({ time, waits })}\n`)
    } catch {
      // The next sample is a quarter of a second away.
    }
    await sleep(Math.max(0, WAITS_EVERY_MS - (Date.now() - time)))
  }
}
void sampleWaits()

for (;;) {
  const time = Date.now()
  const [stats, held, due, syncs] = await Promise.allSettled([
    containers(),
    connections(),
    jobsDue(),
    logSyncs(),
  ])
  const line = {
    time,
    containers: stats.value,
    connections: held.value,
    jobs_due: due.value,
    log_syncs: syncs.value,
  }
  appendFileSync(outFile('samples.jsonl'), `${JSON.stringify(line)}\n`)
  await sleep(Math.max(0, EVERY_MS - (Date.now() - time)))
}
