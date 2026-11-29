import { test } from '@japa/runner'
import {
  buildQuote,
  codProblems,
  deliveryProblems,
  grandTotalMinor,
  groupTotalMinor,
  hasBuyableLine,
  isBlockingNotice,
  lineProblems,
  OPEN_ORDERS_MESSAGE,
  variantLabel,
  type CodFacts,
  type QuoteGroupInput,
  type QuoteLine,
} from '#modules/checkout/domain/quote'
import { formatNPR } from '#shared/format/money'

/*
 * T-CHK-013: the pure rules of the checkout quote (docs/06 §13.4, §14.4;
 * 05 §4.1; 02 AC-J05-08, AC-J05-09; 00 A-60; R1-S part 4e), on plain facts:
 * the variant label, the problem of each blocking notice, the groups that do
 * not deliver, the grand total of the groups that do, and when COD is
 * unavailable. The same quote over the database, through `quoteCheckout`, is in
 * tests/functional/checkout/quote.spec.ts.
 */

const line = (overrides: Partial<QuoteLine> = {}): QuoteLine => ({
  cartItemId: 'item-1',
  title: 'Organic cotton crew tee',
  variantLabel: 'Colour: Black / Size: M',
  quantity: 2,
  unitPriceMinor: 129900,
  lineTotalMinor: 259800,
  notices: [],
  ...overrides,
})

const group = (overrides: Partial<QuoteGroupInput> = {}): QuoteGroupInput => ({
  shop: { slug: 'kathmandu-threads', name: 'Kathmandu Threads' },
  lines: [line()],
  itemsSubtotalMinor: 259800,
  delivery: { shippingFeeMinor: 10000, estimateDays: { min: 2, max: 4 } },
  ...overrides,
})

const noDelivery = (overrides: Partial<QuoteGroupInput> = {}) =>
  group({ delivery: null, ...overrides })

// A group where nothing can be bought: its only line is sold out, so nothing is counted and it is never priced.
const soldOut = (overrides: Partial<QuoteGroupInput> = {}) =>
  noDelivery({
    lines: [line({ notices: [{ kind: 'out_of_stock', available: null }] })],
    itemsSubtotalMinor: 0,
    ...overrides,
  })

const cod = (overrides: Partial<CodFacts> = {}): CodFacts => ({
  grandTotalMinor: 269800,
  maxOrderValueMinor: 2000000,
  maxOpenOrders: 3,
  openOrdersOfAccount: 0,
  openOrdersOfPhone: 0,
  ...overrides,
})

test.group('T-CHK-013 the variant label', () => {
  test('T-CHK-013 the options are joined as name: label with a slash, in the order given', ({
    assert,
  }) => {
    assert.equal(
      variantLabel([
        { name: 'Colour', label: 'Black' },
        { name: 'Size', label: 'M' },
      ]),
      'Colour: Black / Size: M'
    )
    assert.equal(variantLabel([{ name: 'Size', label: '42' }]), 'Size: 42')
  })

  test('T-CHK-013 a product with no options has an empty label', ({ assert }) => {
    assert.equal(variantLabel([]), '')
  })
})

test.group('T-CHK-013 the totals', () => {
  test('T-CHK-013 a group that delivers totals its subtotal and its fee; one that does not has no total', ({
    assert,
  }) => {
    assert.equal(groupTotalMinor(group()), 269800)
    assert.isNull(groupTotalMinor(noDelivery()))
  })

  test('T-CHK-013 the grand total sums the groups that deliver and leaves the others out', ({
    assert,
  }) => {
    const second = group({ itemsSubtotalMinor: 350000, shop: { slug: 'p', name: 'Pokhara Kicks' } })
    const third = noDelivery({ itemsSubtotalMinor: 999999, shop: { slug: 'x', name: 'Elsewhere' } })
    assert.equal(grandTotalMinor([group(), second]), 269800 + 360000)
    assert.equal(grandTotalMinor([group(), second, third]), 269800 + 360000)
    assert.equal(grandTotalMinor([third]), 0)
    assert.equal(grandTotalMinor([]), 0)
  })
})

