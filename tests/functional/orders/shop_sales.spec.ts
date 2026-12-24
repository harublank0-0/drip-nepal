import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import {
  bestSellers,
  shopSales,
  unitsSoldOf,
  type SalesChannel,
  type SizeSales,
} from '#modules/orders/queries'
import { amountOfUnits } from '#modules/pricing/queries'
import {
  insertOrder,
  insertOrderLine,
  insertShop,
  insertVariant,
  shopOrderValues,
} from '#tests/support/schema_rows'

/*
 * What a shop sold (docs/01 FR-SHOP-017, proposed; vendor workspace part V1): the one calculation
 * behind the dashboard, the reports and their CSV, on real rows.
 *
 * - T-ORD-117: which orders, units and amounts count, on which day of Nepal's clock, by channel,
 *   and never another shop's.
 * - T-ORD-122 (part V5): the same lines by size, so what every size sold adds up to those totals;
 *   which sizes sold most, and how many units of a size went since a day.
 */
type Line = {
  // The size bought; one of its own unless given.
  size?: { productId: string; variantId: string }
  price: number
  quantity: number
  discount?: number
  rejected?: number
  cancelled?: number
  returned?: number
}

type Placed = {
  at: string
  status?: string
  channel?: 'storefront' | 'marketplace' | null
}

// The columns `shop_orders` wants beside each status (its CHECKs, 04a §11.2).
const STATUS: Record<string, (at: Date) => Record<string, unknown>> = {
  awaiting_payment: () => ({ acceptance_due_at: null }),
  awaiting_acceptance: () => ({}),
  accepted: (at) => ({ accepted_at: at }),
  completed: (at) => ({ accepted_at: at, completed_at: at }),
  cancelled: (at) => ({ cancel_reason: 'customer_cancelled', cancelled_at: at }),
  rejected: (at) => ({ rejection_reason: 'out_of_stock', rejected_at: at }),
}

const DAY = { from: new Date('2026-12-09T18:15:00Z'), before: new Date('2026-12-10T18:15:00Z') }

// One order with a shop order for each shop of `lines`, placed at `at`, with a delivery fee.
async function placed(options: Placed, lines: [shopId: string, lines: Line[]][]) {
  const at = new Date(options.at)
  const order = await insertOrder({
    placed_at: at,
    purchase_channel: options.channel === undefined ? 'storefront' : options.channel,
  })
  const status = options.status ?? 'accepted'
  for (const [index, [shopId, items]] of lines.entries()) {
    const subtotal = items.reduce((total, line) => total + line.price * line.quantity, 0)
    const discount = items.reduce((total, line) => total + (line.discount ?? 0), 0)
    const number = `${order.number}-${index + 1}`
    const [row] = await db
      .table('shop_orders')
      .insert(
        shopOrderValues(order.id, shopId, number, {
          status,
          created_at: at,
          items_subtotal_minor: subtotal,
          discount_minor: discount,
          shipping_fee_minor: 15000,
          total_minor: subtotal + 15000 - discount,
          commission_total_minor: 0,
          ...STATUS[status](at),
        })
      )
      .returning('id')
    const ref = { id: row.id, orderId: order.id, shopId, number, customerUserId: '' }
    for (const line of items) {
      await insertOrderLine(ref, {
        ...(line.size ? { product_id: line.size.productId, variant_id: line.size.variantId } : {}),
        unit_price_minor: line.price,
        quantity: line.quantity,
        line_subtotal_minor: line.price * line.quantity,
        discount_minor: line.discount ?? 0,
        line_total_minor: line.price * line.quantity - (line.discount ?? 0),
        rejected_quantity: line.rejected ?? 0,
        cancelled_quantity: line.cancelled ?? 0,
        returned_quantity: line.returned ?? 0,
        commission_minor: 0,
      })
    }
  }
}

const day = (shopId: string, channel?: SalesChannel) =>
  shopSales({ shopId, ...DAY, channel }, 'day')

