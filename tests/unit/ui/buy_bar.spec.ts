import { test } from '@japa/runner'
import type { AddAxis, AddToCartState } from '#shared/ui/add_to_cart'
import { LOW_STOCK, stickyBar, stockLevel } from '#shared/ui/buy_bar'

/*
 * T-UI-054 (the buy area of the product page; docs/08 §6.2, §11.2): the
 * stock line says "Only N left" at LOW_STOCK or fewer available, "In stock"
 * above it, and nothing for no choice or a sold-out variant; the phone's
 * sticky bar is hidden for a sold-out product, until the browser has said
 * whether the page's own button is in view, and while it is in view, shows
 * "Select a size" (naming the first axis without a value) before every axis
 * is chosen and the add button after, so two buttons are never visible at once.
 */
const size: AddAxis = { code: 'apparel_size', name: 'Size', values: [] } as unknown as AddAxis
const ready = {
  kind: 'ready',
  variant: { id: 'v1' },
  quantities: [1, 2],
} as unknown as AddToCartState
const incomplete: AddToCartState = { kind: 'incomplete', missing: size }
const soldOut: AddToCartState = { kind: 'sold_out' }

test('T-UI-054 stock: low at LOW_STOCK or fewer, in stock above, nothing without a variant', ({
  assert,
}) => {
  assert.isNull(stockLevel(null))
  assert.isNull(stockLevel({ in_stock: false, available_capped: 0 }))
  assert.equal(stockLevel({ in_stock: true, available_capped: 1 }), 'low')
  assert.equal(stockLevel({ in_stock: true, available_capped: LOW_STOCK }), 'low')
  assert.equal(stockLevel({ in_stock: true, available_capped: LOW_STOCK + 1 }), 'in_stock')
  assert.equal(stockLevel({ in_stock: true, available_capped: 10 }), 'in_stock')
})

test('T-UI-054 the sticky bar is hidden for a sold-out product and while the button is in view or unknown', ({
  assert,
}) => {
  for (const visible of [true, false, null]) {
    assert.deepEqual(stickyBar(soldOut, visible), { kind: 'hidden' }, `sold out, ${visible}`)
  }
  for (const state of [incomplete, ready]) {
    assert.deepEqual(stickyBar(state, true), { kind: 'hidden' })
    assert.deepEqual(stickyBar(state, null), { kind: 'hidden' })
  }
})

test('T-UI-054 out of view, the bar names the first axis to choose, then adds', ({ assert }) => {
  assert.deepEqual(stickyBar(incomplete, false), { kind: 'select', axis: size })
  assert.deepEqual(stickyBar(ready, false), { kind: 'add' })
})
