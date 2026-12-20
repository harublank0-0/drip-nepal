import { createHash, randomBytes } from 'node:crypto'
import { test } from '@japa/runner'
import {
  CHAT_CODE_LIFETIME_SECONDS,
  CHAT_CODE_MAX_TRIES,
  CHAT_CODE_PATTERN,
  chatCodeHash,
  chatCodeMatches,
  newChatCode,
} from '#modules/messaging/domain/chat_code'

/*
 * T-SEC-047, the value of chat's email code (docs/07 §3.8 "Chat's email code"; 04a §14.7; chat
 * part C3): six digits with leading zeros kept, stored as an HMAC-SHA-256 under a key of its own,
 * compared in constant time; 10 minutes and five tries [Assumption A-72]. The operations over HTTP
 * are in tests/functional/messaging/chat_code.spec.ts.
 */

const KEY = randomBytes(32)

test.group('T-SEC-047 the chat code', () => {
  test('T-SEC-047 a code is six digits, whatever the number drawn, and a new one each time', ({
    assert,
  }) => {
    const seen = new Set<string>()
    for (let draw = 0; draw < 2_000; draw++) {
      const code = newChatCode()
      assert.match(code, CHAT_CODE_PATTERN)
      seen.add(code)
    }
    // Two thousand draws from a million values: far more than one distinct code.
    assert.isAbove(seen.size, 1_900)
  })

  test('T-SEC-047 the digits keep their leading zeros', ({ assert }) => {
    // One draw in ten has a leading zero, so 400 draws without one are as likely as 10^-18.
    const codes = Array.from({ length: 400 }, () => newChatCode())
    assert.isTrue(codes.some((code) => code.startsWith('0')))
    assert.isTrue(codes.every((code) => code.length === 6))
  })

  test('T-SEC-047 the pattern takes six digits and nothing else', ({ assert }) => {
    for (const good of ['000000', '042817', '999999']) assert.match(good, CHAT_CODE_PATTERN)
    for (const bad of ['', '12345', '1234567', '12 456', '12345a', '１２３４５６', '123456\n']) {
      assert.notMatch(bad, CHAT_CODE_PATTERN, JSON.stringify(bad))
    }
  })

  test('T-SEC-047 the stored hash is an HMAC-SHA-256 of the code under the key, not a plain hash', ({
    assert,
  }) => {
    const hash = chatCodeHash(KEY, '042817')
    assert.lengthOf(hash, 32)
    assert.isFalse(hash.equals(createHash('sha256').update('042817').digest()))
    assert.isTrue(hash.equals(chatCodeHash(KEY, '042817')))
    assert.isFalse(
      hash.equals(chatCodeHash(randomBytes(32), '042817')),
      'another key, another hash'
    )
    assert.isFalse(hash.equals(chatCodeHash(KEY, '042818')))
  })

  test('T-SEC-047 only the code whose hash was stored matches', ({ assert }) => {
    const stored = chatCodeHash(KEY, '042817')
    assert.isTrue(chatCodeMatches(KEY, '042817', stored))
    for (const wrong of ['042818', '42817', '', '0428170']) {
      assert.isFalse(chatCodeMatches(KEY, wrong, stored), wrong)
    }
    // A stored value of another length is no match, and no throw.
    assert.isFalse(chatCodeMatches(KEY, '042817', stored.subarray(0, 31)))
    assert.isFalse(chatCodeMatches(randomBytes(32), '042817', stored))
  })

  test('T-SEC-047 a code lives 10 minutes and takes five tries', ({ assert }) => {
    assert.equal(CHAT_CODE_LIFETIME_SECONDS, 600)
    assert.equal(CHAT_CODE_MAX_TRIES, 5)
  })
})
