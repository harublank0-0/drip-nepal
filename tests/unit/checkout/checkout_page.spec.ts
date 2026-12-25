import { test } from '@japa/runner'
import { hasBuyableLine } from '#controllers/support/checkout_page'
import { checkoutAccountJson } from '#transformers/checkout/checkout_account_transformer'

/*
 * T-CHK-018 (the unit part): what the checkout page `/checkout` asks of the cart
 * and of the account (docs/08 §2.2; 02 J-05 "Empty" row; 01 AC-FR-CHK-001-2;
 * R1-S part 4g-ii). A cart can be checked out when one of its lines can be
 * bought: a line shown as `out_of_stock` or `unavailable` cannot, a line that is
 * only `price_changed` or `insufficient_stock` can (the review step shows it
 * with its message). The page over the database is in
 * tests/functional/checkout/checkout_page.spec.ts.
 */
const line = (id: string) => ({ id })
const notice = (kind: string, cartItemId: string | null) => ({ kind, cartItemId })

test.group('T-CHK-018 the checkout page and the cart', () => {
  test('T-CHK-018 a cart with no lines has nothing to buy', ({ assert }) => {
    assert.isFalse(hasBuyableLine({ shops: [], notices: [] }))
    assert.isFalse(hasBuyableLine({ shops: [{ items: [] }], notices: [] }))
  })

  test('T-CHK-018 a line with no notice can be bought', ({ assert }) => {
    assert.isTrue(hasBuyableLine({ shops: [{ items: [line('a')] }], notices: [] }))
  })

  test('T-CHK-018 a cart whose every line is sold out or unavailable has nothing to buy', ({
    assert,
  }) => {
    assert.isFalse(
      hasBuyableLine({
        shops: [{ items: [line('a'), line('b')] }, { items: [line('c')] }],
        notices: [
          notice('out_of_stock', 'a'),
          notice('unavailable', 'b'),
          notice('out_of_stock', 'c'),
        ],
      })
    )
  })

  test('T-CHK-018 one buyable line, in any shop, is enough', ({ assert }) => {
    assert.isTrue(
      hasBuyableLine({
        shops: [{ items: [line('a')] }, { items: [line('b'), line('c')] }],
        notices: [notice('out_of_stock', 'a'), notice('unavailable', 'b')],
      })
    )
  })

  test('T-CHK-018 a line that only changed its price or is short of stock can still be bought', ({
    assert,
  }) => {
    assert.isTrue(
      hasBuyableLine({
        shops: [{ items: [line('a'), line('b')] }],
        notices: [notice('price_changed', 'a'), notice('insufficient_stock', 'b')],
      })
    )
  })

  test('T-CHK-018 information notices, and a notice of no line, make nothing unbuyable', ({
    assert,
  }) => {
    assert.isTrue(
      hasBuyableLine({
        shops: [{ items: [line('a')] }],
        notices: [
          notice('merge_capped', 'a'),
          notice('quantity_capped', 'a'),
          notice('merge_capped', null),
          notice('out_of_stock', 'some-other-line'),
        ],
      })
    )
  })
})

test.group('T-CHK-018 the account prop', () => {
  test('T-CHK-018 an active account with a number is verified and has a phone', ({ assert }) => {
    assert.deepEqual(
      checkoutAccountJson({ status: 'active', fullName: 'Sita Shrestha', phoneLast4: '4567' }),
      {
        email_verified: true,
        has_phone: true,
        full_name: 'Sita Shrestha',
        phone_last4: '4567',
      }
    )
  })

  test('T-CHK-018 a pending_verification account is not verified', ({ assert }) => {
    assert.deepEqual(
      checkoutAccountJson({
        status: 'pending_verification',
        fullName: 'Sita Shrestha',
        phoneLast4: '4567',
      }),
      {
        email_verified: false,
        has_phone: true,
        full_name: 'Sita Shrestha',
        phone_last4: '4567',
      }
    )
  })

  test('T-CHK-018 an account without a number has no phone, and the prop holds nothing else', ({
    assert,
  }) => {
    const prop = checkoutAccountJson({ status: 'active', fullName: null, phoneLast4: null })
    assert.deepEqual(prop, {
      email_verified: true,
      has_phone: false,
      full_name: null,
      phone_last4: null,
    })
  })
})
