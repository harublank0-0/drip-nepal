import { test } from '@japa/runner'
import {
  BLOCKING_KINDS,
  INFO_KINDS,
  blockingNotices,
  blocksCheckout,
  checkoutBlocked,
  displayGroups,
  flaggedLines,
  infoText,
  isInfoNotice,
  itemLabel,
  keepInfoNotices,
  lineActions,
  noticeKey,
  noticeText,
  quantityLocked,
  removableLines,
  removedRowOf,
  type Cart,
  type CartLine,
  type CartNotice,
  type CartNoticeKind,
  type InfoNotice,
} from '#shared/ui/cart_notices'
import { cartFailure, quantityOptions } from '#shared/ui/cart_writes'

/*
 * T-UI-016 (the unit part): the cart page's rules (docs/08 §11.3 "Notices and
 * actions", "Placement", "Checkout with flagged lines", "After each action";
 * 02 AC-J03-03 to AC-J03-05; R1-S part 4c): which notices block checkout and
 * so which lines are flagged, what each notice offers, which lines "Remove
 * unavailable items" removes, the quantity control's range, the notices the
 * page keeps until they are dismissed, where a removed line's row sits, and
 * what a failed write means. Two shops: the first with a price change, low
 * stock and a plain line, the second with a sold-out and an unavailable line.
 */
const npr = (amountMinor: number) => ({ amount_minor: amountMinor, currency: 'NPR' })

function line(id: string, overrides: Partial<CartLine> = {}): CartLine {
  return {
    id,
    variant_id: `variant-${id}`,
    product: { public_id: 'ABCD2345', title: `Tee ${id}`, href: `/p/tee-${id}` },
    options: [
      { name: 'Colour', label: 'Black' },
      { name: 'Size', label: 'M' },
    ],
    image: null,
    quantity: 2,
    unit_price: npr(129900),
    compare_at: null,
    line_total: npr(259800),
    available_capped: 10,
    ...overrides,
  }
}

function notice(
  kind: CartNoticeKind,
  cartItemId: string | null,
  extra: Partial<CartNotice> = {}
): CartNotice {
  return { kind, cart_item_id: cartItemId, previous_unit_price: null, available: null, ...extra }
}

const priced = (id: string) => notice('price_changed', id, { previous_unit_price: npr(150000) })
const low = (id: string, available: number | null = 2) =>
  notice('insufficient_stock', id, { available })

function cartOf(notices: CartNotice[]): Cart {
  return {
    version: 4,
    item_count: 9,
    shops: [
      {
        shop: { slug: 'alpha', name: 'Alpha' },
        items: [line('a'), line('b'), line('c')],
        items_subtotal: npr(1),
      },
      {
        shop: { slug: 'beta', name: 'Beta' },
        items: [line('d'), line('e')],
        items_subtotal: npr(2),
      },
    ],
    items_subtotal: npr(3),
    notices,
  }
}

test.group('T-UI-016 which notices flag a line and block checkout', () => {
  test('T-UI-016 {kind} blocks checkout: {blocks}')
    .with([
      { kind: 'price_changed', blocks: true },
      { kind: 'insufficient_stock', blocks: true },
      { kind: 'out_of_stock', blocks: true },
      { kind: 'unavailable', blocks: true },
      { kind: 'quantity_capped', blocks: false },
      { kind: 'merge_capped', blocks: false },
    ] as { kind: CartNoticeKind; blocks: boolean }[])
    .run(({ assert }, { kind, blocks }) => {
      assert.equal(blocksCheckout(kind), blocks)
      assert.equal(BLOCKING_KINDS.includes(kind), blocks)
      assert.equal(INFO_KINDS.includes(kind), !blocks)
      assert.equal(isInfoNotice(notice(kind, null)), !blocks)
    })

  test('T-UI-016 the flagged lines are those with a blocking notice, in cart order, each once', ({
    assert,
  }) => {
    const cart = cartOf([
      notice('unavailable', 'e'),
      priced('a'),
      low('a'),
      low('c', 1),
      // Information only: it flags nothing.
      notice('merge_capped', 'b'),
      notice('quantity_capped', 'd'),
    ])
    const flagged = flaggedLines(cart)
    assert.deepEqual(
      flagged.map((item) => [item.line.id, item.shop.slug, item.notices.map((n) => n.kind)]),
      [
        ['a', 'alpha', ['price_changed', 'insufficient_stock']],
        ['c', 'alpha', ['insufficient_stock']],
        ['e', 'beta', ['unavailable']],
      ]
    )
    assert.isTrue(checkoutBlocked(cart))
    // The summary counts lines, not notices: "3 items in your cart changed".
    assert.lengthOf(flagged, 3)
    assert.deepEqual(
      blockingNotices(cart, 'a').map((n) => n.kind),
      ['price_changed', 'insufficient_stock']
    )
    assert.deepEqual(blockingNotices(cart, 'b'), [])
  })

  test('T-UI-016 a cart with only information notices, or none, does not block checkout', ({
    assert,
  }) => {
    for (const notices of [[], [notice('merge_capped', 'a')], [notice('merge_capped', null)]]) {
      const cart = cartOf(notices)
      assert.deepEqual(flaggedLines(cart), [])
      assert.isFalse(checkoutBlocked(cart))
    }
  })
})

