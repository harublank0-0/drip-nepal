import { test } from '@japa/runner'
import {
  assessCart,
  assessLine,
  emptyCartView,
  quantityCappedNotice,
  type LineFacts,
} from '#modules/cart/domain/cart_view'

/*
 * T-CART-002: the revalidation rules of the cart view (docs/06 §13.4 "Cart
 * notices"; 01 AC-FR-CART-002-1; 08 §11.3; R1-S part 4a), on plain line
 * facts. A line is worth its current unit price times its quantity; the
 * notices and the subtotals follow from the price now against the price
 * stored at add, the stock now, and whether the storefront still shows the
 * line. The same rules over the database, through `getCart`, are in
 * tests/functional/cart/cart.spec.ts.
 */

function line(overrides: Partial<LineFacts> = {}): LineFacts {
  return {
    id: 'line-1',
    shopId: 'shop-a',
    quantity: 2,
    storedUnitPriceMinor: 129900,
    unitPriceMinor: 129900,
    available: 5,
    unavailable: false,
    ...overrides,
  }
}

const kinds = (facts: LineFacts) => assessLine(facts).notices.map((notice) => notice.kind)

test.group('T-CART-002 the notice of one line', () => {
  test('T-CART-002 a line at its stored price with enough stock has no notice and is counted', ({
    assert,
  }) => {
    const assessed = assessLine(line())
    assert.deepEqual(assessed.notices, [])
    assert.isTrue(assessed.counted)
    assert.equal(assessed.lineTotalMinor, 259800)
  })

  test('T-CART-002 a price that went up or down gives price_changed with the stored price', ({
    assert,
  }) => {
    for (const now of [139900, 99900]) {
      const assessed = assessLine(line({ unitPriceMinor: now }))
      assert.deepEqual(assessed.notices, [
        {
          kind: 'price_changed',
          cartItemId: 'line-1',
          previousUnitPriceMinor: 129900,
          available: null,
        },
      ])
      // The line is worth the current price, and still counted.
      assert.equal(assessed.lineTotalMinor, now * 2)
      assert.isTrue(assessed.counted)
    }
  })

  test('T-CART-002 less stock than the quantity gives insufficient_stock with the available quantity, and the line is still counted', ({
    assert,
  }) => {
    const assessed = assessLine(line({ quantity: 4, available: 3 }))
    assert.deepEqual(assessed.notices, [
      {
        kind: 'insufficient_stock',
        cartItemId: 'line-1',
        previousUnitPriceMinor: null,
        available: 3,
      },
    ])
    assert.isTrue(assessed.counted)
  })

  test('T-CART-002 exactly the quantity in stock has no notice', ({ assert }) => {
    assert.deepEqual(kinds(line({ quantity: 3, available: 3 })), [])
  })

  test('T-CART-002 nothing available gives out_of_stock alone, never insufficient_stock, and the line is not counted', ({
    assert,
  }) => {
    const assessed = assessLine(line({ available: 0 }))
    assert.deepEqual(assessed.notices, [
      { kind: 'out_of_stock', cartItemId: 'line-1', previousUnitPriceMinor: null, available: null },
    ])
    assert.isFalse(assessed.counted)
    // It still shows what it would be worth.
    assert.equal(assessed.lineTotalMinor, 259800)
  })

  test('T-CART-002 an out-of-stock line whose price changed has both notices, the price first', ({
    assert,
  }) => {
    assert.deepEqual(kinds(line({ available: 0, unitPriceMinor: 100000 })), [
      'price_changed',
      'out_of_stock',
    ])
  })

  test('T-CART-002 an unavailable line has only the unavailable notice, whatever else changed, and is not counted', ({
    assert,
  }) => {
    const assessed = assessLine(
      line({ unavailable: true, available: 0, unitPriceMinor: 100000, quantity: 3 })
    )
    assert.deepEqual(assessed.notices, [
      { kind: 'unavailable', cartItemId: 'line-1', previousUnitPriceMinor: null, available: null },
    ])
    assert.isFalse(assessed.counted)
    const withStock = assessLine(line({ unavailable: true, available: 9 }))
    assert.deepEqual(
      withStock.notices.map((notice) => notice.kind),
      ['unavailable']
    )
  })

  test('T-CART-002 the capped notice of an add carries the line and no price or stock', ({
    assert,
  }) => {
    assert.deepEqual(quantityCappedNotice('line-9'), {
      kind: 'quantity_capped',
      cartItemId: 'line-9',
      previousUnitPriceMinor: null,
      available: null,
    })
  })
})

