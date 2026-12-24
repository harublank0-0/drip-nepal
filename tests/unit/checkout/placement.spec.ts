import { test } from '@japa/runner'
import { InvariantViolation } from '#exceptions/programming_errors'
import {
  commissionMinor,
  imageSnapshotUrl,
  inCartOrder,
  newOrderNumber,
  outOfStock,
  priceOrder,
  undeliverableProblems,
  unavailableCode,
  unavailableProblems,
  type CartStockLine,
  type CheckoutLine,
} from '#modules/checkout/domain/placement'
import type { DeliveryFee } from '#modules/logistics/delivery_fee'

/*
 * The pure rules of `placeOrder` (docs/05 §4.3 steps 4 to 9, §4.5; 06 §14.4;
 * 04a §11.1 to §11.3; R1-S part 4f), on plain facts: the shop orders and their
 * totals in cart order (T-CHK-010), the commission of each line and its rounding
 * (T-CHK-014), the reasons a line can no longer be bought and their precedence
 * (T-CHK-003), the lines of a shop that does not deliver (T-CHK-006), the
 * `OUT_OF_STOCK` items (T-INV-003), the order number and the image URL of a
 * snapshot. The same placement over the database is in
 * tests/functional/checkout/place_order.spec.ts.
 */

const line = (overrides: Partial<CheckoutLine> = {}): CheckoutLine => ({
  cartItemId: 'item-1',
  quantity: 2,
  variantId: 'variant-1',
  productId: 'product-1',
  shopId: 'shop-1',
  shopSlug: 'kathmandu-threads',
  shopName: 'Kathmandu Threads',
  shopStatus: 'active',
  storefrontPublished: true,
  returnPolicy: 'Return within 7 days.',
  commissionRateBp: null,
  productStatus: 'published',
  title: 'Organic cotton crew tee',
  variantStatus: 'active',
  priceMinor: 129900,
  compareAtPriceMinor: 159900,
  sku: 'BM-1',
  variantLabel: 'Colour: Black / Size: M',
  brandName: null,
  categoryPath: 'Clothing > Tops > T-Shirts',
  imageUrl: null,
  warranty: 'No warranty',
  available: 10,
  ...overrides,
})

type AvailableFee = Extract<DeliveryFee, { available: true }>

const fee = (overrides: Partial<AvailableFee> = {}): DeliveryFee => ({
  available: true,
  feeMinor: 10000,
  source: 'zone_rate',
  zoneCode: 'ktm_valley',
  estMinDays: 0,
  estMaxDays: 1,
  ...overrides,
})

const COMMISSION = 1000

