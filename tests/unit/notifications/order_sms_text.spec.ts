import { test } from '@japa/runner'
import { shipmentTextOf } from '#modules/notifications/domain/order_text_rules'
import {
  deliveryFailedText,
  orderPlacedText,
  parcelShippedText,
} from '#modules/notifications/internal/order_sms_text'

/*
 * T-NOT-010, the words of the order texts (01 FR-NOT-004): the exact
 * sentences, only characters of the GSM-7 basic set, and at most 160 of them,
 * so that one text is billed as one message; and which steps of a parcel have
 * a text at all.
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

test.group('T-NOT-010 the words of the parcel texts', () => {
  const parcel = { number: 'DN-4K7Q2M9', codDueMinor: 360000 }

  test('T-NOT-010 the shipped text says the parcel is on its way, the cash and the link', ({
    assert,
  }) => {
    assert.equal(
      parcelShippedText(parcel, 'https://dripnepal.com'),
      'DripNepal: your parcel is on its way (order DN-4K7Q2M9). Keep Rs 3,600 ready in cash. Track it: https://dripnepal.com/track/DN-4K7Q2M9'
    )
  })

  test('T-NOT-010 with no cash due the shipped text leaves the cash sentence out', ({ assert }) => {
    assert.equal(
      parcelShippedText({ ...parcel, codDueMinor: null }, 'https://dripnepal.com'),
      'DripNepal: your parcel is on its way (order DN-4K7Q2M9). Track it: https://dripnepal.com/track/DN-4K7Q2M9'
    )
  })

  test('T-NOT-010 the failed delivery text says how to arrange another try', ({ assert }) => {
    assert.equal(
      deliveryFailedText(parcel, 'https://dripnepal.com'),
      'DripNepal: the courier could not deliver your parcel (order DN-4K7Q2M9). To arrange another try, open https://dripnepal.com/track/DN-4K7Q2M9'
    )
  })

  test('T-NOT-010 the longest {label} text is GSM-7 and at most 160 characters')
    .with([
      {
        label: 'shipped',
        text: parcelShippedText({ number: 'DN-ZZZZZZZ', codDueMinor: LONGEST_AMOUNT }, LONG_ORIGIN),
      },
      { label: 'failed delivery', text: deliveryFailedText({ number: 'DN-ZZZZZZZ' }, LONG_ORIGIN) },
    ])
    .run(({ assert }, { text }) => {
      assert.include(text, `${LONG_ORIGIN}/track/DN-ZZZZZZZ`)
      assert.isAtMost(text.length, 160)
      assert.deepEqual(
        [...text].filter((character) => !GSM7_BASIC.has(character)),
        []
      )
    })

  test('T-NOT-010 only the parcel leaving and a failed attempt have a text', ({ assert }) => {
    assert.equal(shipmentTextOf('shipped', false), 'shipment.shipped.sms')
    assert.equal(shipmentTextOf('picked_up', false), 'shipment.shipped.sms')
    assert.equal(shipmentTextOf('delivery_failed', false), 'shipment.delivery_failed.sms')
    // A corrected tracking number is not the parcel leaving again.
    assert.isNull(shipmentTextOf('shipped', true))
    for (const event of [
      'packed',
      'in_transit',
      'out_for_delivery',
      'delivered',
      'reattempt',
      'returning',
      'returned_to_origin',
      'booked',
      'cancelled',
    ]) {
      assert.isNull(shipmentTextOf(event, false), event)
    }
  })
})