test.group('T-UI-016 what each notice offers', () => {
  const kinds = (notices: CartNotice[]) => lineActions(notices).map((action) => action.kind)

  test('T-UI-016 price_changed offers Accept new price and Remove', ({ assert }) => {
    assert.deepEqual(lineActions([priced('a')]), [{ kind: 'accept_price' }, { kind: 'remove' }])
  })

  test('T-UI-016 insufficient_stock offers Change quantity to what is left, and Remove', ({
    assert,
  }) => {
    assert.deepEqual(lineActions([low('a', 2)]), [
      { kind: 'change_quantity', quantity: 2 },
      { kind: 'remove' },
    ])
  })

  test('T-UI-016 out_of_stock and unavailable offer Remove only', ({ assert }) => {
    assert.deepEqual(lineActions([notice('out_of_stock', 'a')]), [{ kind: 'remove' }])
    assert.deepEqual(lineActions([notice('unavailable', 'a')]), [{ kind: 'remove' }])
  })

  test('T-UI-016 a price change with low stock offers both once, and one Remove', ({ assert }) => {
    assert.deepEqual(lineActions([priced('a'), low('a', 1)]), [
      { kind: 'accept_price' },
      { kind: 'change_quantity', quantity: 1 },
      { kind: 'remove' },
    ])
  })

  test('T-UI-016 a price change with a sold-out line offers Accept new price and Remove', ({
    assert,
  }) => {
    assert.deepEqual(kinds([priced('a'), notice('out_of_stock', 'a')]), ['accept_price', 'remove'])
  })

  test('T-UI-016 a line without a blocking notice offers nothing, and low stock without a count offers no quantity', ({
    assert,
  }) => {
    assert.deepEqual(lineActions([]), [])
    assert.deepEqual(lineActions([notice('merge_capped', 'a'), notice('quantity_capped', 'a')]), [])
    assert.deepEqual(kinds([low('a', null)]), ['remove'])
    assert.deepEqual(kinds([low('a', 0)]), ['remove'])
  })

  test('T-UI-016 a sold-out or unavailable line shows its quantity, the others offer it', ({
    assert,
  }) => {
    assert.isTrue(quantityLocked([notice('out_of_stock', 'a')]))
    assert.isTrue(quantityLocked([notice('unavailable', 'a')]))
    assert.isFalse(quantityLocked([priced('a'), low('a')]))
    assert.isFalse(quantityLocked([]))
  })

  test('T-UI-016 the text of a notice names the old and the new price, the stock left, or the state', ({
    assert,
  }) => {
    const priceLine = line('a', { unit_price: npr(165000) })
    assert.deepEqual(noticeText(priced('a'), priceLine), {
      id: 'price_changed',
      from: npr(150000),
      to: npr(165000),
    })
    assert.deepEqual(noticeText(low('a', 2), line('a')), { id: 'insufficient_stock', count: 2 })
    assert.deepEqual(noticeText(notice('out_of_stock', 'a'), line('a')), { id: 'out_of_stock' })
    assert.deepEqual(noticeText(notice('unavailable', 'a'), line('a')), { id: 'unavailable' })
    assert.isNull(noticeText(notice('merge_capped', 'a'), line('a')))
  })
})

test.group('T-UI-016 Remove unavailable items', () => {
  test('T-UI-016 it removes every out_of_stock and unavailable line, and no other', ({
    assert,
  }) => {
    const cart = cartOf([
      priced('a'),
      low('b'),
      notice('out_of_stock', 'c'),
      notice('unavailable', 'd'),
      // A price change with no stock is still a sold-out line.
      priced('e'),
      notice('out_of_stock', 'e'),
    ])
    assert.deepEqual(
      removableLines(cart).map((item) => item.id),
      ['c', 'd', 'e']
    )
  })

  test('T-UI-016 price_changed and insufficient_stock lines are never removed by it', ({
    assert,
  }) => {
    const cart = cartOf([priced('a'), low('b'), notice('merge_capped', 'c')])
    assert.deepEqual(removableLines(cart), [])
    assert.isTrue(checkoutBlocked(cart))
  })
})