test.group('T-CHK-010 the shop orders and totals of a priced cart', () => {
  test('T-CHK-010 one shop: its total is its items plus its fee, and the order is that total', ({
    assert,
  }) => {
    const priced = priceOrder(
      [
        line({ cartItemId: 'a', variantId: 'v-a', quantity: 2, priceMinor: 129900 }),
        line({ cartItemId: 'b', variantId: 'v-b', quantity: 1, priceMinor: 50000 }),
      ],
      new Map([['shop-1', fee()]]),
      COMMISSION
    )
    assert.lengthOf(priced.shopOrders, 1)
    const [shopOrder] = priced.shopOrders
    assert.equal(shopOrder.position, 1)
    assert.equal(shopOrder.itemsSubtotalMinor, 129900 * 2 + 50000)
    assert.equal(shopOrder.shippingFeeMinor, 10000)
    assert.equal(shopOrder.totalMinor, 129900 * 2 + 50000 + 10000)
    assert.deepEqual(
      shopOrder.items.map((item) => [item.lineSubtotalMinor, item.lineTotalMinor]),
      [
        [259800, 259800],
        [50000, 50000],
      ]
    )
    assert.equal(priced.itemsSubtotalMinor, 309800)
    assert.equal(priced.shippingTotalMinor, 10000)
    assert.equal(priced.grandTotalMinor, 319800)
    assert.equal(priced.grandTotalMinor, shopOrder.totalMinor)
  })

  test('T-CHK-010 three shops: every shop order is its items plus its own fee, the grand total is their sum, positions run 1 to 3 in cart order', ({
    assert,
  }) => {
    // Cart order is shops by their earliest line: A, then B (its line came before A's second), then C.
    const lines = [
      line({ cartItemId: 'a1', shopId: 'shop-a', shopName: 'A', priceMinor: 100000, quantity: 1 }),
      line({ cartItemId: 'b1', shopId: 'shop-b', shopName: 'B', priceMinor: 25050, quantity: 3 }),
      line({ cartItemId: 'a2', shopId: 'shop-a', shopName: 'A', priceMinor: 70000, quantity: 2 }),
      line({ cartItemId: 'c1', shopId: 'shop-c', shopName: 'C', priceMinor: 999, quantity: 10 }),
    ]
    const priced = priceOrder(
      lines,
      new Map<string, DeliveryFee>([
        ['shop-a', fee({ feeMinor: 10000 })],
        ['shop-b', fee({ feeMinor: 15050, source: 'courier_rate', zoneCode: 'outside_valley' })],
        ['shop-c', fee({ feeMinor: 0 })],
      ]),
      COMMISSION
    )
    assert.deepEqual(
      priced.shopOrders.map((shopOrder) => [shopOrder.position, shopOrder.shopName]),
      [
        [1, 'A'],
        [2, 'B'],
        [3, 'C'],
      ]
    )
    for (const shopOrder of priced.shopOrders) {
      const items = shopOrder.items.reduce((total, item) => total + item.lineSubtotalMinor, 0)
      assert.equal(shopOrder.itemsSubtotalMinor, items)
      assert.equal(shopOrder.totalMinor, items + shopOrder.shippingFeeMinor)
    }
    assert.deepEqual(
      priced.shopOrders.map((shopOrder) => shopOrder.totalMinor),
      [100000 + 140000 + 10000, 75150 + 15050, 9990]
    )
    assert.equal(
      priced.grandTotalMinor,
      priced.shopOrders.reduce((total, shopOrder) => total + shopOrder.totalMinor, 0)
    )
    assert.equal(priced.itemsSubtotalMinor, 100000 + 75150 + 140000 + 9990)
    assert.equal(priced.shippingTotalMinor, 10000 + 15050 + 0)
    assert.equal(priced.grandTotalMinor, priced.itemsSubtotalMinor + priced.shippingTotalMinor)
    // A shop's fee, its source, zone and estimate are the ones its own fee gave.
    const second = priced.shopOrders[1]
    assert.deepInclude(second, {
      shippingFeeSource: 'courier_rate',
      deliveryZoneCode: 'outside_valley',
      estMinDays: 0,
      estMaxDays: 1,
    })
  })

  test('T-CHK-010 inCartOrder keeps each shop together, the shops by their earliest line and the lines in the order given', ({
    assert,
  }) => {
    const ordered = inCartOrder([
      { shopId: 'a', id: 1 },
      { shopId: 'b', id: 2 },
      { shopId: 'a', id: 3 },
      { shopId: 'c', id: 4 },
      { shopId: 'b', id: 5 },
    ])
    assert.deepEqual(
      ordered.map((entry) => entry.id),
      [1, 3, 2, 5, 4]
    )
  })

  test('T-CHK-010 a shop without an available fee is a bug, not a price', ({ assert }) => {
    assert.throws(() => priceOrder([line()], new Map(), COMMISSION), InvariantViolation)
    assert.throws(
      () =>
        priceOrder(
          [line()],
          new Map<string, DeliveryFee>([['shop-1', { available: false, reason: 'not_covered' }]]),
          COMMISSION
        ),
      InvariantViolation
    )
  })
})