async function dayTotals(shopId: string, channel?: SalesChannel) {
  const { totals } = await day(shopId, channel)
  return totals
}

test.group('Orders | what a shop sold', () => {
  test('T-ORD-117 no sale is no average, never a zero one', async ({ assert }) => {
    const { totals, buckets } = await day(await insertShop())
    assert.deepEqual(totals, { orders: 0, units: 0, netSalesMinor: 0, averageOrderMinor: null })
    assert.deepEqual(buckets, [])
  })

  test('T-ORD-117 merchandise after discounts, without the delivery fee, and the average half up', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    await placed({ at: '2026-12-10T04:00:00Z' }, [
      [
        shopId,
        [
          { price: 129950, quantity: 3 },
          { price: 65000, quantity: 1, discount: 5000 },
        ],
      ],
    ])
    await placed({ at: '2026-12-10T05:00:00Z', status: 'awaiting_acceptance' }, [
      [shopId, [{ price: 33333, quantity: 1 }]],
    ])
    const { totals } = await day(shopId)
    assert.deepEqual(totals, {
      orders: 2,
      units: 5,
      netSalesMinor: 389850 + 60000 + 33333,
      // 241,591.5 paisa.
      averageOrderMinor: 241592,
    })
  })

  test('T-ORD-117 cancelled, rejected and unpaid orders do not count; a returned one is an order of no units', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const one = [[shopId, [{ price: 50000, quantity: 2 }]]] as [string, Line[]][]
    for (const status of ['awaiting_payment', 'cancelled', 'rejected']) {
      await placed({ at: '2026-12-10T04:00:00Z', status }, one)
    }
    assert.deepEqual(await dayTotals(shopId), {
      orders: 0,
      units: 0,
      netSalesMinor: 0,
      averageOrderMinor: null,
    })
    for (const status of ['awaiting_acceptance', 'accepted', 'completed']) {
      await placed({ at: '2026-12-10T04:00:00Z', status }, one)
    }
    await placed({ at: '2026-12-10T04:00:00Z', status: 'completed' }, [
      [shopId, [{ price: 50000, quantity: 2, returned: 2 }]],
    ])
    assert.deepEqual(await dayTotals(shopId), {
      orders: 4,
      units: 6,
      netSalesMinor: 300000,
      averageOrderMinor: 75000,
    })
  })

  test('T-ORD-117 units gone from a line lower the day it was placed, by the one rounding rule', async ({
    assert,
  }) => {
    // Totals that do not divide by their quantity, with every way a unit leaves a line. The even
    // quantities give exact halves, where half up differs from half down and from half even.
    const lines: Line[] = []
    for (const [price, quantity, discount] of [
      [33333, 7, 0],
      [33333, 7, 1],
      [7, 7, 3],
      [3, 2, 1], // 5 paisa for two
      [4, 2, 1], // 7 paisa for two
      [10001, 4, 2], // 40,002 paisa for four
    ]) {
      for (let gone = 0; gone <= quantity; gone++) {
        const rejected = Math.floor(gone / 3)
        const cancelled = Math.floor((gone - rejected) / 2)
        lines.push({
          price,
          discount,
          quantity,
          rejected,
          cancelled,
          returned: gone - rejected - cancelled,
        })
      }
    }
    let expected = 0
    let units = 0
    for (const line of lines) {
      const shopId = await insertShop()
      await placed({ at: '2026-12-10T04:00:00Z' }, [[shopId, [line]]])
      const gone = line.rejected! + line.cancelled! + line.returned!
      const total = line.price * line.quantity - line.discount!
      const net = total - amountOfUnits({ lineTotalMinor: total, quantity: line.quantity }, gone)
      const { totals } = await day(shopId)
      const kept = line.quantity - gone
      assert.deepEqual([totals.units, totals.netSalesMinor], [kept, net], JSON.stringify(line))
      expected += net
      units += kept
    }
    // The same lines in one order: rounded line by line, then added.
    const together = await insertShop()
    await placed({ at: '2026-12-10T04:00:00Z' }, [[together, lines]])
    const { totals } = await day(together)
    assert.deepEqual([totals.orders, totals.units, totals.netSalesMinor], [1, units, expected])
  })

  test("T-ORD-117 a day starts and ends at midnight in Nepal, and an hour is an hour of Nepal's clock", async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const sale = [[shopId, [{ price: 100, quantity: 1 }]]] as [string, Line[]][]
    for (const at of [
      '2026-12-09T18:14:59.999Z', // 9 December, 23:59 in Nepal
      '2026-12-09T18:15:00.000Z', // 10 December, 00:00
      '2026-12-10T03:14:59.999Z', // 08:59
      '2026-12-10T03:15:00.000Z', // 09:00
      '2026-12-10T18:14:59.999Z', // 23:59
      '2026-12-10T18:15:00.000Z', // 11 December, 00:00
    ]) {
      await placed({ at }, sale)
    }
    const hours = await shopSales({ shopId, ...DAY }, 'hour')
    assert.deepEqual(
      hours.buckets.map((bucket) => [bucket.at, bucket.orders]),
      [
        ['2026-12-10T00', 1],
        ['2026-12-10T08', 1],
        ['2026-12-10T09', 1],
        ['2026-12-10T23', 1],
      ]
    )
    assert.equal(hours.totals.orders, 4)
    const days = await shopSales(
      { shopId, from: new Date('2026-12-08T18:15:00Z'), before: new Date('2026-12-11T18:15:00Z') },
      'day'
    )
    assert.deepEqual(
      days.buckets.map((bucket) => [bucket.at, bucket.orders, bucket.netSalesMinor]),
      [
        ['2026-12-09', 1, 100],
        ['2026-12-10', 4, 400],
        ['2026-12-11', 1, 100],
      ]
    )
    // One calculation: the day's own figures are the ones inside a longer period.
    assert.deepEqual(await dayTotals(shopId), hours.totals)
  })

  test("T-ORD-117 in an order of several shops each counts its own lines, and nobody another's", async ({
    assert,
  }) => {
    const [mine, theirs, none] = [await insertShop(), await insertShop(), await insertShop()]
    await placed({ at: '2026-12-10T04:00:00Z' }, [
      [mine, [{ price: 129950, quantity: 2 }]],
      [theirs, [{ price: 459900, quantity: 1 }]],
    ])
    const figures = async (shopId: string) => {
      const { totals } = await day(shopId)
      return [totals.orders, totals.units, totals.netSalesMinor]
    }
    assert.deepEqual(await figures(mine), [1, 2, 259900])
    assert.deepEqual(await figures(theirs), [1, 1, 459900])
    assert.deepEqual(await figures(none), [0, 0, 0])
  })

  test('T-ORD-117 the channels add up to the whole, and an unrecorded one stays unknown', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    for (const [channel, price] of [
      ['storefront', 100],
      ['storefront', 200],
      ['marketplace', 1000],
      [null, 10000],
    ] as const) {
      await placed({ at: '2026-12-10T04:00:00Z', channel }, [[shopId, [{ price, quantity: 1 }]]])
    }
    const net = async (channel?: SalesChannel) => {
      const { netSalesMinor } = await dayTotals(shopId, channel)
      return netSalesMinor
    }
    assert.deepEqual(
      [await net('storefront'), await net('marketplace'), await net('unknown'), await net()],
      [300, 1000, 10000, 11300]
    )
  })
})

