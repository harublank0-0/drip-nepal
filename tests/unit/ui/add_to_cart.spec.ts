import { test } from '@japa/runner'
import type { Selection } from '#shared/ui/variant_selection'
import {
  addResult,
  addToCartState,
  axisNameInSentence,
  firstUnchosenAxis,
  heldQuantity,
  soldOutAxisName,
  staleProduct,
  type AddAxis,
  type AddOutcome,
  type AddVariant,
} from '#shared/ui/add_to_cart'

/*
 * T-UI-015 (the unit part, add to cart): the product page's "Add to cart"
 * (docs/08 §11.2 "'Add to cart' before every axis is chosen", "Price and
 * stock after a selection", "Stale availability"; 01 AC-FR-SRCH-004-3; 02
 * AC-J02-04, AC-J02-05; R1-S part 4c): the button is `aria-disabled` until
 * every axis has a value, a press names the first axis without one and makes
 * no call, the quantity is 1 to min(10, available), a product without axes is
 * complete at once, an all-sold-out product has no button, and each answer of
 * `addCartItem` maps to its message. Colour by size: black M with 2 to sell,
 * black L sold out, white M with 15 (shown as 10).
 */
const axes: AddAxis[] = [
  {
    code: 'color',
    name: 'Colour',
    values: [
      { code: 'black', label: 'Black' },
      { code: 'white', label: 'White' },
    ],
  },
  {
    code: 'apparel_size',
    name: 'Size',
    values: [
      { code: 'm', label: 'M' },
      { code: 'l', label: 'L' },
    ],
  },
]
const variant = (id: string, color: string, size: string, availableCapped: number): AddVariant => ({
  id,
  option_values: { color, apparel_size: size },
  in_stock: availableCapped > 0,
  available_capped: availableCapped,
})
const variants = [
  variant('bm', 'black', 'm', 2),
  variant('bl', 'black', 'l', 0),
  variant('wm', 'white', 'm', 10),
]

test.group('T-UI-015 Add to cart before every axis is chosen', () => {
  test('T-UI-015 the button is incomplete until every axis has a value [AC-J02-04, AC-FR-SRCH-004-3]', ({
    assert,
  }) => {
    const selections: Selection[] = [{}, { color: 'black' }, { apparel_size: 'm' }]
    for (const selection of selections) {
      assert.equal(
        addToCartState(axes, variants, selection).kind,
        'incomplete',
        JSON.stringify(selection)
      )
    }
    const full = addToCartState(axes, variants, { color: 'black', apparel_size: 'm' })
    assert.equal(full.kind, 'ready')
  })

  test('T-UI-015 a press names the first axis without a value, in the order of the props', ({
    assert,
  }) => {
    const missing = (selection: Record<string, string>) => {
      const state = addToCartState(axes, variants, selection)
      return state.kind === 'incomplete' ? state.missing.code : null
    }
    assert.equal(missing({}), 'color')
    assert.equal(missing({ apparel_size: 'm' }), 'color')
    assert.equal(missing({ color: 'black' }), 'apparel_size')
    assert.equal(firstUnchosenAxis(axes, { color: 'black', apparel_size: 'm' }), null)
  })

  test('T-UI-015 the prompt names the axis in lower case: "Select a size"', ({ assert }) => {
    assert.equal(axisNameInSentence(axes[1]), 'size')
    assert.equal(axisNameInSentence(axes[0]), 'colour')
  })

  test('T-UI-015 a product without axes is complete at once, with its default variant', ({
    assert,
  }) => {
    const state = addToCartState([], [variant('only', 'x', 'y', 4)], {})
    assert.equal(state.kind, 'ready')
    if (state.kind === 'ready') {
      assert.equal(state.variant.id, 'only')
      assert.deepEqual(state.quantities, [1, 2, 3, 4])
    }
  })
})