test.group('T-CHK-014 the commission of an order line', () => {
  test('T-CHK-014 the commission is the line subtotal times the rate over 10000, rounded half up', ({
    assert,
  }) => {
    const cases: [number, number, number][] = [
      // base, rate in basis points, commission
      [129900, 1000, 12990],
      [5, 1000, 1],
      [4, 1000, 0],
      [14, 1000, 1],
      [15, 1000, 2],
      [12345, 1250, 1543],
      [12348, 1250, 1544],
      [100000, 0, 0],
      [100000, 10000, 100000],
      [999, 5000, 500],
    ]
    for (const [base, rate, expected] of cases) {
      assert.equal(commissionMinor(base, rate), expected, `${base} at ${rate} bp`)
    }
    // The largest line (Rs 10,00,000 a unit, 10 units) at the highest rate stays exact and within its subtotal.
    assert.equal(commissionMinor(1_000_000_000, 10000), 1_000_000_000)
  })

  test("T-CHK-014 a line's rate is its shop's, else the platform default, and the shop order sums its lines' commissions", ({
    assert,
  }) => {
    const priced = priceOrder(
      [
        line({ cartItemId: 'a', variantId: 'v-a', quantity: 1, priceMinor: 12345 }),
        line({
          cartItemId: 'b',
          variantId: 'v-b',
          quantity: 1,
          priceMinor: 12345,
          commissionRateBp: 1250,
        }),
      ],
      new Map([['shop-1', fee()]]),
      1000
    )
    const [first, second] = priced.shopOrders[0].items
    assert.deepInclude(first, { commissionRateBp: 1000, commissionMinor: 1235 })
    assert.deepInclude(second, { commissionRateBp: 1250, commissionMinor: 1543 })
    assert.equal(priced.shopOrders[0].commissionTotalMinor, 1235 + 1543)
  })

  test("T-CHK-014 each shop order keeps its own shop's return terms, and each line its product's warranty", ({
    assert,
  }) => {
    const priced = priceOrder(
      [
        line({ cartItemId: 'a', variantId: 'v-a', warranty: 'Stitching: 30 days' }),
        line({
          cartItemId: 'b',
          variantId: 'v-b',
          shopId: 'shop-2',
          returnPolicy: 'Exchange only.',
        }),
        line({ cartItemId: 'c', variantId: 'v-c' }),
      ],
      new Map([
        ['shop-1', fee()],
        ['shop-2', fee()],
      ]),
      COMMISSION
    )
    assert.deepEqual(
      priced.shopOrders.map((shopOrder) => [
        shopOrder.shopId,
        shopOrder.returnPolicy,
        shopOrder.items.map((item) => item.warranty),
      ]),
      [
        ['shop-1', 'Return within 7 days.', ['Stitching: 30 days', 'No warranty']],
        ['shop-2', 'Exchange only.', ['No warranty']],
      ]
    )
  })

  test('T-CHK-014 the line is snapshotted as read: unit price, subtotal, reference price only when it is above it', ({
    assert,
  }) => {
    const priced = priceOrder(
      [
        line({
          cartItemId: 'a',
          variantId: 'v-a',
          priceMinor: 129900,
          compareAtPriceMinor: 159900,
        }),
        line({
          cartItemId: 'b',
          variantId: 'v-b',
          priceMinor: 129900,
          compareAtPriceMinor: 129900,
        }),
        line({ cartItemId: 'c', variantId: 'v-c', priceMinor: 129900, compareAtPriceMinor: null }),
      ],
      new Map([['shop-1', fee()]]),
      COMMISSION
    )
    assert.deepEqual(
      priced.shopOrders[0].items.map((item) => item.compareAtPriceMinor),
      [159900, null, null]
    )
    assert.deepInclude(priced.shopOrders[0].items[0], {
      unitPriceMinor: 129900,
      quantity: 2,
      lineSubtotalMinor: 259800,
      productTitle: 'Organic cotton crew tee',
      variantLabel: 'Colour: Black / Size: M',
      categoryPath: 'Clothing > Tops > T-Shirts',
      brandName: null,
      imageUrl: null,
    })
  })
})