test.group('T-UI-016 the quantity control', () => {
  test('T-UI-016 it offers 1 to min(10, what is available) [AC-FR-SRCH-004-3, AC-J03-05]')
    .with([
      { available: 4, current: null, expected: [1, 2, 3, 4] },
      { available: 1, current: null, expected: [1] },
      { available: 10, current: null, expected: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
      // `available_capped` never exceeds 10, but the rule holds if it did.
      { available: 25, current: null, expected: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
      { available: 0, current: null, expected: [] },
    ])
    .run(({ assert }, { available, current, expected }) => {
      assert.deepEqual(quantityOptions(available, current), expected)
    })

  test('T-UI-016 it always includes the line quantity, even above what is available')
    .with([
      { available: 4, current: 2, expected: [1, 2, 3, 4] },
      { available: 2, current: 5, expected: [1, 2, 5] },
      { available: 0, current: 3, expected: [3] },
      { available: 1, current: 1, expected: [1] },
      { available: 10, current: 10, expected: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
    ])
    .run(({ assert }, { available, current, expected }) => {
      assert.deepEqual(quantityOptions(available, current), expected)
    })

  test('T-UI-016 a current quantity outside 1 to 10 is not offered', ({ assert }) => {
    assert.deepEqual(quantityOptions(2, 11), [1, 2])
    assert.deepEqual(quantityOptions(2, 0), [1, 2])
    assert.deepEqual(quantityOptions(2, 1.5), [1, 2])
  })
})

test.group('T-UI-016 the notices kept until they are dismissed', () => {
  const merge = (id: string | null): InfoNotice => notice('merge_capped', id) as InfoNotice

  test('T-UI-016 a notice the server showed once is kept when a reload no longer sends it', ({
    assert,
  }) => {
    const cart = cartOf([])
    const held = keepInfoNotices([], [merge('a'), priced('b')], cart)
    assert.deepEqual(held, [merge('a')])
    assert.deepEqual(keepInfoNotices(held, [], cart), [merge('a')])
    assert.deepEqual(keepInfoNotices(held, [merge('a')], cart), [merge('a')], 'once, not twice')
  })

  test('T-UI-016 a notice of a line that has left the cart is dropped, one with no line stays', ({
    assert,
  }) => {
    const cart = cartOf([])
    const held = [merge('a'), merge('gone'), merge(null)]
    assert.deepEqual(keepInfoNotices(held, [], cart), [merge('a'), merge(null)])
  })

  test('T-UI-016 each notice has its own key, so dismissing one keeps the others', ({ assert }) => {
    assert.notEqual(noticeKey(merge('a')), noticeKey(merge('b')))
    assert.notEqual(noticeKey(merge('a')), noticeKey(notice('quantity_capped', 'a')))
    assert.notEqual(noticeKey(merge(null)), noticeKey(merge('a')))
  })

  test('T-UI-016 an information notice names its line, or says that guest lines were dropped', ({
    assert,
  }) => {
    const cart = cartOf([])
    assert.deepEqual(infoText(merge('a'), cart), { id: 'merge_capped', item: 'Tee a, Black, M' })
    assert.deepEqual(infoText(notice('quantity_capped', 'd') as InfoNotice, cart), {
      id: 'quantity_capped',
      item: 'Tee d, Black, M',
    })
    assert.deepEqual(infoText(merge(null), cart), { id: 'merge_dropped' })
    assert.isNull(infoText(merge('gone'), cart))
  })
})

test.group('T-UI-016 a removed line keeps an Undo row where it was', () => {
  const rowsOf = (entries: ReturnType<typeof displayGroups>[number]['entries']) =>
    entries.map((entry) => (entry.type === 'line' ? entry.line.id : `removed:${entry.row.lineId}`))

  test('T-UI-016 the row labels the item as "title, options" and keeps the variant and quantity', ({
    assert,
  }) => {
    const gone = line('b', { quantity: 3 })
    assert.equal(itemLabel(gone), 'Tee b, Black, M')
    assert.deepEqual(removedRowOf(gone, { slug: 'alpha', name: 'Alpha' }, 1), {
      lineId: 'b',
      variantId: 'variant-b',
      quantity: 3,
      item: 'Tee b, Black, M',
      shop: { slug: 'alpha', name: 'Alpha' },
      index: 1,
    })
  })

  test('T-UI-016 the row takes the place of its line while the server still sends the line', ({
    assert,
  }) => {
    const cart = cartOf([])
    const shop = { slug: 'alpha', name: 'Alpha' }
    const groups = displayGroups(cart.shops, [removedRowOf(cart.shops[0].items[1], shop, 1)])
    assert.deepEqual(rowsOf(groups[0].entries), ['a', 'removed:b', 'c'])
    assert.deepEqual(rowsOf(groups[1].entries), ['d', 'e'])
  })

  test('T-UI-016 the row stays in its place once the server stops sending the line', ({
    assert,
  }) => {
    const cart = cartOf([])
    const shop = { slug: 'alpha', name: 'Alpha' }
    const row = removedRowOf(cart.shops[0].items[1], shop, 1)
    cart.shops[0].items = [cart.shops[0].items[0], cart.shops[0].items[2]]
    const groups = displayGroups(cart.shops, [row])
    assert.deepEqual(rowsOf(groups[0].entries), ['a', 'removed:b', 'c'])
  })

  test('T-UI-016 rows of the first, the last and several lines sit in order', ({ assert }) => {
    const cart = cartOf([])
    const shop = { slug: 'alpha', name: 'Alpha' }
    const [a, b, c] = cart.shops[0].items
    const first = displayGroups(cart.shops, [removedRowOf(a, shop, 0)])
    assert.deepEqual(rowsOf(first[0].entries), ['removed:a', 'b', 'c'])
    const last = displayGroups(cart.shops, [removedRowOf(c, shop, 2)])
    assert.deepEqual(rowsOf(last[0].entries), ['a', 'b', 'removed:c'])
    // Two lines removed one after the other from the same place: both rows, in removal order.
    const both = displayGroups(cart.shops, [removedRowOf(b, shop, 1), removedRowOf(c, shop, 1)])
    assert.deepEqual(rowsOf(both[0].entries), ['a', 'removed:b', 'removed:c'])
  })

  test('T-UI-016 a shop whose last line was removed keeps its group, with the row and no subtotal', ({
    assert,
  }) => {
    const cart = cartOf([])
    const beta = { slug: 'beta', name: 'Beta' }
    const rows = cart.shops[1].items.map((item, index) => removedRowOf(item, beta, index))
    // Before the reload the group is still sent; after it the group is gone.
    const before = displayGroups(cart.shops, rows)
    assert.deepEqual(rowsOf(before[1].entries), ['removed:d', 'removed:e'])
    assert.isNull(before[1].subtotal)
    const after = displayGroups([cart.shops[0]], rows)
    assert.deepEqual(
      after.map((group) => group.shop.slug),
      ['alpha', 'beta']
    )
    assert.deepEqual(rowsOf(after[1].entries), ['removed:d', 'removed:e'])
    assert.isNull(after[1].subtotal)
    // The shop with lines left keeps the server's subtotal.
    assert.deepEqual(after[0].subtotal, npr(1))
  })

  test('T-UI-016 without removed rows the groups are the server groups, subtotals included', ({
    assert,
  }) => {
    const cart = cartOf([])
    const groups = displayGroups(cart.shops, [])
    assert.deepEqual(
      groups.map((group) => [group.shop.slug, rowsOf(group.entries), group.subtotal]),
      [
        ['alpha', ['a', 'b', 'c'], npr(1)],
        ['beta', ['d', 'e'], npr(2)],
      ]
    )
  })
})

test.group('T-UI-016 what a failed cart write means', () => {
  const problem = (status: number, code: string) => ({ problem: { status, code } })

  test('T-UI-016 {label} is {expected}')
    .with([
      { label: 'a 404 NOT_FOUND', outcome: problem(404, 'NOT_FOUND'), expected: 'gone' },
      { label: 'any 404', outcome: problem(404, 'WHATEVER'), expected: 'gone' },
      { label: 'a 409 OUT_OF_STOCK', outcome: problem(409, 'OUT_OF_STOCK'), expected: 'sold_out' },
      { label: 'a 429', outcome: problem(429, 'RATE_LIMITED'), expected: 'rate_limited' },
      { label: 'a 422', outcome: problem(422, 'VALIDATION_FAILED'), expected: 'failed' },
      { label: 'a 500', outcome: problem(500, 'INTERNAL'), expected: 'failed' },
      { label: 'a network failure', outcome: { offline: true as const }, expected: 'offline' },
    ])
    .run(({ assert }, { outcome, expected }) => {
      assert.equal(cartFailure(outcome), expected)
    })
})