test.group('T-CHK-013 the problems of lines and shops', () => {
  test('T-CHK-013 each blocking notice is a problem on shops.N.lines.M with the notice kind as its code', ({
    assert,
  }) => {
    const groups = [
      group({ lines: [line(), line({ notices: [{ kind: 'out_of_stock', available: null }] })] }),
      group({
        lines: [
          line({
            notices: [
              { kind: 'price_changed', available: null },
              { kind: 'insufficient_stock', available: 1 },
            ],
          }),
          line({ notices: [{ kind: 'unavailable', available: null }] }),
        ],
      }),
    ]
    const problems = lineProblems(groups)
    assert.deepEqual(
      problems.map((problem) => [problem.field, problem.code]),
      [
        ['shops.0.lines.1', 'out_of_stock'],
        ['shops.1.lines.0', 'price_changed'],
        ['shops.1.lines.0', 'insufficient_stock'],
        ['shops.1.lines.1', 'unavailable'],
      ]
    )
    for (const problem of problems) assert.isAbove(problem.message.length, 0)
    assert.include(problems[0].message, 'Organic cotton crew tee, Colour: Black / Size: M')
    assert.include(problems[2].message, 'Only 1 of')
  })

  test('T-CHK-013 only the four blocking cart notices are problems; merge_capped and quantity_capped are information', ({
    assert,
  }) => {
    for (const kind of ['price_changed', 'insufficient_stock', 'out_of_stock', 'unavailable']) {
      assert.isTrue(isBlockingNotice(kind), kind)
    }
    for (const kind of ['merge_capped', 'quantity_capped', 'something_else']) {
      assert.isFalse(isBlockingNotice(kind), kind)
    }
  })

  test('T-CHK-013 a line without notices is no problem, and a product with no options is named by its title', ({
    assert,
  }) => {
    assert.deepEqual(lineProblems([group()]), [])
    const [problem] = lineProblems([
      group({
        lines: [line({ variantLabel: '', notices: [{ kind: 'out_of_stock', available: null }] })],
      }),
    ])
    assert.equal(problem.message, 'Organic cotton crew tee is sold out.')
  })

  test('T-CHK-013 a shop that does not deliver is a delivery_not_available problem on shops.N naming the shop and the district', ({
    assert,
  }) => {
    const second = noDelivery({ shop: { slug: 'p', name: 'Pokhara Kicks' } })
    assert.deepEqual(deliveryProblems([group(), second], 'Lalitpur'), [
      {
        field: 'shops.1',
        code: 'delivery_not_available',
        message: 'Pokhara Kicks does not deliver to Lalitpur.',
      },
    ])
    assert.deepEqual(deliveryProblems([group()], 'Lalitpur'), [])
  })

  test('T-CHK-013 a group is buyable while any line is not sold out or unavailable; a changed price or low stock does not make it unbuyable', ({
    assert,
  }) => {
    const sold = line({ notices: [{ kind: 'out_of_stock', available: null }] })
    const gone = line({ notices: [{ kind: 'unavailable', available: null }] })
    const dearer = line({ notices: [{ kind: 'price_changed', available: null }] })
    const few = line({ notices: [{ kind: 'insufficient_stock', available: 1 }] })
    const both = line({
      notices: [
        { kind: 'price_changed', available: null },
        { kind: 'out_of_stock', available: null },
      ],
    })
    assert.isTrue(hasBuyableLine([line()]))
    assert.isTrue(hasBuyableLine([dearer]))
    assert.isTrue(hasBuyableLine([few]))
    assert.isTrue(hasBuyableLine([sold, line()]))
    assert.isTrue(hasBuyableLine([sold, gone, few]))
    assert.isFalse(hasBuyableLine([sold]))
    assert.isFalse(hasBuyableLine([gone]))
    assert.isFalse(hasBuyableLine([sold, gone]))
    // A price change on a line that is also sold out leaves it unbuyable.
    assert.isFalse(hasBuyableLine([both]))
    assert.isFalse(hasBuyableLine([]))
  })

  test('T-CHK-013 a group with no buyable line has no delivery problem, whatever its delivery', ({
    assert,
  }) => {
    assert.deepEqual(deliveryProblems([soldOut()], 'Lalitpur'), [])
    // The same shop with something to buy and no delivery is a problem, at its own index.
    assert.deepEqual(
      deliveryProblems(
        [soldOut(), noDelivery({ shop: { slug: 'p', name: 'Pokhara Kicks' } })],
        'Lalitpur'
      ),
      [
        {
          field: 'shops.1',
          code: 'delivery_not_available',
          message: 'Pokhara Kicks does not deliver to Lalitpur.',
        },
      ]
    )
  })
})