test.group('T-CART-002 the cart totals', () => {
  test('T-CART-002 an empty cart is version 0 with nothing in it', ({ assert }) => {
    assert.deepEqual(emptyCartView(), {
      version: 0,
      itemCount: 0,
      shops: [],
      itemsSubtotalMinor: 0,
      notices: [],
    })
    const empty = assessCart([])
    assert.equal(empty.itemCount, 0)
    assert.equal(empty.itemsSubtotalMinor, 0)
    assert.deepEqual(empty.notices, [])
  })

  test('T-CART-002 the subtotals leave out out-of-stock and unavailable lines, and the count keeps every unit', ({
    assert,
  }) => {
    const assessed = assessCart([
      line({
        id: 'ok-a',
        shopId: 'shop-a',
        quantity: 2,
        unitPriceMinor: 1000,
        storedUnitPriceMinor: 1000,
      }),
      line({
        id: 'low-a',
        shopId: 'shop-a',
        quantity: 3,
        available: 1,
        unitPriceMinor: 500,
        storedUnitPriceMinor: 500,
      }),
      line({
        id: 'sold-a',
        shopId: 'shop-a',
        quantity: 4,
        available: 0,
        unitPriceMinor: 700,
        storedUnitPriceMinor: 700,
      }),
      line({
        id: 'gone-b',
        shopId: 'shop-b',
        quantity: 1,
        unavailable: true,
        unitPriceMinor: 900,
        storedUnitPriceMinor: 900,
      }),
      line({
        id: 'ok-b',
        shopId: 'shop-b',
        quantity: 5,
        unitPriceMinor: 200,
        storedUnitPriceMinor: 200,
      }),
    ])
    // Shop A: 2 × 1000 and the insufficient line's 3 × 500 count, the sold-out 4 × 700 does not.
    assert.equal(assessed.shopSubtotalsMinor.get('shop-a'), 3500)
    // Shop B: the unavailable line does not count, 5 × 200 does.
    assert.equal(assessed.shopSubtotalsMinor.get('shop-b'), 1000)
    assert.equal(assessed.itemsSubtotalMinor, 4500)
    assert.equal(assessed.itemCount, 2 + 3 + 4 + 1 + 5)
    assert.deepEqual(
      assessed.lines.map((item) => item.lineTotalMinor),
      [2000, 1500, 2800, 900, 1000]
    )
    assert.deepEqual(
      assessed.notices.map((notice) => [notice.cartItemId, notice.kind]),
      [
        ['low-a', 'insufficient_stock'],
        ['sold-a', 'out_of_stock'],
        ['gone-b', 'unavailable'],
      ]
    )
  })

  test('T-CART-002 a shop whose lines are all left out still has a subtotal of 0', ({ assert }) => {
    const assessed = assessCart([line({ available: 0 })])
    assert.equal(assessed.shopSubtotalsMinor.get('shop-a'), 0)
    assert.equal(assessed.itemsSubtotalMinor, 0)
    assert.equal(assessed.itemCount, 2)
  })

  test('T-CART-002 the notices follow the line order, one line after the other', ({ assert }) => {
    const assessed = assessCart([
      line({ id: 'first', unitPriceMinor: 1, storedUnitPriceMinor: 2 }),
      line({ id: 'second', available: 0 }),
    ])
    assert.deepEqual(
      assessed.notices.map((notice) => [notice.cartItemId, notice.kind]),
      [
        ['first', 'price_changed'],
        ['second', 'out_of_stock'],
      ]
    )
  })
})
