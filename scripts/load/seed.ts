/*
 * The seed of the load test (T-PERF-001, docs/11 §13.1): it rebuilds the test database and fills
 * it with the launch volumes. It is bin/test.ts with one suite of its own, so the products and
 * orders it copies are made by the app itself, over its own API, with the helpers of tests/support.
 * The suite is called `perf` and `PERF_CATALOGUE` is set, because tests/bootstrap.ts then rebuilds
 * the database and starts the server for it.
 *
 * Usage, from the repository's root, with the variables of the `load` workflow:
 *   node --env-file=<keys.env> --env-file=<accounts.env> --import=@poppinss/ts-exec \
 *     scripts/load/seed.ts [scripts/backup/seed_app.spec.ts]
 *
 * With a file named, it runs that one instead: the practice restore's own small seed (T-OPS-035).
 */

process.env.NODE_ENV = 'test'
process.env.PERF_CATALOGUE = '1'

import 'reflect-metadata'
import { Ignitor, prettyPrintError } from '@adonisjs/core'
import { configure, run } from '@japa/runner'

const APP_ROOT = new URL('../../', import.meta.url)
const TEN_MINUTES_MS = 600_000
const SPEC = process.argv[2] ?? 'scripts/load/seed_app.spec.ts'

const IMPORTER = (filePath: string) => {
  if (filePath.startsWith('./') || filePath.startsWith('../')) {
    return import(new URL(filePath, APP_ROOT).href)
  }
  return import(filePath)
}

new Ignitor(APP_ROOT, { importer: IMPORTER })
  .tap((app) => {
    app.booting(async () => {
      await import('#start/env')
    })
  })
  .testRunner()
  .configure(async (app) => {
    const { runnerHooks, ...config } = await import('../../tests/bootstrap.js')
    configure({
      ...config,
      suites: [{ name: 'perf', files: [SPEC], timeout: TEN_MINUTES_MS }],
      forceExit: false,
      setup: runnerHooks.setup,
      teardown: runnerHooks.teardown.concat([() => app.terminate()]),
    })
  })
  .run(() => run())
  .catch((error) => {
    process.exitCode = 1
    prettyPrintError(error)
  })
