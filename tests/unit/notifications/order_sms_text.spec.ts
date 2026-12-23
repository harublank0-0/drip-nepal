import { test } from '@japa/runner'
import { orderPlacedText } from '#modules/notifications/internal/order_sms_text'

/*
 * T-NOT-010, the words of the "order placed" text (01 FR-NOT-004): the exact
 * sentence, only characters of the GSM-7 basic set, and at most 160 of them,
 * so that one text is billed as one message.
 */

// The GSM 03.38 basic character set; an extension character (such as `€` or `[`) is left out.
const GSM7_BASIC = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?' +
    '¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà'
)

// The longest amount a cash order can have: the top of `cod_max_order_value_minor`, with paisa.
const LONGEST_AMOUNT = 2_499_999
// An origin of 40 characters.
const LONG_ORIGIN = `https://${'a'.repeat(28)}.com`

test.group('T-NOT-010 the words of the order text', () => {
  test('T-NOT-010 the text says the number, the cash to pay and the tracking link', ({
    assert,
  }) => {
    const text = orderPlacedText(
      { number: 'DN-4K7Q2M9', grandTotalMinor: 360000 },
      'https://dripnepal.com'
    )
    assert.equal(
      text,
      'DripNepal: we got your order DN-4K7Q2M9. Pay Rs 3,600 in cash on delivery. Track it: https://dripnepal.com/track/DN-4K7Q2M9'
    )
  })

  test('T-NOT-010 the longest text is GSM-7 and at most 160 characters', ({ assert }) => {
    assert.lengthOf(LONG_ORIGIN, 40)
    const text = orderPlacedText(
      { number: 'DN-ZZZZZZZ', grandTotalMinor: LONGEST_AMOUNT },
      LONG_ORIGIN
    )
    assert.include(text, 'Rs 24,999.99')
    assert.isAtMost(text.length, 160)
    assert.deepEqual(
      [...text].filter((character) => !GSM7_BASIC.has(character)),
      []
    )
  })
})
