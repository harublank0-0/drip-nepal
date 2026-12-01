import { test } from '@japa/runner'
import { readFile } from 'node:fs/promises'
import { parse } from 'yaml'
import {
  clientNetwork,
  IP_LIMIT_OPERATIONS,
  OWN_LIMIT_OPERATIONS,
  rateLimitKey,
  USER_LIMIT_OPERATIONS,
} from '#modules/platform/rate_limits'

/*
 * T-SEC-011, the grouping of docs/06 §9.1 and docs/07 §3.6: the client
 * network that every IP-keyed limiter key is built from. IPv4 as is, an
 * IPv4-mapped IPv6 address as its IPv4 address, any other IPv6 address as
 * its /64. T-SEC-101: the hashed key has a fixed length. The last group
 * checks that every name in the three limit lists is an operationId of
 * docs/openapi.yaml or a pending operation, since a misspelt name silently
 * turns its limit off.
 */

test.group('T-SEC-011 the client network of a limiter key', () => {
  test('{ip} → {network}')
    .with([
      { ip: '203.0.113.7', network: '203.0.113.7' },
      { ip: '::ffff:203.0.113.7', network: '203.0.113.7' },
      { ip: '::FFFF:cb00:7107', network: '203.0.113.7' },
      { ip: '2001:db8:1:2:3:4:5:6', network: '2001:db8:1:2::/64' },
      { ip: '2001:db8:1:2::9', network: '2001:db8:1:2::/64' },
      { ip: '2001:0DB8:0001:0002::', network: '2001:db8:1:2::/64' },
      { ip: '2001:db8::1', network: '2001:db8:0:0::/64' },
      { ip: '2001:db8:1:2::1.2.3.4', network: '2001:db8:1:2::/64' },
      { ip: '::1', network: '0:0:0:0::/64' },
      { ip: 'fe80::1%eth0', network: 'fe80:0:0:0::/64' },
      { ip: 'not-an-address', network: 'not-an-address' },
    ])
    .run(({ assert }, { ip, network }) => {
      assert.equal(clientNetwork(ip), network)
    })

  test('two hosts of one /64 share a key; the next /64 does not', ({ assert }) => {
    const key = (ip: string) => rateLimitKey('login_ip', clientNetwork(ip))
    assert.equal(key('2001:db8:aa:bb::1'), key('2001:db8:aa:bb:ffff:ffff:ffff:fffe'))
    assert.notEqual(key('2001:db8:aa:bb::1'), key('2001:db8:aa:bc::1'))
  })
})

test.group('T-SEC-101 limiter keys have a fixed length', () => {
  test('a 254-character email and an IPv6 address give a 64-hex key', ({ assert }) => {
    const email = `${'a'.repeat(242)}@example.com`
    assert.lengthOf(email, 254)
    const key = rateLimitKey('login_acct_ip', email, clientNetwork('2001:db8:1:2:3:4:5:6'))
    assert.match(key, /^login:acct_ip:[0-9a-f]{64}$/)
    assert.notInclude(key, 'example.com')
  })

  test('parts are hashed unambiguously', ({ assert }) => {
    assert.notEqual(
      rateLimitKey('login_acct_ip', 'a|b', 'c'),
      rateLimitKey('login_acct_ip', 'a', 'b|c')
    )
  })
})

const spec = parse(await readFile('docs/openapi.yaml', 'utf8')) as {
  'paths'?: Record<string, Record<string, { operationId?: string } | undefined>>
  'x-pending-operations'?: string[]
}

const HTTP_METHODS = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'])

const operationIds = Object.values(spec.paths ?? {}).flatMap((path) =>
  Object.entries(path)
    .filter(([method]) => HTTP_METHODS.has(method))
    .flatMap(([, operation]) => (operation?.operationId ? [operation.operationId] : []))
)

const knownOperations = new Set<string>([...operationIds, ...(spec['x-pending-operations'] ?? [])])

test.group('T-SEC-011 the limit lists name real operations', () => {
  test('every OWN_LIMIT_OPERATIONS name is an operation of docs/openapi.yaml', ({ assert }) => {
    const offending = [...OWN_LIMIT_OPERATIONS].filter((name) => !knownOperations.has(name))
    assert.deepEqual(offending, [])
  })

  test('every IP_LIMIT_OPERATIONS key is an operation of docs/openapi.yaml', ({ assert }) => {
    const offending = [...IP_LIMIT_OPERATIONS.keys()].filter((name) => !knownOperations.has(name))
    assert.deepEqual(offending, [])
  })

  test('every USER_LIMIT_OPERATIONS key is an operation and in OWN_LIMIT_OPERATIONS', ({
    assert,
  }) => {
    const offending = [...USER_LIMIT_OPERATIONS.keys()].flatMap((name) => {
      const reasons: string[] = []
      if (!knownOperations.has(name))
        reasons.push(`${name} is not an operation of docs/openapi.yaml`)
      if (!OWN_LIMIT_OPERATIONS.has(name)) reasons.push(`${name} is not in OWN_LIMIT_OPERATIONS`)
      return reasons
    })
    assert.deepEqual(offending, [])
  })
})
