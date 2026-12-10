import { test } from '@japa/runner'
import {
  BLOCKING_KINDS,
  INFO_KINDS,
  blockingNotices,
  blocksCheckout,
  cartLines,
  checkoutBlocked,
  displayGroups,
  flaggedLines,
  infoText,
  isInfoNotice,
  itemLabel,
  keepInfoNotices,
  lineActions,
  neighboursOf,
  noticeKey,
  noticeText,
  priorityPhotoLine,
  quantityLocked,
  removableLines,
  removedRowOf,
  withoutRow,
  type Cart,
  type CartLine,
  type CartNotice,
  type CartNoticeKind,
  type InfoNotice,
  type RemovedRow,
} from '#shared/ui/cart_notices'
import { cartFailure, cartPropsToReload, quantityOptions, writeGate } from '#shared/ui/cart_writes'

/*
 * T-UI-016 (the unit part): the cart page's rules (docs/08 §11.3 "Notices and
 * actions", "Placement", "Checkout with flagged lines", "After each action";
 * 02 AC-J03-03 to AC-J03-05; R1-S part 4c): which notices block checkout and
 * so which lines are flagged, what each notice offers, which lines "Remove
 * unavailable items" removes, the quantity control's range, the notices the
 * page keeps until they are dismissed, where a removed line's row sits, and
 * what a failed write means. Two shops: the first with a price change, low
 * stock and a plain line, the second with a sold-out and an unavailable line.
 * T-UI-052 (its unit part): the one line photo that loads eagerly at high
 * priority, the cart page's LCP element (docs/08 §10.4).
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

  test('T-UI-016 a quantity_capped notice of a write is kept for a line only its answer has, and shown once the page has it', ({
    assert,
  }) => {
    const cart = cartOf([])
    const capped = notice('quantity_capped', 'new') as InfoNotice
    // The answer of an Undo holds the restored line; the page does not yet.
    const answer = { shops: [{ items: [{ id: 'new' }] }] }
    const held = keepInfoNotices([], [capped], answer)
    assert.deepEqual(held, [capped])
    assert.deepEqual(keepInfoNotices([], [capped], cart), [])
    // Once the reload brings the line, the page keeps it.
    const reloaded: Cart = { ...cart, shops: [{ ...cart.shops[0], items: [line('new')] }] }
    assert.deepEqual(keepInfoNotices(held, reloaded.notices, reloaded), [capped])
    assert.deepEqual(infoText(capped, reloaded), {
      id: 'quantity_capped',
      item: 'Tee new, Black, M',
    })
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
  type Entries = ReturnType<typeof displayGroups>[number]['entries']
  const rowsOf = (entries: Entries) =>
    entries.map((entry) => (entry.type === 'line' ? entry.line.id : `removed:${entry.row.lineId}`))

  /*
   * Removes `ids` one after the other as the page does: each row is anchored to
   * what the page lists around its line at that moment, rows of the earlier
   * removals included.
   */
  function removeInOrder(cart: Cart, ids: string[]) {
    const rows: RemovedRow[] = []
    for (const id of ids) {
      const found = cartLines(cart).find((candidate) => candidate.id === id)!
      const placed = neighboursOf(displayGroups(cart.shops, rows), id)!
      rows.push(removedRowOf(found, placed.shop, placed.before, placed.after))
    }
    return rows
  }

  // What the server sends once the reload has finished: the cart without the lines that went.
  const withoutLines = (cart: Cart, gone: string[]): Cart => ({
    ...cart,
    shops: cart.shops
      .map((group) => ({ ...group, items: group.items.filter((item) => !gone.includes(item.id)) }))
      .filter((group) => group.items.length > 0),
  })

  // The entries of one shop, before and after the reload: the same either way.
  function placesOf(cart: Cart, ids: string[], slug: string) {
    const rows = removeInOrder(cart, ids)
    const before = displayGroups(cart.shops, rows).find((group) => group.shop.slug === slug)!
    const after = displayGroups(withoutLines(cart, ids).shops, rows).find(
      (group) => group.shop.slug === slug
    )!
    return { before, after }
  }

  test('T-UI-016 the row labels the item as "title, options" and keeps the variant, quantity and neighbours', ({
    assert,
  }) => {
    const gone = line('b', { quantity: 3 })
    assert.equal(itemLabel(gone), 'Tee b, Black, M')
    assert.deepEqual(removedRowOf(gone, { slug: 'alpha', name: 'Alpha' }, 'c', 'a'), {
      lineId: 'b',
      variantId: 'variant-b',
      quantity: 3,
      item: 'Tee b, Black, M',
      shop: { slug: 'alpha', name: 'Alpha' },
      before: 'c',
      after: 'a',
    })
  })

  test('T-UI-016 a line has the entries around it as neighbours, null at either end', ({
    assert,
  }) => {
    const cart = cartOf([])
    const groups = displayGroups(cart.shops, [])
    const slug = (id: string) => neighboursOf(groups, id)?.shop.slug
    assert.deepEqual(neighboursOf(groups, 'a'), {
      shop: { slug: 'alpha', name: 'Alpha' },
      before: 'b',
      after: null,
    })
    assert.deepEqual(neighboursOf(groups, 'b')?.before, 'c')
    assert.deepEqual(neighboursOf(groups, 'b')?.after, 'a')
    assert.deepEqual(neighboursOf(groups, 'c')?.before, null)
    assert.equal(slug('d'), 'beta')
    assert.isNull(neighboursOf(groups, 'nope'))
    // A row counts as a neighbour, under the id of the line it replaced.
    const rows = removeInOrder(cart, ['b'])
    const next = displayGroups(cart.shops, rows)
    assert.deepEqual(neighboursOf(next, 'a')?.before, 'b')
    assert.deepEqual(neighboursOf(next, 'c')?.after, 'b')
  })

  test('T-UI-016 the row takes the place of its line while the server still sends the line, and keeps it after', ({
    assert,
  }) => {
    const cart = cartOf([])
    const { before, after } = placesOf(cart, ['b'], 'alpha')
    assert.deepEqual(rowsOf(before.entries), ['a', 'removed:b', 'c'])
    assert.deepEqual(rowsOf(after.entries), ['a', 'removed:b', 'c'])
    const rows = removeInOrder(cart, ['b'])
    assert.deepEqual(rowsOf(displayGroups(cart.shops, rows)[1].entries), ['d', 'e'])
  })

  test('T-UI-016 the first and the last line keep their row at the start and at the end', ({
    assert,
  }) => {
    const cart = cartOf([])
    assert.deepEqual(rowsOf(placesOf(cart, ['a'], 'alpha').after.entries), ['removed:a', 'b', 'c'])
    assert.deepEqual(rowsOf(placesOf(cart, ['c'], 'alpha').after.entries), ['a', 'b', 'removed:c'])
  })

  test('T-UI-016 remove B, then A: the rows stay in order, B above C, not below it', ({
    assert,
  }) => {
    const { before, after } = placesOf(cartOf([]), ['b', 'a'], 'alpha')
    assert.deepEqual(rowsOf(before.entries), ['removed:a', 'removed:b', 'c'])
    assert.deepEqual(rowsOf(after.entries), ['removed:a', 'removed:b', 'c'])
  })

  test('T-UI-016 remove C, then B: the rows stay in order, after A', ({ assert }) => {
    const { before, after } = placesOf(cartOf([]), ['c', 'b'], 'alpha')
    assert.deepEqual(rowsOf(before.entries), ['a', 'removed:b', 'removed:c'])
    assert.deepEqual(rowsOf(after.entries), ['a', 'removed:b', 'removed:c'])
  })

  test('T-UI-016 every order of removing the three lines gives their rows in the order of the lines', ({
    assert,
  }) => {
    const orders = [
      ['a', 'b', 'c'],
      ['a', 'c', 'b'],
      ['b', 'a', 'c'],
      ['b', 'c', 'a'],
      ['c', 'a', 'b'],
      ['c', 'b', 'a'],
    ]
    for (const order of orders) {
      const { before, after } = placesOf(cartOf([]), order, 'alpha')
      const expected = ['removed:a', 'removed:b', 'removed:c']
      assert.deepEqual(rowsOf(before.entries), expected, order.join())
      assert.deepEqual(rowsOf(after.entries), expected, order.join())
    }
  })

  test('T-UI-016 a shop whose lines were all removed keeps its group, with the rows in order and no subtotal', ({
    assert,
  }) => {
    for (const order of [
      ['d', 'e'],
      ['e', 'd'],
    ]) {
      const cart = cartOf([])
      const { before, after } = placesOf(cart, order, 'beta')
      // Before the reload the group is still sent; after it the group is gone from the server's cart.
      assert.deepEqual(rowsOf(before.entries), ['removed:d', 'removed:e'], order.join())
      assert.deepEqual(rowsOf(after.entries), ['removed:d', 'removed:e'], order.join())
      assert.isNull(before.subtotal)
      assert.isNull(after.subtotal)
      const shown = displayGroups(withoutLines(cart, order).shops, removeInOrder(cart, order)).map(
        (group) => group.shop.slug
      )
      assert.deepEqual(shown, ['alpha', 'beta'])
    }
    // The shop with lines left keeps the server's subtotal.
    const cart = cartOf([])
    const rows = removeInOrder(cart, ['d', 'e'])
    assert.deepEqual(displayGroups(withoutLines(cart, ['d', 'e']).shops, rows)[0].subtotal, npr(1))
  })

  test('T-UI-016 when the line that followed was removed in another tab, the row stays after the line that came before', ({
    assert,
  }) => {
    const cart = cartOf([])
    const rows = removeInOrder(cart, ['b'])
    // The server sends A only: C went in another tab, B went here.
    const groups = displayGroups(withoutLines(cart, ['b', 'c']).shops, rows)
    assert.deepEqual(rowsOf(groups[0].entries), ['a', 'removed:b'])
  })

  test('T-UI-016 when both neighbours are gone, the row goes last, after the lines that are there', ({
    assert,
  }) => {
    const cart = cartOf([])
    const rows = removeInOrder(cart, ['b'])
    // A and C went in another tab, and a new line Z is the only one sent.
    const server = withoutLines(cart, ['a', 'b', 'c'])
    server.shops.unshift({
      shop: { slug: 'alpha', name: 'Alpha' },
      items: [line('z')],
      items_subtotal: npr(1),
    })
    assert.deepEqual(rowsOf(displayGroups(server.shops, rows)[0].entries), ['z', 'removed:b'])
  })

  test('T-UI-016 an Undo moves no other row: remove A, then B, undo B, and the row of A stays first', ({
    assert,
  }) => {
    const cart = cartOf([])
    const rows = removeInOrder(cart, ['a', 'b'])
    // B comes back as a new line at the end of its shop, as the server orders lines by when they were added.
    const kept = withoutRow(rows, 'b')
    const server = withoutLines(cart, ['a', 'b'])
    server.shops[0].items.push(line('b2'))
    assert.deepEqual(rowsOf(displayGroups(server.shops, kept)[0].entries), ['removed:a', 'c', 'b2'])
  })

  test('T-UI-016 an Undo hands its anchors on: a row anchored after the undone row stays after the line before it', ({
    assert,
  }) => {
    const cart = cartOf([])
    cart.shops[0].items.push(line('d'))
    // Remove B, then C (anchored after the row of B and before D); undo B while another tab removes D.
    const rows = removeInOrder(cart, ['b', 'c'])
    const kept = withoutRow(rows, 'b')
    const server = withoutLines(cart, ['b', 'c', 'd'])
    server.shops[0].items.push(line('b2'))
    assert.deepEqual(rowsOf(displayGroups(server.shops, kept)[0].entries), ['a', 'removed:c', 'b2'])
  })

  test('T-UI-016 an Undo hands its anchors on: a row anchored before the undone row stays before the line after it', ({
    assert,
  }) => {
    const cart = cartOf([])
    cart.shops[0].items.push(line('d'))
    // Remove C, then B (anchored before the row of C and after A); undo C while another tab removes A.
    const rows = removeInOrder(cart, ['c', 'b'])
    const kept = withoutRow(rows, 'c')
    const server = withoutLines(cart, ['a', 'b', 'c'])
    server.shops[0].items.push(line('c2'))
    assert.deepEqual(rowsOf(displayGroups(server.shops, kept)[0].entries), ['removed:b', 'd', 'c2'])
  })

  test('T-UI-016 a first row whose next line went in another tab stays first', ({ assert }) => {
    const cart = cartOf([])
    const rows = removeInOrder(cart, ['a'])
    const server = withoutLines(cart, ['a', 'b'])
    assert.deepEqual(rowsOf(displayGroups(server.shops, rows)[0].entries), ['removed:a', 'c'])
  })

  test('T-UI-016 rows of one shop never sit in another', ({ assert }) => {
    const cart = cartOf([])
    const rows = removeInOrder(cart, ['b', 'e'])
    const groups = displayGroups(cart.shops, rows)
    assert.deepEqual(rowsOf(groups[0].entries), ['a', 'removed:b', 'c'])
    assert.deepEqual(rowsOf(groups[1].entries), ['d', 'removed:e'])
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

test.group('T-UI-016 one write at a time on the cart page', () => {
  test('T-UI-016 the page takes a press only when no write is under way and no wait runs')
    .with([
      { updating: false, retryIn: 0, gate: 'open' },
      { updating: true, retryIn: 0, gate: 'updating' },
      { updating: false, retryIn: 12, gate: 'waiting' },
      // The wait is the reason to show while both hold.
      { updating: true, retryIn: 12, gate: 'waiting' },
    ])
    .run(({ assert }, { updating, retryIn, gate }) => {
      assert.equal(writeGate(updating, retryIn), gate)
    })
})

test.group('T-UI-016 the cart numbers after Back', () => {
  test('T-UI-016 a storefront page shown from history reloads the count, and /cart its lines too')
    .with([
      { component: 'storefront/cart', only: ['cart', 'cart_count'] },
      { component: 'storefront/product', only: ['cart_count'] },
      { component: 'storefront/listing', only: ['cart_count'] },
      { component: 'storefront/home', only: ['cart_count'] },
      { component: 'seller/products', only: null },
      { component: 'admin/logistics', only: null },
      { component: 'account/overview', only: null },
      { component: 'auth/login', only: null },
      { component: 'errors/not_found', only: null },
    ])
    .run(({ assert }, { component, only }) => {
      assert.deepEqual(cartPropsToReload(component), only)
    })
})

test.group('T-UI-016 what a failed cart write means', () => {
  const problem = (status: number, code: string, errors?: { code: string }[]) => ({
    problem: { status, code, errors },
  })

  test('T-UI-016 {label} is {expected}')
    .with([
      { label: 'a 404 NOT_FOUND', outcome: problem(404, 'NOT_FOUND'), expected: 'gone' },
      { label: 'any 404', outcome: problem(404, 'WHATEVER'), expected: 'gone' },
      { label: 'a 409 OUT_OF_STOCK', outcome: problem(409, 'OUT_OF_STOCK'), expected: 'sold_out' },
      { label: 'a 429', outcome: problem(429, 'RATE_LIMITED'), expected: 'rate_limited' },
      { label: 'a 422', outcome: problem(422, 'VALIDATION_FAILED'), expected: 'failed' },
      {
        label: 'a 422 too_many, a cart of 50 lines',
        outcome: problem(422, 'VALIDATION_FAILED', [{ code: 'too_many' }]),
        expected: 'full',
      },
      {
        label: 'a 422 with another error',
        outcome: problem(422, 'VALIDATION_FAILED', [{ code: 'range' }]),
        expected: 'failed',
      },
      { label: 'a 500', outcome: problem(500, 'INTERNAL'), expected: 'failed' },
      { label: 'a network failure', outcome: { offline: true as const }, expected: 'offline' },
    ])
    .run(({ assert }, { outcome, expected }) => {
      assert.equal(cartFailure(outcome), expected)
    })
})

test.group('T-UI-052 the line photo that loads first', () => {
  const photo = (id: string) => ({
    alt: id,
    src: `https://media.example/${id}-320.webp`,
    srcset: '',
  })

  test('T-UI-052 the first line with a photo, across the shops, is the one high-priority photo', ({
    assert,
  }) => {
    const cart = cartOf([])
    cart.shops[0].items = [
      line('a'),
      line('b', { image: photo('b') }),
      line('c', { image: photo('c') }),
    ]
    cart.shops[1].items = [line('d', { image: photo('d') })]
    assert.equal(priorityPhotoLine(cart), 'b')
    cart.shops[0].items = [line('a'), line('b', { image: { alt: 'b', src: '', srcset: '' } })]
    assert.equal(priorityPhotoLine(cart), 'd')
  })

  test('T-UI-052 a cart without photos has none', ({ assert }) => {
    assert.isNull(priorityPhotoLine(cartOf([])))
  })
})
