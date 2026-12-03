import { createHmac } from 'node:crypto'
import { test } from '@japa/runner'
import {
  ORDER_LINK_DAYS,
  orderLinkExpiry,
  signOrderLink,
  verifyOrderLink,
} from '#modules/orders/domain/order_link'
import { ORDER_LINK_TOKEN_PATTERN, ORDER_NUMBER_PATTERN } from '#shared/constants/orders'

/*
 * T-ORD-014 (the pure part), the signed tracking link of a guest's order email
 * (01 §4.7; 07 §4.6; R1-S part 5b) on app/modules/orders/domain/order_link.ts:
 * - a token signed for a number verifies to that number until its expiry, and
 *   is the same token every time it is signed for the same order;
 * - another number, another expiry, a changed signature character (also a 43rd
 *   character that decodes to the same bytes), another key, and a token at or
 *   past its expiry give null;
 * - a token of another shape gives null: two or four parts, a lowercase number,
 *   padded base64, an expiry that is not digits or too long, a short signature,
 *   an empty string;
 * - the token is the number, the expiry in epoch seconds and the HMAC-SHA256 of
 *   `order-link:v1|{number}|{exp}` and nothing else, so it holds no personal data;
 * - the link expires `ORDER_LINK_DAYS` (90) days after the order is placed.
 * The route, the session and the pages are
 * tests/functional/orders/order_link.spec.ts.
 */

const KEY = Buffer.alloc(32, 7)
const OTHER_KEY = Buffer.alloc(32, 9)
const NUMBER = 'DN-4K7Q2M9'
const OTHER_NUMBER = 'DN-ABC1234'
const NOW = new Date('2026-12-03T10:00:00.000Z')
const EXPIRES = new Date('2027-03-03T10:00:00.000Z')
const EXP = String(EXPIRES.getTime() / 1000)

const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

// The token's three parts.
function partsOf(token: string) {
  const [number, exp, signature] = token.split('.')
  return { number, exp, signature }
}

// `token` with its signature's character at `index` replaced by the next one of the alphabet.
function withSignatureCharacter(token: string, index: number, step = 1) {
  const { number, exp, signature } = partsOf(token)
  const next = BASE64URL[(BASE64URL.indexOf(signature[index]) + step) % BASE64URL.length]
  return `${number}.${exp}.${signature.slice(0, index)}${next}${signature.slice(index + 1)}`
}

