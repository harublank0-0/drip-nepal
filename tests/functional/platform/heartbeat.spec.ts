import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { heartbeat } from '#modules/platform/jobs/heartbeat'
import { DEAD_LETTER_RULES, JOB_QUEUES, JOB_SCHEMA } from '#modules/platform/jobs'
import { HeartbeatMonitor } from '#modules/platform/providers/heartbeat_monitor'
import { JOB_SCHEDULES } from '#start/jobs'
import { captureLogs } from '#tests/support/logs'

/*
 * T-OPS-036: the worker's heartbeat (docs/11 §7.2, docs/03 §9). The schedule is every 5 minutes, with no
 * retry and no dead-letter queue. A ping is one GET of the configured address; without an address there is
 * none. A monitor that refuses, is out of reach or redirects makes one warning that never holds the address,
 * which is a secret, and the job does not fail.
 */
const URL_SECRET = 'https://monitor.example.com/heartbeat/s3cret-token'

const monitorOf = (answer: () => Promise<Response>) => {
  const calls: { url: string; redirect?: string }[] = []
  const monitor = new HeartbeatMonitor(URL_SECRET, {
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, redirect: init.redirect })
      return answer()
    }) as unknown as typeof fetch,
  })
  return { monitor, calls }
}

test.group('T-OPS-036 the heartbeat of the worker', () => {
  test('T-OPS-036 runs every 5 minutes, with no retry and no dead-letter queue', async ({
    assert,
  }) => {
    assert.deepInclude(JOB_SCHEDULES, {
      queue: 'platform.heartbeat',
      cron: '*/5 * * * *',
      data: {},
    })
    assert.equal(JOB_QUEUES['platform.heartbeat'].retryLimit, 0)
    assert.notProperty(DEAD_LETTER_RULES, 'platform.heartbeat')
    const queues = await db
      .from(`${JOB_SCHEMA}.queue`)
      .whereIn('name', ['platform.heartbeat', 'dlq.platform.heartbeat'])
      .select('name', 'dead_letter', 'retry_limit')
    assert.deepEqual(queues, [{ name: 'platform.heartbeat', dead_letter: null, retry_limit: 0 }])
  })

  test('T-OPS-036 pings the address once, and does nothing without one', async ({ assert }) => {
    const { monitor, calls } = monitorOf(async () => new Response('ok'))
    assert.equal(await heartbeat(monitor), 'sent')
    assert.deepEqual(calls, [{ url: URL_SECRET, redirect: 'error' }])
    // `.env.test` sets no address, so this is the worker's own monitor, switched off.
    assert.equal(await heartbeat(), 'off')
  })

  test('T-OPS-036 a ping that fails is one warning without the address')
    .with([
      { answer: async () => new Response('no', { status: 404 }), reason: 'http_404' },
      {
        answer: async () => {
          throw new TypeError(`fetch failed: ${URL_SECRET}`)
        },
        reason: 'TypeError',
      },
    ])
    .run(async ({ assert }, { answer, reason }) => {
      const { monitor } = monitorOf(answer)
      let outcome: string | undefined
      const lines = await captureLogs(async () => {
        outcome = await heartbeat(monitor)
      })
      assert.equal(outcome, 'failed')
      const mine = lines.filter((line) => line.fields.event === 'platform.heartbeat_failed')
      assert.lengthOf(mine, 1)
      assert.equal(mine[0].fields.reason, reason)
      assert.notInclude(JSON.stringify(lines), 's3cret')
    })
})
