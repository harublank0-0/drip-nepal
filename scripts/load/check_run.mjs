// T-PERF-001: judges a finished run (docs/11 §13). It reads what run_load.sh left in `out/` and the
// database, writes `out/results.json` for summary.mjs, prints one line per check, and fails when a
// check does. A check that cannot be made is one that fails: a run without numbers proves nothing.
// Usage: LOAD_DIR=<dir> PG*=<superuser> node scripts/load/check_run.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import {
  emailChecks,
  jobChecks,
  pickups,
  popularChecks,
  ruleChecks,
  statements,
  tables,
} from './checks_database.mjs'
import { signalChecks, signals, targetChecks } from './checks_load.mjs'
import { containerChecks, eventLoop, logChecks } from './checks_logs.mjs'
import { database, loadFile, outFile, readJson } from './common.mjs'

const results = { checks: [] }

async function judge(what, checks) {
  try {
    results.checks.push(...(await checks()))
  } catch (error) {
    results.checks.push({
      name: what,
      ok: false,
      detail: `it could not be checked: ${error.message}`,
    })
  }
}

async function note(what, read) {
  try {
    results[what] = await read()
  } catch (error) {
    console.log(`T-PERF-001: no ${what}: ${error.message}`)
  }
}

await judge('the targets of k6', () => targetChecks(readJson(outFile('k6_summary.json'))))
await judge('the signals of the chat', () => {
  results.signals = signals()
  return signalChecks(results.signals)
})
await judge('the containers', containerChecks)
await judge('the logs', logChecks)
await note('event_loop', eventLoop)

let client = null
await judge('the database', async () => {
  client = await database()
  return []
})
if (client) {
  // First what the load asked of the database, before the queries below add to it.
  await note('statements', () => statements(client))
  await note('tables', () => tables(client))
  await judge('the rules of stock, orders and chats', () => ruleChecks(client))
  await judge('the popular variant', () => popularChecks(client))
  const since = new Date(Number(readFileSync(loadFile('started_ms'), 'utf8')))
  await judge('the jobs', async () => {
    results.pickups = await pickups(client, since)
    return jobChecks(client, results.pickups)
  })
  await judge('the emails', () => emailChecks(client, since))
  await client.end()
}

writeFileSync(outFile('results.json'), JSON.stringify(results, null, 2))
const failed = results.checks.filter((check) => !check.ok)
for (const { name, ok, detail } of results.checks) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} (${detail})`)
}
for (const { name, detail } of failed) console.log(`::error::T-PERF-001: ${name}: ${detail}`)
console.log(
  `T-PERF-001: ${results.checks.length - failed.length} of ${results.checks.length} checks hold`
)
if (failed.length > 0) process.exitCode = 1