test.group('Orders | what each size sold', () => {
  const best = (shopId: string, limit = 5, channel?: SalesChannel) =>
    bestSellers({ shopId, ...DAY, channel }, limit)
  const plain = (sizes: SizeSales[]) =>
    sizes.map(({ variantId, units, netSalesMinor }) => [variantId, units, netSalesMinor])

  test('T-ORD-122 most units first, then what brought in more, and the sizes add up to the day', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const [red, blue, dear, few] = [
      await insertVariant(shopId),
      await insertVariant(shopId),
      await insertVariant(shopId),
      await insertVariant(shopId),
    ]
    await placed({ at: '2026-12-10T04:00:00Z' }, [
      [
        shopId,
        [
          { size: red, price: 10000, quantity: 3 },
          { size: blue, price: 20000, quantity: 2, discount: 1001 },
          { size: dear, price: 90000, quantity: 4 },
        ],
      ],
    ])
    await placed({ at: '2026-12-10T05:00:00Z', status: 'awaiting_acceptance' }, [
      [
        shopId,
        [
          { size: blue, price: 20000, quantity: 2 },
          { size: few, price: 500000, quantity: 1 },
        ],
      ],
    ])
    const sold = await best(shopId)
    assert.deepEqual(plain(sold), [
      [dear.variantId, 4, 360000],
      [blue.variantId, 4, 78999],
      [red.variantId, 3, 30000],
      [few.variantId, 1, 500000],
    ])
    const { units, netSalesMinor } = await dayTotals(shopId)
    assert.equal(
      sold.reduce((total, size) => total + size.units, 0),
      units
    )
    assert.equal(
      sold.reduce((total, size) => total + size.netSalesMinor, 0),
      netSalesMinor
    )
    assert.deepEqual(plain(await best(shopId, 2)), plain(sold).slice(0, 2))
  })

  test('T-ORD-122 units that were cancelled or came back are not sold, and a size with none left out', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const [kept, gone] = [await insertVariant(shopId), await insertVariant(shopId)]
    await placed({ at: '2026-12-10T04:00:00Z', status: 'completed' }, [
      [
        shopId,
        [
          { size: kept, price: 10000, quantity: 5, cancelled: 1, returned: 2 },
          { size: gone, price: 10000, quantity: 2, returned: 2 },
        ],
      ],
    ])
    await placed({ at: '2026-12-10T05:00:00Z', status: 'cancelled' }, [
      [shopId, [{ size: gone, price: 10000, quantity: 9 }]],
    ])
    assert.deepEqual(plain(await best(shopId)), [[kept.variantId, 2, 20000]])
    const units = await unitsSoldOf(shopId, [kept.variantId, gone.variantId], DAY)
    assert.deepEqual([...units], [[kept.variantId, 2]])
  })

  test('T-ORD-122 only the period, the channel and this shop [T-SEC-001]', async ({ assert }) => {
    const [shopId, otherId] = [await insertShop(), await insertShop()]
    const [mine, theirs] = [await insertVariant(shopId), await insertVariant(otherId)]
    const line = (size: typeof mine, quantity: number): Line => ({ size, price: 10000, quantity })
    // One order of two shops, inside the day; and the moments just outside it, midnight in Nepal.
    await placed({ at: '2026-12-09T18:15:00Z', channel: 'marketplace' }, [
      [shopId, [line(mine, 1)]],
      [otherId, [line(theirs, 8)]],
    ])
    await placed({ at: '2026-12-10T18:14:59Z' }, [[shopId, [line(mine, 2)]]])
    await placed({ at: '2026-12-09T18:14:59Z' }, [[shopId, [line(mine, 4)]]])
    await placed({ at: '2026-12-10T18:15:00Z' }, [[shopId, [line(mine, 4)]]])
    assert.deepEqual(plain(await best(shopId)), [[mine.variantId, 3, 30000]])
    assert.deepEqual(plain(await best(shopId, 5, 'marketplace')), [[mine.variantId, 1, 10000]])
    assert.deepEqual(plain(await best(shopId, 5, 'unknown')), [])
    // Another shop's size sold here is not a question this shop can ask.
    const units = await unitsSoldOf(shopId, [mine.variantId, theirs.variantId], DAY)
    assert.deepEqual([...units], [[mine.variantId, 3]])
    assert.deepEqual([...(await unitsSoldOf(shopId, [], DAY))], [])
  })
})
