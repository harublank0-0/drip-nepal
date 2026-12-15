import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer, type AddressInfo } from 'node:net'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { clientNetwork } from '#modules/platform/rate_limits'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import { forgetKeys, randomIPv4 } from '#tests/support/identity'
import { isolatedEnv } from '#tests/support/scripts'

/*
 * T-OPS-027 (proposed), SIGTERM with a live-update stream open (docs/11 §7.3;
 * ADR-0021). `bin/server.ts` answers SIGTERM with a handler that closes the live
 * streams and then calls `app.terminate()`, which runs the `terminating` hooks,
 * the HTTP server's among them, before the providers shut down. The HTTP server's
 * hook waits for every open response, and an event stream ends only when Transmit
 * closes it, so without the handler's `closeAllStreams()` the process would sit
 * there until Docker's SIGKILL, past the 20 seconds Caddy holds a request during
 * a deploy.
 *
 * The test starts the real web process, as `node ace serve` does (`node
 * --import=@poppinss/ts-exec bin/server.ts`), in the test environment, on a port
 * it picked and on the loopback address, so it meets neither a development server
 * on 3333 nor the test server. It waits until the app has fully started (the
 * `'ready'` message that `@adonisjs/application` sends over the IPC channel at the
 * end of `start()`), so SIGTERM comes as it does in a deploy. It opens an event
 * stream, sends SIGTERM and gives the stream and the process 5 seconds to end. The
 * stream request gives up after 10 seconds, and the web process is killed when the
 * test process exits, so a test that hangs leaves no server running. It is here,
 * with the tests that commit, since the process it starts commits on its own
 * connection: a guest session row and a `live_ip` limiter key, from a client
 * network of its own, which the test deletes (docs/10 §3.3).
 */

// How long the web process may take to boot (it compiles TypeScript and connects to PostgreSQL).
const STARTS_WITHIN_MS = 40_000
// How long a stream and the process have to end after SIGTERM.
const ENDS_WITHIN_MS = 5_000
// How long the test holds its stream at most, so a read that hangs cannot keep it from its `finally`.
const STREAM_HELD_AT_MOST_MS = 10_000
// How much of the process's output a failure message carries.
const OUTPUT_TAIL = 4_000

type Exit = { code: number | null; signal: NodeJS.Signals | null }

// A port nobody holds right now: listen on port 0 once and close.
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      server.close((error) => (error ? reject(error) : resolve(port)))
    })
  })
}

// What `promise` settles to, or 'timeout' once `milliseconds` have passed.
async function within<T>(promise: Promise<T>, milliseconds: number): Promise<T | 'timeout'> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), milliseconds)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    clearTimeout(timer)
  }
}

// The real web process: its port, its exit, its last output, and a way to stop it for sure.
function startWebServer(port: number) {
  const child = spawn(process.execPath, ['--import=@poppinss/ts-exec', 'bin/server.ts'], {
    cwd: process.cwd(),
    env: isolatedEnv({
      ...process.env,
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: String(port),
      APP_URL: `http://127.0.0.1:${port}`,
    }),
    // The IPC channel carries the 'ready' message that `@adonisjs/application` sends once `start()` is done.
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  // A test that hangs until Japa gives up on it never reaches its `finally`, so the
  // server also dies with the test process; the net is removed once the server has exited.
  const killWithTestProcess = () => child.kill('SIGKILL')
  process.once('exit', killWithTestProcess)
  let output = ''
  const keep = (chunk: Buffer | string) => {
    output = (output + chunk.toString()).slice(-OUTPUT_TAIL)
  }
  child.stdout?.on('data', keep)
  child.stderr?.on('data', keep)
  // A process that cannot start answers with an error event, which would otherwise be thrown.
  child.once('error', (error) => keep(`\nspawn failed: ${error.message}\n`))
  // The earlier messages are objects (`{ isAdonisJS: true, … }`); only the string 'ready' counts.
  const ready = new Promise<void>((resolve) => {
    child.on('message', (message) => {
      if (message === 'ready') resolve()
    })
  })

  let exit: Exit | undefined
  const exited = new Promise<Exit>((resolve) => {
    child.once('exit', (code, signal) => {
      process.removeListener('exit', killWithTestProcess)
      exit = { code, signal }
      resolve(exit)
    })
  })
  return {
    exited,
    ready,
    hasExited: () => exit !== undefined,
    output: () => output,
    signal: (name: NodeJS.Signals) => child.kill(name),
  }
}

type WebServer = ReturnType<typeof startWebServer>

// Waits until the app has fully started, or fails when the process exits first or takes too long.
async function waitUntilReady(web: WebServer) {
  const outcome = await within(
    Promise.race([
      web.ready.then(() => 'ready' as const),
      web.exited.then(() => 'exited' as const),
    ]),
    STARTS_WITHIN_MS
  )
  if (outcome === 'ready') return
  if (outcome === 'exited') {
    throw new Error(`the web process exited before it was ready:\n${web.output()}`)
  }
  throw new Error(`the web process was not ready within ${STARTS_WITHIN_MS} ms:\n${web.output()}`)
}

/*
 * Reads the stream until it ends: 'done' when the server finished it, 'error' when it cut the
 * connection, 'aborted' when the test's own `signal` (its 10-second limit) ended the read, which
 * is not the server ending the stream and so must not pass for it.
 */
async function readToEnd(reader: ReadableStreamDefaultReader<Uint8Array>, signal: AbortSignal) {
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return 'done'
    }
  } catch {
    return signal.aborted ? 'aborted' : 'error'
  }
}

