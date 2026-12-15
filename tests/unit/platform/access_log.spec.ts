import { test } from '@japa/runner'
import type { HttpContext } from '@adonisjs/core/http'
import { hmacKeys } from '#config/crypto'
import { ipHash } from '#modules/platform/crypto/keyed_hash'
import AccessLogMiddleware from '#middleware/access_log_middleware'

/*
 * T-SHOP-013 (the access line of a stream the library destroyed inside the handler), on a
 * fake context, so it holds on every platform. A stream refused during shutdown has its
 * response destroyed inside the handler; the socket is then gone, and `request.ip()` answers
 * `undefined`. Whether Node still knows the address after that differs by platform, so the
 * HTTP test of it (tests/functional/platform/live_routes.spec.ts) cannot prove the fix
 * everywhere. Here `ip()` answers the address until the `next` function runs and `undefined`
 * after it, as a socket that goes away during the request does: the middleware must have
 * read the address before `next()`, or `ipHash` throws and the line is lost.
 */

const CLIENT_IP = '198.51.100.7'

type Line = { fields: Record<string, unknown>; message: string }

function fakeContext(options: { goneFromTheStart?: boolean } = {}) {
  const socket = { gone: options.goneFromTheStart ?? false }
  const lines: Line[] = []
  const ctx = {
    request: {
      url: () => '/__test__/live/probe-stream',
      method: () => 'GET',
      header: () => undefined,
      ip: () => (socket.gone ? undefined : CLIENT_IP),
    },
    route: { pattern: '/__test__/live/probe-stream', name: undefined },
    response: { getStatus: () => 200 },
    logger: {
      info: (fields: Record<string, unknown>, message: string) => lines.push({ fields, message }),
    },
  } as unknown as HttpContext
  return { ctx, socket, lines }
}

test.group('T-SHOP-013 the access line keeps the IP read when the request started', () => {
  test('T-SHOP-013 the IP hash is of the IP read before next(), though the socket is gone after it', async ({
    assert,
  }) => {
    const { ctx, socket, lines } = fakeContext()

    await new AccessLogMiddleware().handle(ctx, async () => {
      socket.gone = true
    })

    assert.lengthOf(lines, 1)
    assert.equal(lines[0].message, 'http.request')
    assert.equal(
      lines[0].fields.ip_hash,
      ipHash(hmacKeys.auditIp.release(), CLIENT_IP).toString('hex')
    )
    assert.containsSubset(lines[0].fields, {
      method: 'GET',
      route: '/__test__/live/probe-stream',
      status: 200,
    })
  })

  test('T-SHOP-013 the line is written, once, when the route throws after the socket is gone', async ({
    assert,
  }) => {
    const { ctx, socket, lines } = fakeContext()

    await assert.rejects(
      () =>
        new AccessLogMiddleware().handle(ctx, async () => {
          socket.gone = true
          throw new Error('the route failed')
        }),
      /the route failed/
    )

    assert.lengthOf(lines, 1)
    assert.equal(lines[0].message, 'http.request')
    assert.match(String(lines[0].fields.ip_hash), /^[0-9a-f]{64}$/)
  })

  test('T-SHOP-013 a client gone before the middleware ran logs ip_hash null, and the outcome is the handler', async ({
    assert,
  }) => {
    const { ctx, lines } = fakeContext({ goneFromTheStart: true })

    const result = await new AccessLogMiddleware().handle(ctx, async () => 'the handler result')

    assert.equal(result, 'the handler result')
    assert.lengthOf(lines, 1)
    assert.equal(lines[0].message, 'http.request')
    assert.isNull(lines[0].fields.ip_hash)
    assert.containsSubset(lines[0].fields, { method: 'GET', status: 200 })
  })
})
