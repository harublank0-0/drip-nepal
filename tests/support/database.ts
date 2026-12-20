import { readdir } from 'node:fs/promises'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import { JOB_SCHEMA } from '#modules/platform/jobs'

async function runAce(command: string, args: string[]) {
  const ace = await app.container.make('ace')
  const result = await ace.exec(command, args)
  if (result.exitCode) {
    throw result.error ?? new Error(`"node ace ${command}" failed`)
  }
}

// The migrator's connection (config/database.ts, docs/09 §6.1 "Test roles")
export const MIGRATOR_CONNECTION = 'pg_migrator'

// The reference seeders (docs/09 §8.8), in the order db:seed runs them.
export const REFERENCE_SEEDERS_PATH = 'database/seeders/reference'

/*
 * The reference seeder files as `--files` flags, the way the release step
 * passes them (docs/10 §3.2, docs/11 §5.4), so a development seeder never
 * runs in tests. Sorted as Lucid's `naturalSort` sorts them.
 */
export async function referenceSeederFlags() {
  const entries = await readdir(app.makePath(REFERENCE_SEEDERS_PATH), { withFileTypes: true })
  return entries
    .filter((entry) => entry.isFile() && /\.(ts|js)$/.test(entry.name))
    .map((entry) => entry.name.replace(/\.(ts|js)$/, ''))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
    .map((name) => `--files=${REFERENCE_SEEDERS_PATH}/${name}`)
}

// Runs the reference seeders as the migrator; throws when one fails.
export async function runReferenceSeeders() {
  await runAce('db:seed', [
    `--connection=${MIGRATOR_CONNECTION}`,
    '--compact-output',
    ...(await referenceSeederFlags()),
  ])
}

let prepared: Promise<void> | undefined

/*
 * Rebuilds the test database once per run (docs/10 §3.2): drop every table,
 * run the migrations, then the reference seeders, all as
 * `dripnepal_migrator` on the `pg_migrator` connection, so the tables
 * belong to the migrator and the tests, which run as `dripnepal_app` on the
 * default connection, meet the grants of docs/07 §4.10. Tests read the
 * reference rows and never change them (docs/10 §3.4); they include the
 * locations of docs/04 §21.4. start/env.ts refuses to boot under NODE_ENV=test
 * unless DB_DATABASE ends in _test (RF-32), so this can only ever wipe a
 * test database.
 *
 * `db:wipe` then `migration:run` is `migration:fresh` with one more flag:
 * Lucid 22.4.2's `migration:fresh` does not pass `--no-schema-generate` on,
 * and the schema classes in database/schema.ts must not be regenerated, so a
 * test run never edits a tracked file.
 */
export function prepareTestDatabase() {
  prepared ??= (async () => {
    await runAce('db:wipe', [`--connection=${MIGRATOR_CONNECTION}`])
    await runAce('migration:run', [
      `--connection=${MIGRATOR_CONNECTION}`,
      '--compact-output',
      '--no-schema-generate',
    ])
    // db:wipe drops only `public`, so the pg-boss schema is dropped too and
    // every run starts from a fresh install with no jobs left from an earlier
    // run. Then the schema step and its grants, as the migrator, in the order
    // of the release step (docs/10 §3.2, docs/11 §6.1; T-ARCH-004).
    await db.connection(MIGRATOR_CONNECTION).rawQuery(`DROP SCHEMA IF EXISTS ${JOB_SCHEMA} CASCADE`)
    await runAce('jobs:install', [`--connection=${MIGRATOR_CONNECTION}`])
    await runReferenceSeeders()
  })()
  return prepared
}

/*
 * A digest of every row of every table of the application and of the job queue (`pgboss.job`), with
 * each row's place in its table (`ctid`, and the partition for a job), so that a row written again
 * with the same values counts as a change too, and a job that was sent does. Two tables are left
 * out: `sessions`, which each request of a browser writes, and `rate_limits`, which an operation's
 * call limit writes on a connection of its own.
 */
export async function rowsNow() {
  const tables = await db.rawQuery(
    `SELECT format('%I.%I', n.nspname, c.relname) AS name
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE has_table_privilege(c.oid, 'SELECT')
        AND ((n.nspname = 'public' AND c.relkind = 'r' AND c.relname NOT IN ('sessions', 'rate_limits'))
          OR (n.nspname = ? AND c.relname = 'job'))
      ORDER BY 1`,
    [JOB_SCHEMA]
  )
  const digests: Record<string, string> = {}
  for (const { name } of tables.rows as { name: string }[]) {
    const result = await db.rawQuery(
      `SELECT md5(COALESCE(string_agg(t.tableoid::text || t.ctid::text || t::text, '|'
                ORDER BY t.tableoid, t.ctid), '')) AS digest
         FROM ${name} t`
    )
    digests[name] = result.rows[0].digest as string
  }
  return digests
}