test.group('T-ORD-014 the signed tracking link', () => {
  test('T-ORD-014 a signed token verifies to its number before its expiry, and signing again gives the same token', ({
    assert,
  }) => {
    const token = signOrderLink(KEY, NUMBER, EXPIRES)
    assert.match(token, ORDER_LINK_TOKEN_PATTERN)
    assert.equal(verifyOrderLink(KEY, token, NOW), NUMBER)
    assert.equal(signOrderLink(KEY, NUMBER, EXPIRES), token)
    assert.notEqual(signOrderLink(KEY, OTHER_NUMBER, EXPIRES), token)
    assert.equal(verifyOrderLink(KEY, signOrderLink(KEY, OTHER_NUMBER, EXPIRES), NOW), OTHER_NUMBER)
  })

  test('T-ORD-014 the token is the number, the expiry in epoch seconds and the HMAC-SHA256 of the two, and nothing else', ({
    assert,
  }) => {
    const token = signOrderLink(KEY, NUMBER, EXPIRES)
    const { number, exp, signature } = partsOf(token)
    const wanted = createHmac('sha256', KEY)
      .update(`order-link:v1|${NUMBER}|${EXP}`)
      .digest('base64url')
    assert.equal(token, `${NUMBER}.${EXP}.${wanted}`)
    assert.equal(number, NUMBER)
    assert.match(number, ORDER_NUMBER_PATTERN)
    assert.equal(exp, EXP)
    assert.lengthOf(signature, 43)
    assert.lengthOf(Buffer.from(signature, 'base64url'), 32)
    // A part of a second gives the whole seconds before it.
    assert.equal(
      signOrderLink(KEY, NUMBER, new Date(EXPIRES.getTime() + 999)),
      `${NUMBER}.${EXP}.${wanted}`
    )
  })

  test('T-ORD-014 {name} does not verify')
    .with([
      {
        name: 'another number with the same signature',
        token: () => {
          const { exp, signature } = partsOf(signOrderLink(KEY, NUMBER, EXPIRES))
          return `${OTHER_NUMBER}.${exp}.${signature}`
        },
      },
      {
        name: 'a later expiry with the same signature',
        token: () => {
          const { number, signature } = partsOf(signOrderLink(KEY, NUMBER, EXPIRES))
          return `${number}.${Number(EXP) + 86_400}.${signature}`
        },
      },
      {
        name: 'the expiry with a leading zero',
        token: () => {
          const { number, exp, signature } = partsOf(signOrderLink(KEY, NUMBER, EXPIRES))
          return `${number}.0${exp}.${signature}`
        },
      },
      {
        name: 'a changed first signature character',
        token: () => withSignatureCharacter(signOrderLink(KEY, NUMBER, EXPIRES), 0),
      },
      {
        name: 'a changed middle signature character',
        token: () => withSignatureCharacter(signOrderLink(KEY, NUMBER, EXPIRES), 20),
      },
      {
        name: 'a token signed with another key',
        token: () => signOrderLink(OTHER_KEY, NUMBER, EXPIRES),
      },
    ])
    .run(({ assert }, { token }) => {
      assert.isNull(verifyOrderLink(KEY, token(), NOW))
    })

  test('T-ORD-014 a 43rd signature character whose spare bits differ decodes to the same bytes, and still does not verify', ({
    assert,
  }) => {
    // The 43rd character carries 4 bits and 2 spare ones; the next one of the alphabet differs only there.
    const token = signOrderLink(KEY, NUMBER, EXPIRES)
    const changed = withSignatureCharacter(token, 42)
    assert.notEqual(changed, token)
    assert.deepEqual(
      Buffer.from(partsOf(changed).signature, 'base64url'),
      Buffer.from(partsOf(token).signature, 'base64url')
    )
    assert.isNull(verifyOrderLink(KEY, changed, NOW))
  })

  test('T-ORD-014 a token verifies until the millisecond before its expiry; at its expiry and after, it has expired', ({
    assert,
  }) => {
    const token = signOrderLink(KEY, NUMBER, EXPIRES)
    assert.equal(verifyOrderLink(KEY, token, new Date(EXPIRES.getTime() - 1)), NUMBER)
    assert.isNull(verifyOrderLink(KEY, token, EXPIRES))
    assert.isNull(verifyOrderLink(KEY, token, new Date(EXPIRES.getTime() + 1)))
    assert.isNull(verifyOrderLink(KEY, token, new Date(EXPIRES.getTime() + 365 * 86_400_000)))
    // A token signed with an expiry already past never verifies.
    assert.isNull(verifyOrderLink(KEY, signOrderLink(KEY, NUMBER, NOW), NOW))
  })

  test('T-ORD-014 a token of the wrong shape, {name}, does not verify')
    .with([
      { name: 'empty', token: () => '' },
      {
        name: 'two parts',
        token: () => {
          const { number, signature } = partsOf(signOrderLink(KEY, NUMBER, EXPIRES))
          return `${number}.${signature}`
        },
      },
      { name: 'four parts', token: () => `${signOrderLink(KEY, NUMBER, EXPIRES)}.${EXP}` },
      {
        name: 'a lowercase number',
        token: () => signOrderLink(KEY, NUMBER.toLowerCase(), EXPIRES),
      },
      { name: 'a package number', token: () => signOrderLink(KEY, `${NUMBER}-1`, EXPIRES) },
      {
        name: 'a letter outside the alphabet',
        token: () => signOrderLink(KEY, 'DN-ILOU123', EXPIRES),
      },
      { name: 'padded base64', token: () => `${signOrderLink(KEY, NUMBER, EXPIRES)}=` },
      {
        name: 'a signature one character short',
        token: () => signOrderLink(KEY, NUMBER, EXPIRES).slice(0, -1),
      },
      {
        name: 'an expiry that is not digits',
        token: () => {
          const { number, signature } = partsOf(signOrderLink(KEY, NUMBER, EXPIRES))
          return `${number}.17x4.${signature}`
        },
      },
      {
        name: 'a negative expiry',
        token: () => {
          const { number, signature } = partsOf(signOrderLink(KEY, NUMBER, EXPIRES))
          return `${number}.-${EXP}.${signature}`
        },
      },
      {
        name: 'an expiry of 12 digits',
        token: () => signOrderLink(KEY, NUMBER, new Date(100_000_000_000 * 1000)),
      },
      {
        name: 'surrounding spaces',
        token: () => ` ${signOrderLink(KEY, NUMBER, EXPIRES)} `,
      },
    ])
    .run(({ assert }, { token }) => {
      const value = token()
      assert.notMatch(value, ORDER_LINK_TOKEN_PATTERN)
      assert.isNull(verifyOrderLink(KEY, value, NOW))
    })

  test('T-ORD-014 the link expires 90 days after the order is placed', ({ assert }) => {
    assert.equal(ORDER_LINK_DAYS, 90)
    const placedAt = new Date('2026-12-03T10:15:30.123Z')
    assert.equal(orderLinkExpiry(placedAt).toISOString(), '2027-03-03T10:15:30.123Z')
    const token = signOrderLink(KEY, NUMBER, orderLinkExpiry(placedAt))
    assert.equal(verifyOrderLink(KEY, token, new Date('2027-03-03T10:15:29.999Z')), NUMBER)
    assert.isNull(verifyOrderLink(KEY, token, new Date('2027-03-03T10:15:30.000Z')))
  })
})
