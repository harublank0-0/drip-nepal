import { createHmac, randomBytes } from 'node:crypto'
import { test } from '@japa/runner'
import {
  CHAT_LINK_DAYS,
  chatLinkExpiry,
  signChatLink,
  signStopLink,
  verifyChatLink,
  verifyStopLink,
} from '#modules/messaging/domain/chat_link'

/*
 * T-SEC-048 (the pure part), the two signed links of chat's reply emails (docs/07 §3.8 "Chat's
 * emailed links"; 04a §14.8; chat part C4) on app/modules/messaging/domain/chat_link.ts:
 * - an open token `{conversation_id}.{exp}.{sig}` and a stop token `c.{conversation_id}.{sig}` or
 *   `s.{shop_id}.{sig}` verify to what they were signed for, and signing again gives the same token;
 * - each is the ID, the expiry in whole epoch seconds for the open one, and the HMAC-SHA-256 of
 *   `chat-link:v1|open|{id}|{exp}` or `chat-link:v1|stop|{c|s}|{id}`, in 43 base64url characters;
 * - a changed ID, expiry, side or signature, another key's token, an ID in upper case (even one the
 *   key has signed), a last signature character with other spare bits, and a token of another shape
 *   all give null;
 * - an open token is no stop token and the reverse, by shape and by the signed text, and a
 *   customer's stop token is none for a shop;
 * - an open token is valid until the millisecond before its expiry and not at it, a stop token has
 *   no expiry, and the link lives `CHAT_LINK_DAYS` (7) days from the claim of the email.
 * The pages and the press are tests/functional/messaging/chat_link.spec.ts.
 */

const KEY = Buffer.alloc(32, 7)
const OTHER_KEY = Buffer.alloc(32, 9)
const CONVERSATION = '0193a5d2-7c4e-7a10-9b2f-3c8d5e6f7a01'
const SHOP = '0193a5d2-7c4e-7a10-9b2f-3c8d5e6f7a02'
const OTHER_CONVERSATION = '0193a5d2-7c4e-7a10-9b2f-3c8d5e6f7a03'
const NOW = new Date('2026-12-20T10:00:00.000Z')
const EXPIRES = new Date('2026-12-27T10:00:00.000Z')
const EXP = String(EXPIRES.getTime() / 1000)

const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

// The HMAC-SHA-256 of `text` as the token carries it, computed here and not by the code under test.
function hmac(text: string, key = KEY) {
  return createHmac('sha256', key).update(text).digest('base64url')
}

// The three parts of a token, whichever kind: `{id}.{exp}.{sig}` or `{c|s}.{id}.{sig}`.
function partsOf(token: string) {
  const [first, second, signature] = token.split('.')
  return { first, second, signature }
}

// `token` with its signature's character at `index` replaced by the next one of the alphabet.
function withSignatureCharacter(token: string, index: number, step = 1) {
  const { first, second, signature } = partsOf(token)
  const next = BASE64URL[(BASE64URL.indexOf(signature[index]) + step) % BASE64URL.length]
  return `${first}.${second}.${signature.slice(0, index)}${next}${signature.slice(index + 1)}`
}

const openToken = () => signChatLink(KEY, CONVERSATION, EXPIRES)
const customerStopToken = () =>
  signStopLink(KEY, { side: 'customer', conversationId: CONVERSATION })
const shopStopToken = () => signStopLink(KEY, { side: 'shop', shopId: SHOP })