test.group('T-UI-015 the quantity of Add to cart', () => {
  test('T-UI-015 the quantity is 1 to min(10, the chosen variant available) [AC-FR-SRCH-004-3]', ({
    assert,
  }) => {
    const bm = addToCartState(axes, variants, { color: 'black', apparel_size: 'm' })
    assert.deepEqual(bm.kind === 'ready' ? bm.quantities : null, [1, 2])
    const wm = addToCartState(axes, variants, { color: 'white', apparel_size: 'm' })
    assert.deepEqual(wm.kind === 'ready' ? wm.quantities : null, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })

  test('T-UI-015 the held quantity stays within what the chosen variant offers', ({ assert }) => {
    assert.equal(heldQuantity(5, [1, 2]), 2)
    assert.equal(heldQuantity(1, [1, 2]), 1)
    assert.equal(heldQuantity(0, [1, 2]), 1)
    assert.equal(heldQuantity(3, [1, 2, 3]), 3)
    assert.equal(heldQuantity(3, []), 1)
  })
})

test.group('T-UI-015 an all-sold-out product has no Add to cart button', () => {
  test('T-UI-015 every variant sold out replaces the button with "Sold out"', ({ assert }) => {
    const none = variants.map((item) => ({ ...item, in_stock: false, available_capped: 0 }))
    const selections: Selection[] = [{}, { color: 'black', apparel_size: 'm' }]
    for (const selection of selections) {
      assert.equal(addToCartState(axes, none, selection).kind, 'sold_out')
    }
    assert.equal(addToCartState([], [none[0]], {}).kind, 'sold_out')
  })

  test('T-UI-015 a choice made stale by a reload is sold out, though other variants have stock', ({
    assert,
  }) => {
    const selection = { color: 'black', apparel_size: 'l' }
    assert.equal(addToCartState(axes, variants, selection).kind, 'sold_out')
  })
})

test.group('T-UI-015 what addCartItem answered', () => {
  const ok = (itemCount: number, notices: { kind: string }[] = []): AddOutcome => ({
    ok: true,
    data: { data: { item_count: itemCount, notices } },
  })
  const failed = (status: number, code: string, errors?: { code: string }[]): AddOutcome => ({
    ok: false,
    problem: { status, code, errors },
  })

  test('T-UI-015 a 200 carries the cart count the header takes, not capped', ({ assert }) => {
    assert.deepEqual(addResult(ok(3)), { kind: 'added', count: 3, capped: false })
    assert.deepEqual(addResult(ok(5, [{ kind: 'price_changed' }])), {
      kind: 'added',
      count: 5,
      capped: false,
    })
  })

  test('T-UI-015 a 200 with a quantity_capped notice says so [AC-FR-CART-001-2]', ({ assert }) => {
    assert.deepEqual(addResult(ok(10, [{ kind: 'quantity_capped' }])), {
      kind: 'added',
      count: 10,
      capped: true,
    })
  })

  test('T-UI-015 {label} maps to {expected} [AC-J02-05]')
    .with([
      { label: 'a 409 OUT_OF_STOCK', outcome: failed(409, 'OUT_OF_STOCK'), expected: 'sold_out' },
      { label: 'a 404 NOT_FOUND', outcome: failed(404, 'NOT_FOUND'), expected: 'gone' },
      { label: 'a 429', outcome: failed(429, 'RATE_LIMITED'), expected: 'rate_limited' },
      { label: 'a 422', outcome: failed(422, 'VALIDATION_FAILED'), expected: 'failed' },
      {
        label: 'a 422 too_many, a cart of 50 lines',
        outcome: failed(422, 'VALIDATION_FAILED', [{ code: 'too_many' }]),
        expected: 'full',
      },
      { label: 'a 500', outcome: failed(500, 'INTERNAL'), expected: 'failed' },
      {
        label: 'a network failure',
        outcome: { ok: false, offline: true } as AddOutcome,
        expected: 'offline',
      },
    ])
    .run(({ assert }, { outcome, expected }) => {
      assert.equal(addResult(outcome).kind, expected)
    })

  test('T-UI-015 only a sold-out or a gone answer reloads the product props', ({ assert }) => {
    assert.isTrue(staleProduct(addResult(failed(409, 'OUT_OF_STOCK'))))
    assert.isTrue(staleProduct(addResult(failed(404, 'NOT_FOUND'))))
    for (const outcome of [
      ok(1),
      failed(429, 'RATE_LIMITED'),
      failed(500, 'INTERNAL'),
      failed(422, 'VALIDATION_FAILED', [{ code: 'too_many' }]),
    ]) {
      assert.isFalse(staleProduct(addResult(outcome)))
    }
  })

  test('T-UI-015 the sold-out message names the last axis, else the item', ({ assert }) => {
    assert.equal(soldOutAxisName(axes), 'size')
    assert.equal(soldOutAxisName([axes[0]]), 'colour')
    assert.isNull(soldOutAxisName([]))
  })
})