test.group('T-CHK-003 the reasons a cart changed', () => {
  test('T-CHK-003 a shop that is not active wins over an unpublished product and an archived variant, and the product over the variant', ({
    assert,
  }) => {
    assert.equal(
      unavailableCode(
        line({ shopStatus: 'suspended', productStatus: 'unpublished', variantStatus: 'archived' })
      ),
      'shop_unavailable'
    )
    assert.equal(
      unavailableCode(line({ productStatus: 'unpublished', variantStatus: 'archived' })),
      'product_unavailable'
    )
    assert.equal(unavailableCode(line({ variantStatus: 'archived' })), 'variant_unavailable')
    // The price backstop of 04a §7.9: a variant offered at 0 cannot be sold.
    assert.equal(unavailableCode(line({ priceMinor: 0 })), 'variant_unavailable')
    assert.isNull(unavailableCode(line()))
  })

  test('T-CHK-003 a line that can be bought has no reason, whatever its price did since it was added or its stock is', ({
    assert,
  }) => {
    // The cart's `unit_price_minor_at_add` is not a field of the line: a price change is step 7's, not this one's.
    assert.deepEqual(unavailableProblems([line(), line({ cartItemId: 'b' })]), [])
  })

  test('T-CHK-003 each reason is an item on its line: lines.N in cart order, the code, a message naming the product, the cart item', ({
    assert,
  }) => {
    const problems = unavailableProblems([
      line({ cartItemId: 'ok' }),
      line({ cartItemId: 'gone', title: 'Canvas sneaker', productStatus: 'archived' }),
      line({ cartItemId: 'closed', title: 'Wool cap', shopStatus: 'suspended' }),
      line({ cartItemId: 'old', title: 'Linen shirt', variantStatus: 'archived' }),
    ])
    assert.deepEqual(problems, [
      {
        field: 'lines.1',
        code: 'product_unavailable',
        message: 'Canvas sneaker is no longer available.',
        cart_item_id: 'gone',
      },
      {
        field: 'lines.2',
        code: 'shop_unavailable',
        message: 'Wool cap is no longer available.',
        cart_item_id: 'closed',
      },
      {
        field: 'lines.3',
        code: 'variant_unavailable',
        message: 'Linen shirt is no longer available.',
        cart_item_id: 'old',
      },
    ])
  })
})

test.group('T-CHK-006 the lines of a shop that does not deliver', () => {
  test('T-CHK-006 an item for each line of each shop whose fee is unavailable, naming the shop and the district', ({
    assert,
  }) => {
    const lines = [
      line({ cartItemId: 'a1', shopId: 'shop-a', shopName: 'Kathmandu Threads' }),
      line({ cartItemId: 'b1', shopId: 'shop-b', shopName: 'Pokhara Kicks' }),
      line({ cartItemId: 'b2', shopId: 'shop-b', shopName: 'Pokhara Kicks' }),
    ]
    const problems = undeliverableProblems(
      lines,
      new Map<string, DeliveryFee>([
        ['shop-a', fee()],
        ['shop-b', { available: false, reason: 'not_covered' }],
      ]),
      'Lalitpur'
    )
    assert.deepEqual(problems, [
      {
        field: 'lines.1',
        code: 'delivery_not_available',
        message: 'Pokhara Kicks does not deliver to Lalitpur.',
        cart_item_id: 'b1',
      },
      {
        field: 'lines.2',
        code: 'delivery_not_available',
        message: 'Pokhara Kicks does not deliver to Lalitpur.',
        cart_item_id: 'b2',
      },
    ])
    // A shop that has no fee at all is for the caller to refuse before it asks.
    assert.deepEqual(undeliverableProblems(lines, new Map(), 'Lalitpur'), [])
  })
})