test.group('T-CHK-013 when COD is unavailable', () => {
  test('T-CHK-013 COD is available at exactly the order cap and not one paisa above it', ({
    assert,
  }) => {
    assert.deepEqual(codProblems(cod({ grandTotalMinor: 2000000 })), [])
    const [problem, ...rest] = codProblems(cod({ grandTotalMinor: 2000001 }))
    assert.lengthOf(rest, 0)
    assert.deepEqual(problem, {
      field: 'payment_method',
      code: 'cod_limit_exceeded',
      message: `Cash on delivery is available up to ${formatNPR(2000000)}`,
    })
    assert.equal(problem.message, 'Cash on delivery is available up to Rs 20,000')
  })

  test('T-CHK-013 COD is unavailable once the open orders of the account or of the phone reach the limit', ({
    assert,
  }) => {
    assert.deepEqual(codProblems(cod({ openOrdersOfAccount: 2, openOrdersOfPhone: 2 })), [])
    for (const facts of [
      cod({ openOrdersOfAccount: 3 }),
      cod({ openOrdersOfPhone: 3 }),
      cod({ openOrdersOfAccount: 1, openOrdersOfPhone: 4 }),
    ]) {
      const problems = codProblems(facts)
      assert.lengthOf(problems, 1)
      assert.equal(problems[0].field, 'payment_method')
      assert.equal(problems[0].code, 'cod_limit_exceeded')
    }
    // The message never carries a count: a guest may type another person's phone number.
    for (const facts of [
      cod({ openOrdersOfAccount: 1, openOrdersOfPhone: 4 }),
      cod({ maxOpenOrders: 1, openOrdersOfPhone: 1 }),
      cod({ openOrdersOfAccount: 3 }),
    ]) {
      const message = codProblems(facts)[0].message
      assert.equal(message, OPEN_ORDERS_MESSAGE)
      assert.notMatch(message, /\d/)
    }
  })

  test('T-CHK-013 both reasons at once give one problem each, the value first', ({ assert }) => {
    const problems = codProblems(cod({ grandTotalMinor: 2500000, openOrdersOfPhone: 3 }))
    assert.lengthOf(problems, 2)
    assert.include(problems[0].message, 'available up to')
    assert.equal(problems[1].message, OPEN_ORDERS_MESSAGE)
  })
})

test.group('T-CHK-013 the whole quote', () => {
  test('T-CHK-013 a quote that is fine has COD available, no problems and the groups priced', ({
    assert,
  }) => {
    const quote = buildQuote({
      cartVersion: 14,
      groups: [group()],
      districtName: 'Kathmandu',
      cod: {
        maxOrderValueMinor: 2000000,
        maxOpenOrders: 3,
        openOrdersOfAccount: 0,
        openOrdersOfPhone: 0,
      },
    })
    assert.equal(quote.cartVersion, 14)
    assert.deepEqual(quote.paymentMethods, [{ method: 'cod', available: true }])
    assert.equal(quote.grandTotalMinor, 269800)
    assert.equal(quote.shops[0].totalMinor, 269800)
    assert.deepEqual(quote.problems, [])
  })

  test('T-CHK-013 the problems run lines, then shops, then payment; COD is judged on the grand total of the shops that deliver; a sold-out shop is unpriced and has no delivery problem', ({
    assert,
  }) => {
    const quote = buildQuote({
      cartVersion: 3,
      groups: [
        group({ lines: [line({ notices: [{ kind: 'insufficient_stock', available: 1 }] })] }),
        soldOut({ shop: { slug: 's', name: 'Sold Out Shop' } }),
        // Too dear for COD if it were counted; it is not, because it does not deliver.
        noDelivery({ itemsSubtotalMinor: 5000000, shop: { slug: 'p', name: 'Pokhara Kicks' } }),
      ],
      districtName: 'Lalitpur',
      cod: {
        maxOrderValueMinor: 2000000,
        maxOpenOrders: 3,
        openOrdersOfAccount: 0,
        openOrdersOfPhone: 3,
      },
    })
    assert.equal(quote.grandTotalMinor, 269800)
    assert.equal(quote.shops[0].totalMinor, 269800)
    assert.isNull(quote.shops[1].totalMinor)
    assert.isNull(quote.shops[2].totalMinor)
    assert.deepEqual(quote.paymentMethods, [{ method: 'cod', available: false }])
    assert.deepEqual(
      quote.problems.map((problem) => [problem.field, problem.code]),
      [
        ['shops.0.lines.0', 'insufficient_stock'],
        ['shops.1.lines.0', 'out_of_stock'],
        ['shops.2', 'delivery_not_available'],
        ['payment_method', 'cod_limit_exceeded'],
      ]
    )
  })

  test('T-CHK-013 a sold-out shop adds nothing to the grand total or to the COD value check', ({
    assert,
  }) => {
    // Its lines would put the order over the cap if they were counted.
    const quote = buildQuote({
      cartVersion: 3,
      groups: [group(), soldOut({ itemsSubtotalMinor: 0 })],
      districtName: 'Kathmandu',
      cod: {
        maxOrderValueMinor: 269800,
        maxOpenOrders: 3,
        openOrdersOfAccount: 0,
        openOrdersOfPhone: 0,
      },
    })
    assert.equal(quote.grandTotalMinor, 269800)
    assert.deepEqual(quote.paymentMethods, [{ method: 'cod', available: true }])
    assert.deepEqual(
      quote.problems.map((problem) => problem.field),
      ['shops.1.lines.0']
    )
  })
})
