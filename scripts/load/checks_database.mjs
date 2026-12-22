// What the database says after a run (T-PERF-001): nothing oversold (docs/05 §5.10), the jobs picked
// up in time and worked off (docs/03 §9), and the numbers the summary shows. Every query only reads.
import { readFile } from 'node:fs/promises'
import { loadFile, readJson, sleep } from './common.mjs'

const PICKUP_P95_S = 5
const BACKLOG_AGAIN_MS = 20_000
// So few due jobs are the ones that have just come due.
const BACKLOG_NOISE = 5
// It ends at `not_configured`: the test has no mail server (scripts/load/start_app.sh).
const NO_MAIL_SERVER = 'notifications.send_email'

export async function ruleChecks(client) {
  const text = await readFile(new URL('sql/invariants.sql', import.meta.url), 'utf8')
  const { rows } = await client.query(text)
  return rows.map((row) => ({
    name: row.rule,
    ok: row.broken === 0,
    detail: `${row.broken} rows break it`,
  }))
}

// The variant everybody wanted: its units, and how many the orders of the run hold.
export async function popularChecks(client) {
  const seed = readJson(loadFile('seed.json'))
  const { rows } = await client.query(
    `SELECT i.on_hand, i.reserved,
            COALESCE(line.sold, 0)::int AS sold, COALESCE(line.orders, 0)::int AS orders,
            COALESCE((SELECT -SUM(m.on_hand_delta) FROM inventory_movements m
                       WHERE m.variant_id = i.variant_id AND m.kind = 'ship'), 0)::int AS shipped
       FROM inventory_items i
       LEFT JOIN (
         SELECT variant_id, COUNT(DISTINCT order_id) AS orders,
                SUM(quantity - rejected_quantity - cancelled_quantity) AS sold
           FROM order_items GROUP BY variant_id
       ) AS line ON line.variant_id = i.variant_id
      WHERE i.variant_id = $1`,
    [seed.popular.variant_id]
  )
  const [found] = rows
  const { stock } = seed.popular
  const detail = `${found.sold} of ${stock} units in ${found.orders} orders; on hand ${found.on_hand}, reserved ${found.reserved}, shipped ${found.shipped}`
  return [
    {
      name: 'the popular variant is not oversold: reserved and shipped are the units ordered',
      ok:
        found.sold <= stock &&
        found.on_hand === stock - found.shipped &&
        found.reserved === found.sold - found.shipped,
      detail,
    },
    {
      name: 'the popular variant sold out, so its last units were contested',
      ok: found.sold >= stock,
      detail,
    },
  ]
}

const WAIT = 'extract(epoch FROM started_on - greatest(created_on, start_after))'

// How long the jobs of the run waited from when they were due, per queue and over all.
export async function pickups(client, since) {
  const { rows } = await client.query(
    `SELECT COALESCE(name, 'all') AS queue, count(*)::int AS jobs,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY ${WAIT})::float8 AS p50,
            percentile_cont(0.95) WITHIN GROUP (ORDER BY ${WAIT})::float8 AS p95,
            max(${WAIT})::float8 AS longest
       FROM pgboss.job
      WHERE created_on >= $1 AND started_on >= greatest(created_on, start_after)
      GROUP BY ROLLUP (name)
      ORDER BY jobs DESC, queue`,
    [since]
  )
  return rows
}

// The due jobs of each queue that has a worker: a dead-letter queue has none (docs/03 §9).
async function due(client) {
  const { rows } = await client.query(
    `SELECT name, count(*)::int AS jobs FROM pgboss.job
      WHERE state IN ('created', 'retry') AND start_after <= now() AND name NOT LIKE 'dlq.%'
      GROUP BY name`
  )
  return new Map(rows.map((row) => [row.name, row.jobs]))
}

export async function jobChecks(client, waits) {
  const all = waits.find((row) => row.queue === 'all')
  const before = await due(client)
  await sleep(BACKLOG_AGAIN_MS)
  const after = await due(client)
  const growing = [...after].filter(
    ([name, jobs]) => jobs > BACKLOG_NOISE && jobs >= (before.get(name) ?? 0)
  )
  const { rows: failed } = await client.query(
    `SELECT name, count(*)::int AS jobs FROM pgboss.job
      WHERE state = 'failed' AND name <> $1 GROUP BY name ORDER BY name`,
    [NO_MAIL_SERVER]
  )
  const list = (rows) => rows.map(([name, jobs]) => `${name} ${jobs}`).join(', ')
  return [
    {
      name: `a due job is picked up, p95 <= ${PICKUP_P95_S} s`,
      ok: Boolean(all?.jobs) && all.p95 <= PICKUP_P95_S,
      detail: all?.jobs
        ? `p95 ${all.p95.toFixed(1)} s of ${all.jobs}, the longest ${all.longest.toFixed(1)} s`
        : 'no job ran',
    },
    {
      name: 'no queue is left growing',
      ok: growing.length === 0,
      detail:
        growing.length === 0
          ? `${[...after.values()].reduce((a, b) => a + b, 0)} due`
          : list(growing),
    },
    {
      name: 'no job failed for good',
      ok: failed.length === 0,
      detail: list(failed.map((row) => [row.name, row.jobs])) || 'none',
    },
  ]
}

/*
 * The statements of the app with the most time in all: their normalised text, never a value. The
 * end of a long one says which rows it asks for, so the middle is what is left out.
 */
export async function statements(client) {
  const { rows } = await client.query(
    `SELECT s.calls::int AS calls, s.total_exec_time AS total_ms, s.mean_exec_time AS mean_ms,
            CASE WHEN length(t.text) <= 330 THEN t.text
                 ELSE left(t.text, 120) || ' … ' || right(t.text, 200) END AS text
       FROM load_stats.pg_stat_statements s
       CROSS JOIN LATERAL (SELECT regexp_replace(s.query, '\\s+', ' ', 'g') AS text) AS t
       JOIN pg_roles r ON r.oid = s.userid
      WHERE r.rolname = 'dripnepal_app'
      ORDER BY s.total_exec_time DESC LIMIT 15`
  )
  return rows
}

// The largest tables, and the ones a flood of strangers could fill.
export async function tables(client) {
  const { rows } = await client.query(
    `SELECT relname AS name, format('%I.%I', schemaname, relname) AS source,
            pg_total_relation_size(relid)::float8 AS bytes,
            seq_scan::int AS scans, seq_tup_read::float8 AS scanned,
            row_number() OVER (ORDER BY pg_total_relation_size(relid) DESC)::int AS place
       FROM pg_stat_user_tables
      WHERE schemaname IN ('public', 'pgboss')
      ORDER BY place`
  )
  const always = ['sessions', 'rate_limits', 'chat_visitors', 'conversations']
  const shown = rows.filter((row) => row.place <= 15 || always.includes(row.name))
  for (const table of shown) {
    // `source` is a quoted name out of the catalogue.
    const counted = await client.query(`SELECT count(*)::int AS rows FROM ${table.source}`)
    table.rows = counted.rows[0].rows
  }
  return shown
}
