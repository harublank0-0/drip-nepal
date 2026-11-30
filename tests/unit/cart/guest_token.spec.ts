import { test } from '@japa/runner'
import { createHash } from 'node:crypto'
import {
  GUEST_CART_COOKIE,
  guestActorScope,
  guestTokenHash,
  newGuestToken,
} from '#modules/cart/domain/guest_token'

/*
 * T-CART-003, the guest token of docs/04a §10.1 (01 AC-FR-CART-001-1; R1-S
 * part 4a): 32 random bytes as 43 base64url characters without padding; the
 * cart stores the SHA-256 of the 32 bytes; any other cookie value is no
 * token. The cookie over HTTP is in tests/functional/cart/cart.spec.ts.
 */
test.group('T-CART-003 the guest token', () => {
  test('T-CART-003 a new token is 43 base64url characters of 32 random bytes, a new one each time', ({
    assert,
  }) => {
    const first = newGuestToken()
    const second = newGuestToken()
    assert.match(first, /^[A-Za-z0-9_-]{43}$/)
    assert.lengthOf(Buffer.from(first, 'base64url'), 32)
    assert.notEqual(first, second)
    assert.equal(GUEST_CART_COOKIE, 'dripnepal_cart')
  })

  test('T-CART-003 the hash is the SHA-256 of the 32 bytes, 32 bytes long', ({ assert }) => {
    const token = newGuestToken()
    const hash = guestTokenHash(token)
    assert.isNotNull(hash)
    assert.lengthOf(hash!, 32)
    assert.isTrue(
      hash!.equals(createHash('sha256').update(Buffer.from(token, 'base64url')).digest())
    )
    assert.isTrue(hash!.equals(guestTokenHash(token)!), 'the same token hashes the same')
  })

  test('T-CART-003 a value that is not a token has no hash', ({ assert }) => {
    const token = newGuestToken()
    const cases: [string, unknown][] = [
      ['undefined', undefined],
      ['null', null],
      ['a number', 12345],
      ['empty', ''],
      ['42 characters', token.slice(0, 42)],
      ['44 characters', `${token}A`],
      ['standard base64 characters', `${token.slice(0, 42)}+`],
      ['padding', `${token.slice(0, 42)}=`],
      ['a space', `${token.slice(0, 20)} ${token.slice(21)}`],
      ['a session-cookie shape', `s:${token}.signature`],
    ]
    for (const [label, value] of cases) assert.isNull(guestTokenHash(value), label)
  })

  test('T-CART-003 a 43-character value that decodes to the same bytes as a token is refused, so one cart has one cookie value', ({
    assert,
  }) => {
    // The last character of 32 bytes carries 4 bits: 'A' and 'B' both decode to 0 in them.
    const canonical = `${'A'.repeat(42)}A`
    const imitation = `${'A'.repeat(42)}B`
    assert.isNotNull(guestTokenHash(canonical))
    assert.isNull(guestTokenHash(imitation))
  })
})

/*
 * T-CHK-015, the idempotency scope of a guest's `placeOrder` (docs/06 §7.1,
 * docs/04a §15.2; R1-S part 4f-ii): `guest:` and the hex SHA-256 of
 * `idempotency_scope:` followed by the token's hash, a value derived from the
 * cart's lookup key but not equal to it. The CHECK that accepts it is in
 * tests/functional/checkout/guest_place_order.spec.ts.
 */
test.group('T-CHK-015 the idempotency scope of a guest', () => {
  test('T-CHK-015 the scope is guest: and 64 lowercase hex characters, the same for the same hash and another for another', ({
    assert,
  }) => {
    const hash = guestTokenHash(newGuestToken())!
    const scope = guestActorScope(hash)
    assert.match(scope, /^guest:[0-9a-f]{64}$/)
    assert.equal(guestActorScope(Buffer.from(hash)), scope)
    assert.notEqual(guestActorScope(guestTokenHash(newGuestToken())!), scope)
  })

  test('T-CHK-015 the scope is the SHA-256 of idempotency_scope: and the hash, not the hash itself', ({
    assert,
  }) => {
    const hash = guestTokenHash(newGuestToken())!
    const expected = createHash('sha256')
      .update(Buffer.concat([Buffer.from('idempotency_scope:'), hash]))
      .digest('hex')
    const scope = guestActorScope(hash)
    assert.equal(scope, `guest:${expected}`)
    // The stored scope is not the cart's lookup key, nor a plain hash of it.
    assert.notInclude(scope, hash.toString('hex'))
    assert.notInclude(scope, createHash('sha256').update(hash).digest('hex'))
  })
})
