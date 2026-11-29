import { test } from '@japa/runner'
import { createHash } from 'node:crypto'
import { GUEST_CART_COOKIE, guestTokenHash, newGuestToken } from '#modules/cart/domain/guest_token'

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