// The guest sessions in the table; the process under test adds one when the stream opens.
async function anonymousSessionIds() {
  const rows = await db
    .connection(MIGRATOR_CONNECTION)
    .from('sessions')
    .whereNull('user_id')
    .select('id')
  return new Set(rows.map((row) => row.id as string))
}

test.group('T-OPS-027 web shutdown with a live stream open', () => {
  test('T-OPS-027 web SIGTERM with an open live stream: the stream ends and the process exits within 5 seconds', async ({
    assert,
  }) => {
    const port = await freePort()
    const base = `http://127.0.0.1:${port}`
    // A client network of its own, so the `live_ip` key the stream request charges is this test's.
    const ip = randomIPv4()
    const sessionsBefore = await anonymousSessionIds()
    const web = startWebServer(port)
    const controller = new AbortController()
    try {
      await waitUntilReady(web)

      // Made once the server is ready, so the 10 seconds count from the stream request, not the boot.
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(STREAM_HELD_AT_MOST_MS),
      ])
      const response = await fetch(`${base}/__transmit/events?uid=${randomUUID()}`, {
        headers: { 'Accept': 'text/event-stream', 'X-Forwarded-For': ip },
        signal,
      })
      assert.equal(response.status, 200, web.output())
      assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream/)
      const reader = response.body!.getReader()
      // The first frame (the stream's `:ok`) shows the server holds the stream before the signal.
      const first = await within(reader.read(), ENDS_WITHIN_MS)
      assert.notEqual(first, 'timeout', `the stream sent nothing:\n${web.output()}`)

      web.signal('SIGTERM')
      // One clock for both: the stream and the process each have the 5 seconds from the signal.
      const [end, exit] = await Promise.all([
        within(readToEnd(reader, signal), ENDS_WITHIN_MS),
        within(web.exited, ENDS_WITHIN_MS),
      ])
      assert.oneOf(
        end,
        ['done', 'error'],
        `the stream is still open ${ENDS_WITHIN_MS} ms after SIGTERM:\n${web.output()}`
      )
      assert.deepEqual(
        exit,
        { code: 0, signal: null },
        `the process did not exit with 0 within ${ENDS_WITHIN_MS} ms of SIGTERM:\n${web.output()}`
      )
    } finally {
      controller.abort()
      // A process that outlived the test would hold its port and its connections.
      if (!web.hasExited()) web.signal('SIGKILL')
      await within(web.exited, ENDS_WITHIN_MS)
      await forgetKeys('live_ip', clientNetwork(ip))
      const created = [...(await anonymousSessionIds())].filter((id) => !sessionsBefore.has(id))
      if (created.length > 0) {
        await db.connection(MIGRATOR_CONNECTION).from('sessions').whereIn('id', created).delete()
      }
    }
  }).timeout(70_000)
})