test.group('T-SEC-048 the signed open link', () => {
  test('T-SEC-048 a signed token verifies to its conversation and expiry, and signing again gives the same token', ({
    assert,
  }) => {
    const token = openToken()
    assert.deepEqual(verifyChatLink(KEY, token, NOW), {
      conversationId: CONVERSATION,
      expiresAt: EXPIRES,
    })
    assert.equal(signChatLink(KEY, CONVERSATION, EXPIRES), token)
    assert.notEqual(signChatLink(KEY, OTHER_CONVERSATION, EXPIRES), token)
    assert.equal(
      verifyChatLink(KEY, signChatLink(KEY, OTHER_CONVERSATION, EXPIRES), NOW)?.conversationId,
      OTHER_CONVERSATION
    )
    assert.notEqual(signChatLink(KEY, CONVERSATION, new Date(EXPIRES.getTime() + 1000)), token)
  })

  test('T-SEC-048 the token is the ID, the expiry in epoch seconds and the HMAC-SHA-256 of the signed text, and nothing else', ({
    assert,
  }) => {
    const token = openToken()
    const { first, second, signature } = partsOf(token)
    assert.equal(
      token,
      `${CONVERSATION}.${EXP}.${hmac(`chat-link:v1|open|${CONVERSATION}|${EXP}`)}`
    )
    assert.equal(first, CONVERSATION)
    assert.equal(second, EXP)
    assert.lengthOf(signature, 43)
    assert.lengthOf(Buffer.from(signature, 'base64url'), 32)
    // A part of a second gives the whole seconds before it, so every attempt of one email has one link.
    assert.equal(signChatLink(KEY, CONVERSATION, new Date(EXPIRES.getTime() + 999)), token)
    assert.deepEqual(
      verifyChatLink(KEY, signChatLink(KEY, CONVERSATION, new Date(EXPIRES.getTime() + 999)), NOW),
      { conversationId: CONVERSATION, expiresAt: EXPIRES }
    )
  })

  test('T-SEC-048 {name} does not verify as an open token')
    .with([
      {
        name: 'another conversation with the same signature',
        token: () => {
          const { second, signature } = partsOf(openToken())
          return `${OTHER_CONVERSATION}.${second}.${signature}`
        },
      },
      {
        name: 'a later expiry with the same signature',
        token: () => {
          const { first, signature } = partsOf(openToken())
          return `${first}.${Number(EXP) + 86_400}.${signature}`
        },
      },
      {
        name: 'the expiry with a leading zero',
        token: () => {
          const { first, second, signature } = partsOf(openToken())
          return `${first}.0${second}.${signature}`
        },
      },
      {
        name: 'a changed first signature character',
        token: () => withSignatureCharacter(openToken(), 0),
      },
      {
        name: 'a changed middle signature character',
        token: () => withSignatureCharacter(openToken(), 20),
      },
      {
        name: 'a token signed with another key',
        token: () => signChatLink(OTHER_KEY, CONVERSATION, EXPIRES),
      },
      {
        name: 'an upper-case ID that the key has signed',
        token: () => signChatLink(KEY, CONVERSATION.toUpperCase(), EXPIRES),
      },
      {
        name: 'a signature over the text without the version prefix',
        token: () => `${CONVERSATION}.${EXP}.${hmac(`open|${CONVERSATION}|${EXP}`)}`,
      },
      {
        name: 'the signature of the stop text for the same ID',
        token: () => `${CONVERSATION}.${EXP}.${hmac(`chat-link:v1|stop|c|${CONVERSATION}`)}`,
      },
    ])
    .run(({ assert }, { token }) => {
      assert.isNull(verifyChatLink(KEY, token(), NOW))
    })

  test('T-SEC-048 a 43rd signature character whose spare bits differ decodes to the same bytes, and still does not verify', ({
    assert,
  }) => {
    // The 43rd character carries 4 bits and 2 spare ones; the next one of the alphabet differs only there.
    const token = openToken()
    const changed = withSignatureCharacter(token, 42)
    assert.notEqual(changed, token)
    assert.deepEqual(
      Buffer.from(partsOf(changed).signature, 'base64url'),
      Buffer.from(partsOf(token).signature, 'base64url')
    )
    assert.isNull(verifyChatLink(KEY, changed, NOW))
  })

  test('T-SEC-048 a token verifies until the millisecond before its expiry; at its expiry and after, it has expired', ({
    assert,
  }) => {
    const token = openToken()
    assert.equal(
      verifyChatLink(KEY, token, new Date(EXPIRES.getTime() - 1))?.conversationId,
      CONVERSATION
    )
    assert.isNull(verifyChatLink(KEY, token, EXPIRES))
    assert.isNull(verifyChatLink(KEY, token, new Date(EXPIRES.getTime() + 1)))
    assert.isNull(verifyChatLink(KEY, token, new Date(EXPIRES.getTime() + 365 * 86_400_000)))
    // A token signed with an expiry already past never verifies.
    assert.isNull(verifyChatLink(KEY, signChatLink(KEY, CONVERSATION, NOW), NOW))
  })

  test('T-SEC-048 a token of the wrong shape, {name}, does not verify as an open token')
    .with([
      { name: 'empty', token: () => '' },
      {
        name: 'two parts',
        token: () => {
          const { first, signature } = partsOf(openToken())
          return `${first}.${signature}`
        },
      },
      { name: 'four parts', token: () => `${openToken()}.${EXP}` },
      {
        name: 'an ID that is not a UUID',
        token: () => signChatLink(KEY, 'not-a-conversation', EXPIRES),
      },
      { name: 'padded base64', token: () => `${openToken()}=` },
      { name: 'a signature one character short', token: () => openToken().slice(0, -1) },
      {
        // The key has signed it, so only the shape rule can refuse it.
        name: 'an expiry that is not digits',
        token: () => `${CONVERSATION}.17x4.${hmac(`chat-link:v1|open|${CONVERSATION}|17x4`)}`,
      },
      {
        // An Invalid Date gives the expiry `NaN`, which no clock passes: without the shape rule the
        // token would never expire.
        name: 'an expiry that is not a number, signed from an Invalid Date',
        token: () => signChatLink(KEY, CONVERSATION, new Date(Number.NaN)),
      },
      {
        name: 'an expiry of 12 digits',
        token: () => signChatLink(KEY, CONVERSATION, new Date(100_000_000_000 * 1000)),
      },
      { name: 'surrounding spaces', token: () => ` ${openToken()} ` },
      { name: 'a trailing newline', token: () => `${openToken()}\n` },
    ])
    .run(({ assert }, { token }) => {
      assert.isNull(verifyChatLink(KEY, token(), NOW))
    })

  test('T-SEC-048 the link expires 7 days after the email was claimed', ({ assert }) => {
    assert.equal(CHAT_LINK_DAYS, 7)
    const claimedAt = new Date('2026-12-20T10:15:30.123Z')
    assert.equal(chatLinkExpiry(claimedAt).toISOString(), '2026-12-27T10:15:30.123Z')
    const token = signChatLink(KEY, CONVERSATION, chatLinkExpiry(claimedAt))
    assert.equal(
      verifyChatLink(KEY, token, new Date('2026-12-27T10:15:29.999Z'))?.conversationId,
      CONVERSATION
    )
    assert.isNull(verifyChatLink(KEY, token, new Date('2026-12-27T10:15:30.000Z')))
  })
})

