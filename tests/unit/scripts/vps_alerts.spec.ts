import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { test } from '@japa/runner'

/*
 * T-OPS-037: `deploy/vps/alerts.sh`, which turns the alert lines of the logs into a message (docs/11
 * §9.7). `docker` and `curl` are stand-ins that answer from files and write down what they were asked:
 * one message has the names and the counts, the jobs that gave up and the number of other errors; no ID and no
 * value of a line; the webhook's address is never an argument; nothing to tell sends nothing; and a run
 * that cannot read the logs or send keeps its mark, so the next one tells what this one did not.
 */
const SCRIPT = resolve('deploy/vps/alerts.sh')
const WEBHOOK = 'https://hooks.example.com/services/s3cret'
const run = promisify(execFile)

const LINES = [
  { level: 50, event: 'alert', alert: 'courier.booking_unknown', shipment_id: 'ID-1', msg: 'x' },
  { level: 50, event: 'alert', alert: 'mfa_lockout', user_id: 'ID-2', msg: 'x' },
  { level: 50, event: 'alert', alert: 'courier.booking_unknown', shipment_id: 'ID-3', msg: 'x' },
  { level: 50, err: { message: 'boom ID-4' }, msg: 'request failed' },
  { level: 30, event: 'http.request', msg: 'fine' },
  { level: 40, event: 'platform.heartbeat_failed', msg: 'late' },
]

