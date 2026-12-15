import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import router from '@adonisjs/core/services/router'
import transmit from '@adonisjs/transmit/services/main'
import transmitConfig from '#config/transmit'
import { clientNetwork } from '#modules/platform/rate_limits'
import { forgetKeys, guest, postJson, type Guest } from '#tests/support/identity'

/*
 * T-SHOP-013, the live-update routes of Transmit (ADR-0021 (proposed), 01
 * FR-SHOP-015; start/routes/live.ts), over HTTP:
 * - the event stream answers `text/event-stream` with `no-transform` in
 *   `Cache-Control` and `X-Accel-Buffering: no`, so no proxy holds it back;
 * - a subscribe without the XSRF header answers 403, so the session and CSRF
 *   checks run on the library's routes as on every other write;
 * - a subscribe for a stream that nobody holds answers 400 with no body;
 * - closing all streams ends an open one, which is what the provider's
 *   shutdown does on SIGTERM;
 * - the ping is on, every 30 seconds, under Cloudflare's 100-second cut.
 * The `live_ip` limit is tested in tests/concurrency/platform/live_limit.spec.ts,
 * since its keys commit on their own connection.
 *
 * Each request is made from its own client network, sent as `X-Forwarded-For`
 * (loopback is a trusted proxy, config/app.ts), and its `live_ip` key is
 * deleted afterwards. Every stream a test opens is aborted before it ends.
 */

const EVENTS = '/__transmit/events'
const SUBSCRIBE = '/__transmit/subscribe'

// How long a closed stream may take to end before the test calls it still open.
const END_WITHIN_MS = 5_000

/*
 * A Transmit of the test's own, with the application's class. `closeAllStreams`
 * closes a manager for the life of the process (later streams are destroyed as
 * they open), so closing the application's own would break every other stream
 * test of the run. This one serves the probe route below, through the library's
 * own `createStream`, as the application's event stream route does.
 */
const ProbeTransmit = transmit.constructor as new (
  config: { pingInterval: false },
  routes: typeof router,
  transport?: null
) => typeof transmit
const probe = new ProbeTransmit({ pingInterval: false }, router, null)

router.get('/__test__/live/probe-stream', (ctx) => {
  const stream = probe.createStream({
    uid: randomUUID(),
    context: ctx,
    request: ctx.request.request,
    response: ctx.response.response,
    injectResponseHeaders: ctx.response.getHeaders(),
  })
  return ctx.response.stream(stream)
})

// Opens a stream path as `client`; abort `controller` to close it.
function open(client: Guest, path: string, controller: AbortController) {
  return client.browser.request(path, {
    headers: { 'X-Forwarded-For': client.ip, 'Accept': 'text/event-stream' },
    signal: controller.signal,
  })
}

// How the body of `response` ends: it is read until it is done, it fails, or the time is up.
async function endOf(response: Response, milliseconds: number) {
  const reader = response.body!.getReader()
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<'open'>((resolve) => {
    timer = setTimeout(() => resolve('open'), milliseconds)
  })
  const ended = (async () => {
    try {
      // Frames (the first is a comment that opens the stream) are of no interest here.
      let chunk = await reader.read()
      while (!chunk.done) chunk = await reader.read()
      return 'done' as const
    } catch {
      // A destroyed socket fails the read instead of ending it with `done`.
      return 'error' as const
    }
  })()
  try {
    return await Promise.race([ended, timeout])
  } finally {
    clearTimeout(timer)
  }
}

test.group('T-SHOP-013 the live-update routes', () => {
  test('T-SHOP-013 the stream answers text/event-stream without buffering', async ({ assert }) => {
    const client = await guest()
    const controller = new AbortController()
    try {
      const response = await open(client, `${EVENTS}?uid=${randomUUID()}`, controller)
      assert.equal(response.status, 200)
      assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream/)
      assert.include(response.headers.get('cache-control') ?? '', 'no-transform')
      assert.equal(response.headers.get('x-accel-buffering'), 'no')
    } finally {
      controller.abort()
      await forgetKeys('live_ip', clientNetwork(client.ip))
    }
  })

  test('T-SHOP-013 a subscribe without the XSRF header answers 403', async ({ assert }) => {
    const client = await guest()
    try {
      const response = await postJson(
        client,
        SUBSCRIBE,
        { uid: randomUUID(), channel: `chat/shops/${randomUUID()}` },
        { 'X-XSRF-TOKEN': '' }
      )
      assert.equal(response.status, 403, response.text)
      assert.equal(response.body.code, 'FORBIDDEN')
      // An error answer, never a redirect that `fetch` would follow to a 200 page.
      assert.include(response.headers.get('content-type') ?? '', 'application/problem+json')
      assert.isNull(response.headers.get('location'))
    } finally {
      await forgetKeys('live_ip', clientNetwork(client.ip))
    }
  })

  test('T-SHOP-013 a channel nobody authorised answers 400', async ({ assert }) => {
    const client = await guest()
    try {
      // The uid is on no open stream, so Transmit has nothing to subscribe: 400 with no body.
      const response = await postJson(client, SUBSCRIBE, {
        uid: randomUUID(),
        channel: 'nothing/here',
      })
      assert.equal(response.status, 400, response.text)
      assert.equal(response.text, '')
    } finally {
      await forgetKeys('live_ip', clientNetwork(client.ip))
    }
  })

  test('T-SHOP-013 closing all streams ends an open stream', async ({ assert }) => {
    const client = await guest()
    const controller = new AbortController()
    try {
      const response = await open(client, '/__test__/live/probe-stream', controller)
      assert.equal(response.status, 200)
      assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream/)

      probe.closeAllStreams()
      const end = await endOf(response, END_WITHIN_MS)
      assert.oneOf(end, ['done', 'error'], 'the stream is still open after closeAllStreams')
    } finally {
      controller.abort()
    }
  })

  test('T-SHOP-013 the stream pings every 30 seconds, inside the 100 seconds Cloudflare allows idle', ({
    assert,
  }) => {
    assert.equal(transmitConfig.pingInterval, '30s')
    assert.isNull(transmitConfig.transport)
  })
})
