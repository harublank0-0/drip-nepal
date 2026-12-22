import { test } from '@japa/runner'
import { readFile } from 'node:fs/promises'
import { parse } from 'yaml'
import {
  clientNetwork,
  IP_LIMIT_OPERATIONS,
  LIVE_ROUTE_NAMES,
  OWN_LIMIT_OPERATIONS,
  RATE_LIMITS,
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
 * turns its limit off. The three live-update routes of start/routes/live.ts
 * are the exception in `IP_LIMIT_OPERATIONS`: they are not operations (the
 * library fixes their paths outside `/api/v1`), so their names, `LIVE_ROUTE_NAMES`,
 * are exempt here.
 */

const LIVE_ROUTES: readonly string[] = Object.values(LIVE_ROUTE_NAMES)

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

test.group('T-SEC-051 the rows of chat’s limits on messages and new chats', () => {
  test('{name}: {requests} in {duration} under {prefix}')
    .with([
      { name: 'chat_message' as const, prefix: 'chat:message', requests: 20, duration: '1 minute' },
      {
        name: 'chat_message_day' as const,
        prefix: 'chat:message_day',
        requests: 300,
        duration: '24 hours',
      },
      {
        name: 'chat_message_shop' as const,
        prefix: 'chat:message_shop',
        requests: 20,
        duration: '1 minute',
      },
      {
        name: 'chat_message_chat' as const,
        prefix: 'chat:message_chat',
        requests: 300,
        duration: '24 hours',
      },
      {
        name: 'chat_message_shop_day' as const,
        prefix: 'chat:message_shop_day',
        requests: 2000,
        duration: '24 hours',
      },
      {
        name: 'chat_start_user' as const,
        prefix: 'chat:start_user',
        requests: 10,
        duration: '1 hour',
      },
    ])
    .run(({ assert }, { name, ...row }) => {
      assert.deepEqual(RATE_LIMITS[name], row)
    })
})

const HTTP_METHODS = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'])

let knownIds: Promise<Set<string>> | undefined

/*
 * The operation IDs of docs/openapi.yaml: every `operationId` of every HTTP
 * method under `paths`, plus every `x-pending-operations` entry. Read once,
 * on the first test, so a missing or broken spec fails only this group.
 */
function knownOperations(): Promise<Set<string>> {
  knownIds ??= (async () => {
    const spec = parse(await readFile('docs/openapi.yaml', 'utf8')) as {
      'paths'?: Record<string, Record<string, { operationId?: string } | undefined>>
      'x-pending-operations'?: string[]
    }
    const operationIds = Object.values(spec.paths ?? {}).flatMap((path) =>
      Object.entries(path)
        .filter(([method]) => HTTP_METHODS.has(method))
        .flatMap(([, operation]) => (operation?.operationId ? [operation.operationId] : []))
    )
    return new Set<string>([...operationIds, ...(spec['x-pending-operations'] ?? [])])
  })()
  return knownIds
}

test.group('T-SEC-011 the limit lists name real operations', () => {
  test('every OWN_LIMIT_OPERATIONS name is an operation of docs/openapi.yaml', async ({
    assert,
  }) => {
    const known = await knownOperations()
    const offending = [...OWN_LIMIT_OPERATIONS].filter((name) => !known.has(name))
    assert.deepEqual(offending, [])
  })

  test('every IP_LIMIT_OPERATIONS key is an operation of docs/openapi.yaml', async ({ assert }) => {
    const known = await knownOperations()
    const offending = [...IP_LIMIT_OPERATIONS.keys()].filter(
      (name) => !known.has(name) && !LIVE_ROUTES.includes(name)
    )
    assert.deepEqual(offending, [])
  })

  test('T-SHOP-013 the three live-update routes are charged live_ip on the client network', ({
    assert,
  }) => {
    assert.lengthOf(LIVE_ROUTES, 3)
    for (const name of LIVE_ROUTES) {
      assert.equal(IP_LIMIT_OPERATIONS.get(name), 'live_ip', name)
    }
  })

  test('an operation whose own rows count only failures is charged to api_user too (06 note 88)', ({
    assert,
  }) => {
    // `login_acct_ip`, `reauth`, `mfa_user` and `mfa` give a success its point back.
    for (const name of [
      'replacePayoutAccount',
      'requestAccountDeletion',
      'createShopCourierAccount',
      'rekeyShopCourierAccount',
      'disableShopCourierAccount',
      'verifyMfaChallenge',
      'confirmTotpEnrollment',
    ]) {
      assert.isFalse(OWN_LIMIT_OPERATIONS.has(name), `${name} bounds nothing that succeeds`)
    }
    // `password_change` and `totp_start` bound every call that passes the re-entry.
    for (const name of ['changePassword', 'startTotpEnrollment']) {
      assert.isTrue(OWN_LIMIT_OPERATIONS.has(name), name)
    }
  })

  test('updateMe is charged its own row by the middleware, as updateShopProfile is', ({
    assert,
  }) => {
    assert.equal(USER_LIMIT_OPERATIONS.get('updateMe'), 'profile_update')
    assert.equal(USER_LIMIT_OPERATIONS.get('updateShopProfile'), 'shop_profile_update')
  })

  test('every USER_LIMIT_OPERATIONS key is an operation and in OWN_LIMIT_OPERATIONS', async ({
    assert,
  }) => {
    const known = await knownOperations()
    const offending = [...USER_LIMIT_OPERATIONS.keys()].flatMap((name) => {
      const reasons: string[] = []
      if (!known.has(name)) reasons.push(`${name} is not an operation of docs/openapi.yaml`)
      if (!OWN_LIMIT_OPERATIONS.has(name)) reasons.push(`${name} is not in OWN_LIMIT_OPERATIONS`)
      return reasons
    })
    assert.deepEqual(offending, [])
  })
})
