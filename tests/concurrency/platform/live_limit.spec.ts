import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import encryption from '@adonisjs/core/services/encryption'
import { CookieClient } from '@adonisjs/core/http'
import { clientNetwork, RATE_LIMITS } from '#modules/platform/rate_limits'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import { forgetKeys, guest, postJson } from '#tests/support/identity'

/*
 * T-SHOP-013, the `live_ip` limit of the live-update routes (docs/06 §9.1,
 * proposed; ADR-0021): 60 requests a minute from one client network,
 * then 429 `RATE_LIMITED` as a problem. The limiter store commits on its own
 * connection, so the test is here (docs/10 §3.3). It uses its own client
 * network, sent as `X-Forwarded-For` (loopback is a trusted proxy,
 * config/app.ts), and deletes its `live_ip` key and the guest session its
 * requests made.
 */

const SUBSCRIBE = '/__transmit/subscribe'
const cookies = new CookieClient(encryption.use())

function sessionIdOf(browser: { cookie(name: string): string | undefined }) {
  const value = browser.cookie('dripnepal_session')
  return value ? (cookies.unsign('dripnepal_session', decodeURIComponent(value)) as string) : null
}

test.group('T-SHOP-013 live_ip on the live-update routes', () => {
  test('T-SHOP-013 live_ip answers 429 after 60 requests in a minute from one network', async ({
    assert,
  }) => {
    const client = await guest()
    const sessionId = sessionIdOf(client.browser)
    try {
      // A well-formed call for a channel with no rule and a stream nobody holds: each passes
      // the limiter and the field check, then is refused with 400 (the subscribe route
      // answers a `uid` that no open stream of the caller holds, since chat part C2, and a
      // channel with no rule). So only the 61st is stopped by the limit.
      const subscribe = () =>
        postJson(client, SUBSCRIBE, { uid: randomUUID(), channel: 'nothing/here' })
      for (let n = 1; n <= RATE_LIMITS.live_ip.requests; n++) {
        const answer = await subscribe()
        assert.equal(answer.status, 400, `request ${n}: ${answer.text}`)
      }

      const limited = await subscribe()
      assert.equal(limited.status, 429, limited.text)
      assert.include(limited.headers.get('content-type') ?? '', 'application/problem+json')
      assert.equal(limited.body.code, 'RATE_LIMITED')
      const retryAfter = Number(limited.headers.get('retry-after'))
      assert.isAbove(retryAfter, 0)
      assert.isAtMost(retryAfter, 60)
    } finally {
      await forgetKeys('live_ip', clientNetwork(client.ip))
      if (sessionId)
        await db.connection(MIGRATOR_CONNECTION).from('sessions').where('id', sessionId).delete()
    }
  }).timeout(60_000)
})