test.group('T-SEC-048 the signed stop link', () => {
  test('T-SEC-048 a customer stop token and a shop stop token verify to what they were signed for, the same every time', ({
    assert,
  }) => {
    assert.deepEqual(verifyStopLink(KEY, customerStopToken()), {
      side: 'customer',
      conversationId: CONVERSATION,
    })
    assert.deepEqual(verifyStopLink(KEY, shopStopToken()), { side: 'shop', shopId: SHOP })
    assert.equal(customerStopToken(), customerStopToken())
    assert.equal(shopStopToken(), shopStopToken())
    assert.equal(
      verifyStopLink(
        KEY,
        signStopLink(KEY, { side: 'customer', conversationId: OTHER_CONVERSATION })
      )?.side,
      'customer'
    )
    assert.notEqual(
      signStopLink(KEY, { side: 'customer', conversationId: OTHER_CONVERSATION }),
      customerStopToken()
    )
  })

  test('T-SEC-048 the token is the side, the ID and the HMAC-SHA-256 of the signed text, and holds no time', ({
    assert,
  }) => {
    const customer = customerStopToken()
    const shop = shopStopToken()
    assert.equal(customer, `c.${CONVERSATION}.${hmac(`chat-link:v1|stop|c|${CONVERSATION}`)}`)
    assert.equal(shop, `s.${SHOP}.${hmac(`chat-link:v1|stop|s|${SHOP}`)}`)
    assert.match(customer, /^c\.[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/)
    assert.match(shop, /^s\.[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/)
    assert.lengthOf(Buffer.from(partsOf(customer).signature, 'base64url'), 32)
    // One ID on both sides still gives two tokens: the side is signed.
    assert.notEqual(
      signStopLink(KEY, { side: 'customer', conversationId: SHOP }),
      signStopLink(KEY, { side: 'shop', shopId: SHOP })
    )
  })

  test('T-SEC-048 {name} does not verify as a stop token')
    .with([
      {
        name: 'another conversation with the same signature',
        token: () => `c.${OTHER_CONVERSATION}.${partsOf(customerStopToken()).signature}`,
      },
      {
        name: "a customer's token turned into a shop's",
        token: () => `s.${CONVERSATION}.${partsOf(customerStopToken()).signature}`,
      },
      {
        name: "a shop's token turned into a customer's",
        token: () => `c.${SHOP}.${partsOf(shopStopToken()).signature}`,
      },
      {
        name: "the signature of the shop's side for the same ID, on a customer's token",
        token: () => `c.${CONVERSATION}.${hmac(`chat-link:v1|stop|s|${CONVERSATION}`)}`,
      },
      {
        name: 'a changed first signature character',
        token: () => withSignatureCharacter(customerStopToken(), 0),
      },
      {
        name: 'a changed middle signature character',
        token: () => withSignatureCharacter(shopStopToken(), 20),
      },
      {
        name: 'a token signed with another key',
        token: () => signStopLink(OTHER_KEY, { side: 'shop', shopId: SHOP }),
      },
      {
        name: "a customer's upper-case ID that the key has signed",
        token: () =>
          signStopLink(KEY, { side: 'customer', conversationId: CONVERSATION.toUpperCase() }),
      },
      {
        name: "a shop's upper-case ID that the key has signed",
        token: () => signStopLink(KEY, { side: 'shop', shopId: SHOP.toUpperCase() }),
      },
      {
        name: 'a signature over the text without the version prefix',
        token: () => `c.${CONVERSATION}.${hmac(`stop|c|${CONVERSATION}`)}`,
      },
      {
        name: 'the signature of the open text for the same ID',
        token: () => `c.${CONVERSATION}.${hmac(`chat-link:v1|open|${CONVERSATION}|${EXP}`)}`,
      },
    ])
    .run(({ assert }, { token }) => {
      assert.isNull(verifyStopLink(KEY, token()))
    })

  test('T-SEC-048 a 43rd signature character whose spare bits differ decodes to the same bytes, and still does not verify as a stop token', ({
    assert,
  }) => {
    for (const token of [customerStopToken(), shopStopToken()]) {
      const changed = withSignatureCharacter(token, 42)
      assert.notEqual(changed, token)
      assert.deepEqual(
        Buffer.from(partsOf(changed).signature, 'base64url'),
        Buffer.from(partsOf(token).signature, 'base64url')
      )
      assert.isNull(verifyStopLink(KEY, changed))
    }
  })

  test('T-SEC-048 a token of the wrong shape, {name}, does not verify as a stop token')
    .with([
      { name: 'empty', token: () => '' },
      {
        // The key has signed it, so only the shape rule can refuse it.
        name: 'a side that is neither c nor s',
        token: () => `x.${CONVERSATION}.${hmac(`chat-link:v1|stop|x|${CONVERSATION}`)}`,
      },
      {
        name: 'an upper-case side',
        token: () => `C.${CONVERSATION}.${hmac(`chat-link:v1|stop|C|${CONVERSATION}`)}`,
      },
      {
        name: 'no side',
        token: () => `${CONVERSATION}.${partsOf(customerStopToken()).signature}`,
      },
      { name: 'four parts', token: () => `${customerStopToken()}.${EXP}` },
      {
        name: 'an ID that is not a UUID',
        token: () => signStopLink(KEY, { side: 'shop', shopId: 'not-a-shop' }),
      },
      { name: 'padded base64', token: () => `${shopStopToken()}=` },
      { name: 'a signature one character short', token: () => shopStopToken().slice(0, -1) },
      { name: 'surrounding spaces', token: () => ` ${customerStopToken()} ` },
      { name: 'a trailing newline', token: () => `${shopStopToken()}\n` },
    ])
    .run(({ assert }, { token }) => {
      assert.isNull(verifyStopLink(KEY, token()))
    })
})

test.group('T-SEC-048 one kind of link is never the other', () => {
  test('T-SEC-048 an open token is no stop token, and a stop token is no open token', ({
    assert,
  }) => {
    assert.isNull(verifyStopLink(KEY, openToken()))
    assert.isNull(verifyChatLink(KEY, customerStopToken(), NOW))
    assert.isNull(verifyChatLink(KEY, shopStopToken(), NOW))
    // Each still verifies as its own kind, so the refusals above are about the kind.
    assert.isNotNull(verifyChatLink(KEY, openToken(), NOW))
    assert.isNotNull(verifyStopLink(KEY, customerStopToken()))
    assert.isNotNull(verifyStopLink(KEY, shopStopToken()))
  })

  test('T-SEC-048 the signature of one kind, put in the shape of the other, verifies as neither', ({
    assert,
  }) => {
    const openSignature = partsOf(openToken()).signature
    const stopSignature = partsOf(customerStopToken()).signature
    assert.isNull(verifyStopLink(KEY, `c.${CONVERSATION}.${openSignature}`))
    assert.isNull(verifyChatLink(KEY, `${CONVERSATION}.${EXP}.${stopSignature}`, NOW))
  })

  test('T-SEC-048 a random key signs tokens that this key does not verify', ({ assert }) => {
    const stranger = randomBytes(32)
    assert.isNull(verifyChatLink(KEY, signChatLink(stranger, CONVERSATION, EXPIRES), NOW))
    assert.isNull(
      verifyStopLink(
        KEY,
        signStopLink(stranger, { side: 'customer', conversationId: CONVERSATION })
      )
    )
    assert.isNull(verifyStopLink(KEY, signStopLink(stranger, { side: 'shop', shopId: SHOP })))
  })
})
