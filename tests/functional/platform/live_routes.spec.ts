import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from '@japa/runner'
import router from '@adonisjs/core/services/router'
import transmit from '@adonisjs/transmit/services/main'
import transmitConfig from '#config/transmit'
import { clientNetwork, IP_LIMIT_OPERATIONS, LIVE_ROUTE_NAMES } from '#modules/platform/rate_limits'
import { forgetKeys, guest, postJson, type Guest } from '#tests/support/identity'
import { withStream } from '#tests/support/live'
import { captureLogs } from '#tests/support/logs'

/*
 * T-SHOP-013, the live-update routes of Transmit (ADR-0021, 01
 * FR-SHOP-015; start/routes/live.ts), over HTTP:
 * - the event stream answers `text/event-stream` with `no-transform` in
 *   `Cache-Control` and `X-Accel-Buffering: no`, so no proxy holds it back;
 * - a subscribe without the XSRF header answers 403, so the session and CSRF
 *   checks run on the library's routes as on every other write;
 * - a subscribe for a stream that nobody holds answers 400 with no body;
 * - a channel with no rule answers the same 400 even when the uid has an open
 *   stream, where Transmit alone would subscribe it (deny by default,
 *   start/live.ts; who may follow the shop inbox channel is tested in
 *   tests/functional/shops/shop_inbox_channel.spec.ts);
 * - a request without a `uid`, or without a text `channel` on the two POSTs,
 *   or with either over its cap, answers the same empty 400 and logs no
 *   `http.error`, where the library alone would throw and answer 500;
 * - the routes of the library under `/__transmit` are exactly three, each named in
 *   `LIVE_ROUTE_NAMES` and limited by `live_ip` (a new route of the library, unnamed and
 *   so unlimited, fails here);
 * - the caps are inclusive: a `uid` of 64 characters opens a stream, and an unsubscribe for an
 *   open stream with a `channel` of 128 characters is let through (204), where 129 is the 400;
 * - closing all streams ends an open response on an instance (see the test for what that
 *   does and does not prove about SIGTERM), and the stream's access line is still written, once,
 *   with its IP hash and no `http.error`;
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
const UNSUBSCRIBE = '/__transmit/unsubscribe'

// How long a closed stream may take to end before the test calls it still open.
const END_WITHIN_MS = 5_000
// How long the access line of a closed stream may take to be written (it is written once the response has closed).
const LOGGED_WITHIN_MS = 3_000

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
// A second instance, for the test that reads the access line, so neither closes the other's streams.
const accessProbe = new ProbeTransmit({ pingInterval: false }, router, null)

const PROBE_STREAM = '/__test__/live/probe-stream'
const ACCESS_PROBE_STREAM = '/__test__/live/access-probe-stream'

// Serves a stream of `instance` the way the application's event stream route does.
function serveStream(path: string, instance: typeof probe) {
  router.get(path, (ctx) => {
    const stream = instance.createStream({
      uid: randomUUID(),
      context: ctx,
      request: ctx.request.request,
      response: ctx.response.response,
      injectResponseHeaders: ctx.response.getHeaders(),
    })
    return ctx.response.stream(stream)
  })
}
serveStream(PROBE_STREAM, probe)
serveStream(ACCESS_PROBE_STREAM, accessProbe)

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

  test('T-SHOP-013 a subscribe for a stream nobody holds answers 400', async ({ assert }) => {
    const client = await guest()
    try {
      // The uid is on no open stream, so Transmit has nothing to subscribe: 400 with no body.
      // The channel has no rule either, which is refused first; the deny-by-default test below
      // is the one that holds a stream open for the uid.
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

  test('T-SHOP-013 a channel with no rule answers 400 even with an open stream', async ({
    assert,
  }) => {
    const client = await guest()
    const shopId = randomUUID()
    // Transmit alone subscribes the first three, since it ties none of them to a rule. It ties the
    // last to the inbox rule, which refuses a guest anyway; the same form from the shop's owner,
    // whom the rule would let in, is in shop_inbox_channel.spec.ts.
    const channels = [
      'nothing/here',
      `chat/shops/${shopId}/extra`,
      'chat/shops/',
      `/chat/shops/${shopId}`,
    ]
    await withStream(client, async (stream) => {
      for (const channel of channels) {
        const answer = await stream.subscribe(channel)
        assert.equal(answer.status, 400, channel)
        assert.equal(answer.text, '', channel)
        assert.deepEqual(transmit.getSubscribersFor(channel), [], channel)
      }
    })
  })

  test('T-SHOP-013 a subscribe without a channel answers 400', async ({ assert }) => {
    const client = await guest()
    const uid = randomUUID()
    const cases: [string, string, Record<string, unknown>][] = [
      ['a subscribe with no channel', SUBSCRIBE, { uid }],
      ['a subscribe with a number as the channel', SUBSCRIBE, { uid, channel: 7 }],
      ['a subscribe with an empty channel', SUBSCRIBE, { uid, channel: '' }],
      [
        'a subscribe with a channel of 129 characters',
        SUBSCRIBE,
        { uid, channel: 'c'.repeat(129) },
      ],
      ['a subscribe with no uid', SUBSCRIBE, { channel: 'nothing/here' }],
      [
        'a subscribe with a uid of 65 characters',
        SUBSCRIBE,
        { uid: 'u'.repeat(65), channel: 'x/y' },
      ],
      ['an unsubscribe with no channel', UNSUBSCRIBE, { uid }],
      ['an unsubscribe with no uid', UNSUBSCRIBE, { channel: 'nothing/here' }],
    ]
    try {
      const lines = await captureLogs(async () => {
        for (const [label, path, body] of cases) {
          const response = await postJson(client, path, body)
          assert.equal(response.status, 400, `${label}: ${response.text}`)
          assert.equal(response.text, '', label)
        }
      })
      assert.deepEqual(
        lines.filter((line) => line.message === 'http.error'),
        []
      )
    } finally {
      await forgetKeys('live_ip', clientNetwork(client.ip))
    }
  })

  test('T-SHOP-013 the stream without a uid answers 400', async ({ assert }) => {
    const client = await guest()
    const controller = new AbortController()
    const paths = [EVENTS, `${EVENTS}?uid=`, `${EVENTS}?uid=${'u'.repeat(65)}`]
    try {
      const lines = await captureLogs(async () => {
        for (const path of paths) {
          const response = await open(client, path, controller)
          assert.equal(response.status, 400, path)
          assert.equal(await response.text(), '', path)
        }
      })
      assert.deepEqual(
        lines.filter((line) => line.message === 'http.error'),
        []
      )
    } finally {
      controller.abort()
      await forgetKeys('live_ip', clientNetwork(client.ip))
    }
  })

  test('T-SHOP-013 a uid of 64 characters opens a stream', async ({ assert }) => {
    const client = await guest()
    const controller = new AbortController()
    try {
      const response = await open(client, `${EVENTS}?uid=${'u'.repeat(64)}`, controller)
      assert.equal(response.status, 200)
      assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream/)
    } finally {
      controller.abort()
      await forgetKeys('live_ip', clientNetwork(client.ip))
    }
  })

  test('T-SHOP-013 an unsubscribe with a channel of 128 characters is let through, 129 is not', async ({
    assert,
  }) => {
    const client = await guest()
    await withStream(client, async (stream) => {
      // The guard lets 128 through, and unsubscribing always answers 204, even for a channel
      // that was never followed.
      const inside = await postJson(client, UNSUBSCRIBE, {
        uid: stream.uid,
        channel: 'c'.repeat(128),
      })
      assert.equal(inside.status, 204, inside.text)
      const over = await postJson(client, UNSUBSCRIBE, {
        uid: stream.uid,
        channel: 'c'.repeat(129),
      })
      assert.equal(over.status, 400, over.text)
      assert.equal(over.text, '')
    })
  })

  test('T-SHOP-013 the routes of the library are exactly three, each named and limited by live_ip', ({
    assert,
  }) => {
    const routes = Object.values(router.toJSON())
      .flat()
      .filter((route) => route.pattern.startsWith('/__transmit'))
    assert.lengthOf(routes, 3, routes.map((route) => route.pattern).join(', '))
    const names = routes.map((route) => route.name ?? '')
    assert.sameMembers(names, Object.values(LIVE_ROUTE_NAMES))
    for (const name of names) {
      assert.equal(IP_LIMIT_OPERATIONS.get(name), 'live_ip', name)
    }
  })

  /*
   * What this proves: the library's `closeAllStreams()` ends an open response, on an instance of
   * its own (the probe above). What it does not run: the handler that calls it and the SIGTERM
   * that starts it. On SIGTERM, the handler in bin/server.ts calls `closeAllStreams()` before
   * `app.terminate()` makes the HTTP server wait for open responses, and `@adonisjs/transmit`'s
   * provider calls it again in its `shutdown()`, through the instance's `shutdown()` (read in
   * build/providers/transmit_provider.js and the library's `Transmit.shutdown`); that is why the
   * call is the one tested here. The real SIGTERM path, from the signal to the process's exit, is
   * tested on the real web process by `T-OPS-027` (tests/concurrency/platform/web_shutdown.spec.ts,
   * docs/11 §7.3).
   */
  test('T-SHOP-013 closing all streams ends an open stream', async ({ assert }) => {
    const client = await guest()
    const controller = new AbortController()
    try {
      const response = await open(client, PROBE_STREAM, controller)
      assert.equal(response.status, 200)
      assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream/)

      probe.closeAllStreams()
      const end = await endOf(response, END_WITHIN_MS)
      assert.oneOf(end, ['done', 'error'], 'the stream is still open after closeAllStreams')
    } finally {
      controller.abort()
    }
  })

  /*
   * The access line of a stream is written when the response ends, which for a stream is after the
   * socket is gone, and the socket no longer answers `request.ip()`. This route is unnamed, so no
   * rate limit has read the IP before the middleware does: a middleware that reads it only at the
   * end gets `undefined` and throws, which logs an `http.error` and loses the `http.request`. The
   * access log middleware reads it before `next()` (T-SHOP-013, access_log_middleware.ts).
   */
  test('T-SHOP-013 a stream closed by the server logs one access line with the IP hash and no error', async ({
    assert,
  }) => {
    const client = await guest()
    const controller = new AbortController()
    const isAccessLine = (line: { message: string; fields: Record<string, unknown> }) =>
      line.message === 'http.request' && line.fields.route === ACCESS_PROBE_STREAM
    try {
      const lines = await captureLogs(async (seen) => {
        const response = await open(client, ACCESS_PROBE_STREAM, controller)
        assert.equal(response.status, 200)

        accessProbe.closeAllStreams()
        const end = await endOf(response, END_WITHIN_MS)
        assert.oneOf(end, ['done', 'error'], 'the stream is still open after closeAllStreams')

        // The server writes the line when it has closed its side, which the client can see first.
        const deadline = Date.now() + LOGGED_WITHIN_MS
        while (!seen.some(isAccessLine) && Date.now() < deadline) await sleep(25)
      })

      const accessLines = lines.filter(isAccessLine)
      assert.lengthOf(accessLines, 1)
      assert.match(String(accessLines[0].fields.ip_hash), /^[0-9a-f]{64}$/)
      assert.deepEqual(
        lines.filter((line) => line.message === 'http.error'),
        []
      )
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
