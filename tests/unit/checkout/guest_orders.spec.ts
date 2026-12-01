import { test } from '@japa/runner'
import { GUEST_ORDERS_KEPT, withGuestOrder } from '#controllers/support/guest_orders'

/*
 * T-CHK-017 (the unit part): the list of guest orders a session keeps (docs/07
 * §3.2, §4.6; 06 §13.4; R1-S part 4g-i). `placeOrder` records the number of every
 * 201 it answers a guest, and the order-complete page lets the session read
 * only the numbers on the list. The pure rule is what the list holds after a
 * number is recorded: a stored value that is not an array of strings counts as
 * empty, a number already on the list moves to the end and is not repeated, and
 * only the newest `GUEST_ORDERS_KEPT` stay. The page over the database is in
 * tests/functional/checkout/checkout_complete_page.spec.ts.
 */

const numbers = (count: number) => Array.from({ length: count }, (_, n) => `DN-0000000${n + 1}`)

test.group('T-CHK-017 the guest orders of a session', () => {
  test('T-CHK-017 the list keeps five numbers', ({ assert }) => {
    assert.equal(GUEST_ORDERS_KEPT, 5)
  })

  test('T-CHK-017 a session with no list starts one', ({ assert }) => {
    assert.deepEqual(withGuestOrder(undefined, 'DN-ABCDEFG'), ['DN-ABCDEFG'])
    assert.deepEqual(withGuestOrder(null, 'DN-ABCDEFG'), ['DN-ABCDEFG'])
  })

  test('T-CHK-017 a stored value that is not an array of strings counts as empty: {label}')
    .with([
      { label: 'a string', stored: 'DN-ZZZZZZZ' },
      { label: 'a number', stored: 7 },
      { label: 'an object', stored: { 0: 'DN-ZZZZZZZ' } },
      { label: 'an array with a non-string', stored: ['DN-ZZZZZZZ', 3] },
      { label: 'an array with a null', stored: ['DN-ZZZZZZZ', null] },
      { label: 'an array of arrays', stored: [['DN-ZZZZZZZ']] },
    ])
    .run(({ assert }, { label, stored }) => {
      assert.deepEqual(withGuestOrder(stored, 'DN-ABCDEFG'), ['DN-ABCDEFG'], label)
    })

  test('T-CHK-017 a new number is added after the older ones', ({ assert }) => {
    assert.deepEqual(withGuestOrder(['DN-AAAAAAA'], 'DN-BBBBBBB'), ['DN-AAAAAAA', 'DN-BBBBBBB'])
  })

  test('T-CHK-017 a number already on the list moves to the end and is not repeated', ({
    assert,
  }) => {
    assert.deepEqual(withGuestOrder(['DN-AAAAAAA', 'DN-BBBBBBB', 'DN-CCCCCCC'], 'DN-AAAAAAA'), [
      'DN-BBBBBBB',
      'DN-CCCCCCC',
      'DN-AAAAAAA',
    ])
    assert.deepEqual(withGuestOrder(['DN-AAAAAAA'], 'DN-AAAAAAA'), ['DN-AAAAAAA'])
  })

  test('T-CHK-017 a sixth number drops the oldest', ({ assert }) => {
    const full = numbers(GUEST_ORDERS_KEPT)
    const next = withGuestOrder(full, 'DN-NEWNUMB')
    assert.lengthOf(next, GUEST_ORDERS_KEPT)
    assert.deepEqual(next, [...full.slice(1), 'DN-NEWNUMB'])
    assert.notInclude(next, full[0])
  })

  test('T-CHK-017 a number moved to the end of a full list drops nothing', ({ assert }) => {
    const full = numbers(GUEST_ORDERS_KEPT)
    assert.deepEqual(withGuestOrder(full, full[0]), [...full.slice(1), full[0]])
  })

  test('T-CHK-017 the list is a new array: the stored one is not changed', ({ assert }) => {
    const stored = ['DN-AAAAAAA']
    const next = withGuestOrder(stored, 'DN-BBBBBBB')
    assert.deepEqual(stored, ['DN-AAAAAAA'])
    assert.notStrictEqual(next, stored)
  })
})
