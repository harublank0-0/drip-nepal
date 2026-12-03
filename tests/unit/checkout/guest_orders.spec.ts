import { test } from '@japa/runner'
import type { HttpContext } from '@adonisjs/core/http'
import {
  GUEST_ORDERS_KEPT,
  guestMayRead,
  guestOrderNumbers,
  rememberGuestOrder,
  rememberTrackedOrder,
  trackedMayRead,
  withGuestOrder,
} from '#controllers/support/guest_orders'
import { SESSION_KEYS } from '#controllers/support/session'

/*
 * T-CHK-017 (the unit part): the list of guest orders a session keeps (docs/07
 * §3.2, §4.6; 06 §13.4; R1-S part 4g-i). `placeOrder` records the number of every
 * 201 it answers a guest, and the order-complete page lets the session read
 * only the numbers on the list. The pure rule is what the list holds after a
 * number is recorded: a stored value that is not an array of strings counts as
 * empty, a number already on the list moves to the end and is not repeated, and
 * only the newest `GUEST_ORDERS_KEPT` stay. The page over the database is in
 * tests/functional/checkout/checkout_complete_page.spec.ts.
 *
 * T-ORD-013 (the unit part; T-SEC-002, the guest tracking case): the orders a
 * session looked up (R1-S part 5a). `lookupOrder` records a hit under
 * `tracked_orders` (`rememberTrackedOrder`), never under `guest_orders`, the list
 * of the orders the session placed; `trackedMayRead` reads `tracked_orders`
 * only. The same list rules hold: the newest `GUEST_ORDERS_KEPT`, and a stored
 * value that is not an array of strings counts as empty. Looked-up numbers
 * never push a placed order off its list. The pages over the database are in
 * tests/functional/orders/order_lookup.spec.ts and
 * tests/functional/orders/track_page.spec.ts.
 */

const numbers = (count: number) => Array.from({ length: count }, (_, n) => `DN-0000000${n + 1}`)

// Stored values that are not an array of strings, which count as an empty list.
const NOT_LISTS: { label: string; stored: unknown }[] = [
  { label: 'a string', stored: 'DN-ZZZZZZZ' },
  { label: 'a number', stored: 7 },
  { label: 'an object', stored: { 0: 'DN-ZZZZZZZ' } },
  { label: 'an array with a non-string', stored: ['DN-ZZZZZZZ', 3] },
  { label: 'an array with a null', stored: ['DN-ZZZZZZZ', null] },
  { label: 'an array of arrays', stored: [['DN-ZZZZZZZ']] },
]

// A request context with only the session the helpers read and write, and the store behind it.
function sessionOf(stored: Record<string, unknown> = {}) {
  const store = new Map<string, unknown>(Object.entries(stored))
  const ctx = {
    session: {
      get: (key: string) => store.get(key),
      put: (key: string, value: unknown) => {
        store.set(key, value)
      },
    },
  } as unknown as HttpContext
  return { ctx, store }
}

test.group('T-CHK-017 the guest orders of a session', () => {
  test('T-CHK-017 the list keeps five numbers', ({ assert }) => {
    assert.equal(GUEST_ORDERS_KEPT, 5)
  })

  test('T-CHK-017 a session with no list starts one', ({ assert }) => {
    assert.deepEqual(withGuestOrder(undefined, 'DN-ABCDEFG'), ['DN-ABCDEFG'])
    assert.deepEqual(withGuestOrder(null, 'DN-ABCDEFG'), ['DN-ABCDEFG'])
  })

  test('T-CHK-017 a stored value that is not an array of strings counts as empty: {label}')
    .with(NOT_LISTS)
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

test.group('T-ORD-013 the orders a session looked up', () => {
  test('T-ORD-013 a lookup is kept under tracked_orders and read there only: it is not a placed order [T-SEC-002]', ({
    assert,
  }) => {
    assert.equal(SESSION_KEYS.trackedOrders, 'tracked_orders')
    const { ctx, store } = sessionOf()
    rememberTrackedOrder(ctx, 'DN-AAAAAAA')
    assert.deepEqual(store.get(SESSION_KEYS.trackedOrders), ['DN-AAAAAAA'])
    assert.isFalse(store.has(SESSION_KEYS.guestOrders))
    assert.isTrue(trackedMayRead(ctx, 'DN-AAAAAAA'))
    assert.isFalse(guestMayRead(ctx, 'DN-AAAAAAA'))
    assert.deepEqual(guestOrderNumbers(ctx), [])
    assert.isFalse(trackedMayRead(ctx, 'DN-BBBBBBB'))
  })

  test('T-ORD-013 a placed order is not a looked-up one: rememberGuestOrder writes guest_orders only', ({
    assert,
  }) => {
    const { ctx, store } = sessionOf()
    rememberGuestOrder(ctx, 'DN-AAAAAAA')
    assert.deepEqual(store.get(SESSION_KEYS.guestOrders), ['DN-AAAAAAA'])
    assert.isFalse(store.has(SESSION_KEYS.trackedOrders))
    assert.isTrue(guestMayRead(ctx, 'DN-AAAAAAA'))
    assert.isFalse(trackedMayRead(ctx, 'DN-AAAAAAA'))
  })

  test('T-ORD-013 the looked-up list keeps the newest five: a sixth drops the oldest, and a number looked up again moves to the end', ({
    assert,
  }) => {
    const { ctx, store } = sessionOf()
    const six = numbers(GUEST_ORDERS_KEPT + 1)
    for (const number of six) rememberTrackedOrder(ctx, number)
    assert.deepEqual(store.get(SESSION_KEYS.trackedOrders), six.slice(1))
    assert.isFalse(trackedMayRead(ctx, six[0]))
    for (const number of six.slice(1)) assert.isTrue(trackedMayRead(ctx, number), number)

    rememberTrackedOrder(ctx, six[1])
    assert.deepEqual(store.get(SESSION_KEYS.trackedOrders), [...six.slice(2), six[1]])
  })

  test('T-ORD-013 five lookups never push a placed order off its list [T-SEC-002]', ({
    assert,
  }) => {
    const { ctx } = sessionOf()
    rememberGuestOrder(ctx, 'DN-PLACEDX')
    for (const number of numbers(GUEST_ORDERS_KEPT)) rememberTrackedOrder(ctx, number)
    assert.isTrue(guestMayRead(ctx, 'DN-PLACEDX'))
    assert.deepEqual(guestOrderNumbers(ctx), ['DN-PLACEDX'])
  })

  test(
    'T-ORD-013 a stored looked-up value that is not an array of strings counts as empty: {label}'
  )
    .with(NOT_LISTS)
    .run(({ assert }, { label, stored }) => {
      const { ctx, store } = sessionOf({ [SESSION_KEYS.trackedOrders]: stored })
      assert.isFalse(trackedMayRead(ctx, 'DN-ZZZZZZZ'), label)
      rememberTrackedOrder(ctx, 'DN-ABCDEFG')
      assert.deepEqual(store.get(SESSION_KEYS.trackedOrders), ['DN-ABCDEFG'], label)
    })
})
