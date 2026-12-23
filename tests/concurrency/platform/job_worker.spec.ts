import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import type { PgBoss } from 'pg-boss'
import { JOB_CONCURRENCY, JOBS_TOGETHER } from '#start/jobs'
import { createJobBoss, JOB_SCHEMA, sendJob, setJobBoss } from '#modules/platform/jobs'
import { workQueue } from '#modules/platform/job_worker'

/*
 * T-OPS-032: how the worker works a queue whose jobs come in bursts (docs/03 §9, NFR-PERF-005).
 * pg-boss takes one job per worker and then waits out its two-second poll, which is about one job a
 * second for a queue however short its jobs are. `workQueue` takes a few together and asks again at
 * once while there are more, and each job still ends by itself. In the concurrency suite, because
 * pg-boss works on connections of its own.
 */

declare module '#modules/platform/jobs' {
  interface JobPayloads {
    't_ops_032.burst': { n: number }
    't_ops_032.mixed': { n: number }
  }
}

const BURST = 't_ops_032.burst'
const MIXED = 't_ops_032.mixed'
const envelope = { request_id: null, causation_id: null }

type Row = { state: string; retry_count: number; output: { message?: string } | null; n: number }

async function jobsOf(queue: string): Promise<Row[]> {
  const { rows } = await db.rawQuery(
    `SELECT state::text, retry_count, output, (data->>'n')::int AS n
       FROM ${JOB_SCHEMA}.job WHERE name = ? ORDER BY n`,
    [queue]
  )
  return rows
}

async function noneIs(queue: string, states: string[]) {
  const jobs = await jobsOf(queue)
  return jobs.every((job) => !states.includes(job.state))
}

async function until(done: () => Promise<boolean>, milliseconds: number) {
  const started = Date.now()
  while (Date.now() - started < milliseconds) {
    if (await done()) return true
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return false
}

test.group('T-OPS-032 jobs that come in bursts', (group) => {
  let boss: PgBoss
  const errors: unknown[] = []

  group.setup(async () => {
    boss = createJobBoss(
      {
        host: env.get('DB_HOST'),
        port: env.get('DB_PORT'),
        user: env.get('DB_USER'),
        password: env.get('DB_PASSWORD').release(),
        database: env.get('DB_DATABASE'),
      },
      'worker'
    )
    boss.on('error', (error) => errors.push(error))
    await boss.start()
    setJobBoss(boss)
    return async () => {
      setJobBoss(null)
      await boss.stop({ graceful: false, close: true })
    }
  })

  const send = (queue: 't_ops_032.burst' | 't_ops_032.mixed', count: number) =>
    db.transaction(async (trx) => {
      for (let n = 1; n <= count; n++) await sendJob(trx, queue, { n, ...envelope })
    })

  test('a burst is worked without a pause between the jobs, a bounded number at once', async ({
    assert,
  }) => {
    await boss.createQueue(BURST, { policy: 'standard' })
    await send(BURST, 24)
    let running = 0
    let most = 0
    const worked: number[] = []
    await workQueue(boss, BURST, { workers: 2, together: 2 }, async (job) => {
      running += 1
      most = Math.max(most, running)
      await new Promise((resolve) => setTimeout(resolve, 20))
      worked.push((job.data as { n: number }).n)
      running -= 1
    })
    // One job per worker and poll would need more than 20 seconds.
    const finished = await until(
      () => noneIs(BURST, ['created', 'active', 'retry', 'failed']),
      8_000
    )
    assert.isTrue(finished, `${worked.length} of 24 jobs were worked in 8 seconds`)
    assert.deepEqual(
      worked.toSorted((a, b) => a - b),
      Array.from({ length: 24 }, (_, at) => at + 1),
      'each job once'
    )
    assert.isAtMost(most, 4)
    assert.isAtLeast(most, 2)
    assert.lengthOf(errors, 0)
  })

  test('a job that fails is retried alone, with its own error', async ({ assert }) => {
    await boss.createQueue(MIXED, { policy: 'standard', retryLimit: 3, retryDelay: 60 })
    await send(MIXED, 8)
    const worked: number[] = []
    await workQueue(boss, MIXED, { workers: 1, together: 4 }, async (job) => {
      const { n } = job.data as { n: number }
      worked.push(n)
      if (n === 3) throw new Error('job three failed')
    })
    assert.isTrue(await until(() => noneIs(MIXED, ['created', 'active']), 6_000))
    const jobs = await jobsOf(MIXED)
    assert.deepEqual(
      jobs.filter((job) => job.state === 'retry').map((job) => job.n),
      [3]
    )
    assert.equal(jobs[2].output?.message, 'job three failed')
    assert.lengthOf(
      jobs.filter((job) => job.state === 'completed'),
      7
    )
    assert.lengthOf(worked, 8, 'no other job ran a second time')
  })

  test('the queues a rush fills work this way, and photos stay one at a time', ({ assert }) => {
    for (const queue of [
      'notifications.dispatch',
      'notifications.send_email',
      'notifications.send_sms',
      'catalog.refresh_listing',
      'messaging.message_waiting',
    ] as const) {
      assert.isAbove(JOBS_TOGETHER[queue] ?? 1, 1, queue)
    }
    assert.equal(JOB_CONCURRENCY['media.process_upload'], 1)
    assert.isUndefined(JOBS_TOGETHER['media.process_upload'])
  })
})
