import { readFileSync } from 'node:fs'
import { test } from '@japa/runner'

/*
 * T-OPS-033 (docs/11 §4.5): what the proxy may not do. A request that the app does not answer is
 * logged by the proxy with its URL, its headers and the visitor's address, and a URL may hold the
 * token of an emailed link or the secret of a courier's callback, so the log leaves the request
 * out. The readiness check, which tells the state of the database, is not public.
 */
const caddyfile = readFileSync(new URL('../../../docker/Caddyfile', import.meta.url), 'utf8')
  .replaceAll(/^\s*#.*$/gm, '')
  .replaceAll(/\s+/g, ' ')

test('T-OPS-033 the log of the proxy never holds a request', ({ assert }) => {
  assert.include(caddyfile, 'log default { format filter { wrap json fields { request delete } } }')
  // A `log` of a site would be an access log of its own, with every URL.
  assert.lengthOf(caddyfile.match(/\blog\b/g) ?? [], 1)
})

test('T-OPS-033 the readiness check is answered 404 from outside', ({ assert }) => {
  assert.include(caddyfile, '@ready path /health/ready respond @ready 404')
})
