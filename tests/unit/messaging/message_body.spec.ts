import { test } from '@japa/runner'
import {
  MESSAGE_BODY_MAX,
  normaliseMessageBody,
  readMessageBody,
} from '#modules/messaging/domain/message_body'

/*
 * T-SHOP-016, the text of a chat message (docs/06 §13.8 "Text"; 04a §14.5,
 * `conversation_messages_message_check`): trimmed and NFC-normalised, then 1 to
 * 2,000 characters counted in code points as PostgreSQL's `char_length` counts
 * them, and no NUL. The HTTP cases, with the 422 on `body`, are in
 * tests/functional/messaging/start_and_send.spec.ts.
 */

test.group('T-SHOP-016 normaliseMessageBody', () => {
  test('T-SHOP-016 the limit is 2,000', ({ assert }) => {
    assert.equal(MESSAGE_BODY_MAX, 2000)
  })

  test('T-SHOP-016 a text is trimmed, and its inner lines and spaces are kept', ({ assert }) => {
    assert.equal(normaliseMessageBody('  Is M true to size?  '), 'Is M true to size?')
    assert.equal(
      normaliseMessageBody('\n\tTwo\n\nlines  and spaces \r\n'),
      'Two\n\nlines  and spaces'
    )
  })

  test('T-SHOP-016 a decomposed é is composed', ({ assert }) => {
    const decomposed = 'café'
    assert.equal(decomposed.length, 5)
    const composed = normaliseMessageBody(decomposed)
    assert.equal(composed, 'café')
    assert.equal(composed?.length, 4)
  })

  test('T-SHOP-016 an empty text, or one of spaces, is refused', ({ assert }) => {
    for (const raw of ['', ' ', ' \n\t   ']) {
      assert.isNull(normaliseMessageBody(raw), JSON.stringify(raw))
      assert.deepEqual(readMessageBody(raw), { fault: 'empty' })
    }
  })

  test('T-SHOP-016 2,000 characters are accepted and 2,001 are refused', ({ assert }) => {
    assert.equal(normaliseMessageBody('a'.repeat(2000)), 'a'.repeat(2000))
    assert.isNull(normaliseMessageBody('a'.repeat(2001)))
    assert.deepEqual(readMessageBody('a'.repeat(2001)), { fault: 'too_long' })
  })

  test('T-SHOP-016 the length is counted after trimming', ({ assert }) => {
    assert.equal(normaliseMessageBody(` ${'a'.repeat(2000)} `), 'a'.repeat(2000))
  })

  test('T-SHOP-016 characters are code points, not UTF-16 units', ({ assert }) => {
    // Each of these takes two UTF-16 units and one code point, as PostgreSQL counts it.
    const wave = '\u{1F44B}'
    assert.equal(wave.length, 2)
    assert.equal(normaliseMessageBody(wave.repeat(2000)), wave.repeat(2000))
    assert.isNull(normaliseMessageBody(wave.repeat(2001)))
    // A text of more than 4,000 units is too long without counting.
    assert.deepEqual(readMessageBody('a'.repeat(4001)), { fault: 'too_long' })
  })

  test('T-SHOP-016 the length is counted after the normalising, which can lengthen a text', ({
    assert,
  }) => {
    // U+0958 is a composition exclusion: NFC makes it two code points.
    const qa = 'क़'
    assert.equal(qa.normalize('NFC').length, 2)
    assert.equal(normaliseMessageBody(qa.repeat(1000))?.length, 2000)
    assert.isNull(normaliseMessageBody(qa.repeat(1001)))
  })

  test('T-SHOP-016 a NUL is refused wherever it is', ({ assert }) => {
    for (const raw of ['a\u0000b', '\u0000', 'tail\u0000']) {
      assert.isNull(normaliseMessageBody(raw), JSON.stringify(raw))
      assert.deepEqual(readMessageBody(raw), { fault: 'nul' })
    }
  })
})