test.group('T-INV-003 the items of an out-of-stock answer', () => {
  const stockLine = (overrides: Partial<CartStockLine> = {}): CartStockLine => ({
    cartItemId: 'item-1',
    variantId: 'variant-1',
    title: 'Canvas sneaker',
    variantLabel: 'Size: 42',
    quantity: 1,
    available: 0,
    ...overrides,
  })

  test('T-INV-003 the failed line alone: sold out, the singular detail, lines.N and the available count', ({
    assert,
  }) => {
    const refusal = outOfStock(
      [
        stockLine({ cartItemId: 'tee', variantId: 'v-tee', title: 'Tee', available: 9 }),
        stockLine(),
      ],
      'variant-1'
    )
    assert.deepEqual(refusal, {
      detail: '1 item is no longer available in the quantity you chose.',
      errors: [
        {
          field: 'lines.1',
          code: 'insufficient_stock',
          message: 'Canvas sneaker, Size: 42 is sold out.',
          cart_item_id: 'item-1',
          available: 0,
        },
      ],
    })
  })

  test('T-INV-003 every short line is an item, the plural detail counts them, and a line with some units left says how many', ({
    assert,
  }) => {
    const refusal = outOfStock(
      [
        stockLine({ cartItemId: 'a', variantId: 'v-a', quantity: 3, available: 1 }),
        stockLine({ cartItemId: 'b', variantId: 'v-b', title: 'Wool cap', variantLabel: '' }),
        stockLine({ cartItemId: 'c', variantId: 'v-c', quantity: 2, available: 2 }),
      ],
      'v-b'
    )
    assert.isNotNull(refusal)
    assert.equal(refusal!.detail, '2 items are no longer available in the quantities you chose.')
    assert.deepEqual(
      refusal!.errors.map((item) => [item.field, item.message, item.available]),
      [
        ['lines.0', 'Only 1 left of Canvas sneaker, Size: 42.', 1],
        ['lines.1', 'Wool cap is sold out.', 0],
      ]
    )
  })

  test('T-INV-003 the failed line is named even when it has stock again, and a cart without it and with nothing short is null', ({
    assert,
  }) => {
    const restocked = outOfStock([stockLine({ quantity: 1, available: 5 })], 'variant-1')
    assert.isNotNull(restocked)
    assert.deepEqual(
      restocked!.errors.map((item) => item.cart_item_id),
      ['item-1']
    )
    assert.isNull(outOfStock([stockLine({ variantId: 'other', available: 5 })], 'variant-1'))
    assert.isNull(outOfStock([], 'variant-1'))
  })
})

test.group('T-CHK-010 the order number and the image of a snapshot', () => {
  test('T-CHK-010 an order number is DN- and 7 characters of the Crockford alphabet, never I, L, O or U', ({
    assert,
  }) => {
    for (let n = 0; n < 200; n++) assert.match(newOrderNumber(), /^DN-[0-9A-HJKMNP-TV-Z]{7}$/)
    assert.equal(
      newOrderNumber(() => 0),
      'DN-0000000'
    )
    assert.equal(
      newOrderNumber((below) => below - 1),
      'DN-ZZZZZZZ'
    )
    // Two numbers are not the same by construction: 32^7 values.
    assert.notEqual(newOrderNumber(), newOrderNumber())
  })

  test('T-CHK-010 the image of a snapshot is the widest derived WebP of at most 640 px under an HTTPS base, else none', ({
    assert,
  }) => {
    const keys = { 320: 'p/x/a-320.webp', 640: 'p/x/a-640.webp', 1280: 'p/x/a-1280.webp' }
    assert.equal(
      imageSnapshotUrl(keys, 'https://media.example.com/'),
      'https://media.example.com/p/x/a-640.webp'
    )
    assert.equal(
      imageSnapshotUrl({ 1280: 'p/x/a-1280.webp' }, 'https://media.example.com'),
      'https://media.example.com/p/x/a-1280.webp'
    )
    // `order_items_snapshot_check` takes only `https://`: a local object store, an unset base and no image give null.
    assert.isNull(imageSnapshotUrl(keys, 'http://localhost:8333/dev-public'))
    assert.isNull(imageSnapshotUrl(keys, ''))
    assert.isNull(imageSnapshotUrl(null, 'https://media.example.com'))
    assert.isNull(imageSnapshotUrl({}, 'https://media.example.com'))
  })
})