test.group('T-OPS-037 the alerts of the server', (group) => {
  let dir: string
  const file = (name: string) => join(dir, name)
  const read = (name: string) => readFile(file(name), 'utf8').catch(() => null)

  // The server's own commands: GNU date and flock, which a Mac does not have.
  group.each.skip(process.platform !== 'linux', 'runs on Linux, as the server does')
  group.each.setup(async () => {
    dir = await mkdtemp(join(tmpdir(), 'alerts-'))
    await mkdir(file('bin'))
    await mkdir(file('env'))
    await writeFile(file('env/alerts.env'), `# a comment\nALERT_WEBHOOK_URL=${WEBHOOK}\n`)
    await writeFile(
      file('bin/docker'),
      '#!/bin/bash\necho "$*" >> "$STUB/docker.args"\ncase "$*" in *psql*) [ ! -e "$STUB/down" ] || exit 1; cat "$STUB/dead" ;; *) cat "$STUB/logs" ;; esac\n'
    )
    await writeFile(
      file('bin/curl'),
      '#!/bin/bash\n[ ! -e "$STUB/refuse" ] || exit 22\necho "$*" >> "$STUB/curl.args"\ncat >> "$STUB/curl.stdin"\n'
    )
    for (const name of ['docker', 'curl']) await chmod(file(`bin/${name}`), 0o755)
    await writeFile(file('logs'), '')
    await writeFile(file('dead'), '\n')
    return () => rm(dir, { recursive: true })
  })

  const alerts = (...args: string[]) =>
    run(SCRIPT, args, {
      env: { PATH: `${file('bin')}:${process.env.PATH}`, STUB: dir, ENV_DIR: file('env') },
    }).then(
      () => ({ code: 0, stderr: '' }),
      (error: { code: number; stderr: string }) => ({ code: error.code, stderr: error.stderr })
    )

  test('T-OPS-037 one message with names and counts, and nothing of a line’s values', async ({
    assert,
  }) => {
    await writeFile(file('logs'), LINES.map((line) => JSON.stringify(line)).join('\n'))
    await writeFile(file('dead'), 'dlq.notifications.send_email x2\n')
    await writeFile(file('alerted'), '2026-12-26T10:00:00Z\n')
    assert.deepEqual(await alerts(), { code: 0, stderr: '' })

    const sent = (await read('curl.args'))!
    assert.lengthOf(sent.trim().split('\n'), 1)
    const body = JSON.parse(sent.slice(sent.indexOf('{"text"')))
    assert.deepEqual(body, {
      text:
        'DripNepal: courier.booking_unknown x2, mfa_lockout x1. ' +
        'Jobs that gave up: dlq.notifications.send_email x2. Other errors: 1. ' +
        'Look in: docker logs dripnepal-web-1, dripnepal-worker-1',
    })
    assert.notInclude(sent, 's3cret')
    assert.include((await read('curl.stdin'))!, WEBHOOK)
    assert.include((await read('docker.args'))!, '--since 2026-12-26T10:00:00Z')
    // The next run starts where this one ended.
    const mark = (await read('alerted'))!.trim()
    assert.notEqual(mark, '2026-12-26T10:00:00Z')
    await alerts()
    assert.include((await read('docker.args'))!, `--since ${mark}`)
  })

  test('T-OPS-037 a quiet time sends nothing and moves the mark', async ({ assert }) => {
    await writeFile(file('logs'), `${JSON.stringify(LINES[4])}\n${JSON.stringify(LINES[5])}\n`)
    assert.deepEqual(await alerts(), { code: 0, stderr: '' })
    assert.isNull(await read('curl.args'))
    assert.match((await read('alerted'))!, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\n$/)
  })

  test('T-OPS-037 a message that cannot go keeps the mark, and says so', async ({ assert }) => {
    await writeFile(file('logs'), JSON.stringify(LINES[1]))
    await writeFile(file('alerted'), '2026-12-26T10:00:00Z\n')
    await writeFile(file('refuse'), '')
    const refused = await alerts()
    assert.equal(refused.code, 1)
    assert.include(refused.stderr, 'the message could not be sent')
    assert.equal(await read('alerted'), '2026-12-26T10:00:00Z\n')
    await rm(file('refuse'))
    const sent = await alerts()
    assert.equal(sent.code, 0)
    assert.include((await read('curl.args'))!, 'mfa_lockout x1')
  })

  test('T-OPS-037 a database that does not answer is told, with what the logs hold', async ({
    assert,
  }) => {
    await writeFile(file('logs'), JSON.stringify(LINES[1]))
    await writeFile(file('down'), '')
    await writeFile(file('alerted'), '2026-12-26T10:00:00Z\n')
    const sent = await alerts()
    assert.equal(sent.code, 0)
    assert.include(
      (await read('curl.args'))!,
      'mfa_lockout x1. Jobs that gave up: unknown, the database does not answer. '
    )
    // The jobs of that time are asked for once it answers again, and only then.
    await rm(file('down'))
    await alerts()
    assert.lengthOf((await read('docker.args'))!.match(/>= '2026-12-26T10:00:00Z'/g)!, 2)
    await alerts()
    assert.lengthOf((await read('docker.args'))!.match(/>= '2026-12-26T10:00:00Z'/g)!, 2)
  })

  test('T-OPS-037 a mark that was cut short does not stop the alerts', async ({ assert }) => {
    await writeFile(file('logs'), JSON.stringify(LINES[1]))
    await writeFile(file('alerted'), '')
    const sent = await alerts()
    assert.equal(sent.code, 0)
    assert.include((await read('curl.args'))!, 'mfa_lockout x1')
    assert.match((await read('alerted'))!, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\n$/)
  })

  test('T-OPS-037 without an address it stops, and --test sends one message', async ({
    assert,
  }) => {
    const tried = await alerts('--test')
    assert.equal(tried.code, 0)
    assert.include((await read('curl.args'))!, 'a test of the alerts')
    await writeFile(file('env/alerts.env'), 'ALERT_WEBHOOK_URL=\n')
    const refused = await alerts()
    assert.equal(refused.code, 1)
    assert.include(refused.stderr, 'ALERT_WEBHOOK_URL is empty')
    await rm(file('env/alerts.env'))
    const missing = await alerts()
    assert.equal(missing.code, 1)
    assert.include(missing.stderr, 'cannot read')
  })
})
