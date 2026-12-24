import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { salesCsv } from '#controllers/support/shop_report'
import { DomainError } from '#exceptions/domain_error'
import {
  deliveryOutcomes,
  orderOutcomes,
  saleLines,
  shopSales,
  sizeSales,
} from '#modules/orders/queries'
import { dayPlus, kathmanduDayOf, kathmanduDayStart } from '#shared/format/kathmandu'
import { signIn } from '#tests/support/courier_http'
import { randomIPv4 } from '#tests/support/identity'
import { ownProps, visit } from '#tests/support/inertia_pages'
import { placed, type Line, type Placed } from '#tests/support/placed_orders'
import { insertShop, insertVariant } from '#tests/support/schema_rows'
import { sellerWithParcels } from '#tests/support/seller_parcels'
import { addMember, createOwnerShop, setShopStatus } from '#tests/support/shops'
import { productOf, variantOf } from '#tests/support/table_products'

/*
 * The seller's reports and their CSV (docs/01 FR-SHOP-017, proposed; 06 §13.5 `exportShopSales`; 08
 * §2.5 `/reports`; vendor workspace part V6a), on real rows.
 *
 * - T-ORD-123: for one period and channel the first page, the report's totals, its rows, its products
 *   and the file say the same; what became of every order adds up; where the parcels are; the days of
 *   Nepal's clock; what the file holds and what it never does; what is refused, who may read it, and
 *   that another shop's sales are in none of it (T-SEC-001).
 */
type Props = Record<string, any>

const TODAY = kathmanduDayOf(new Date())
const day = (days: number) => dayPlus(TODAY, -days)
// A moment of Nepal's clock, `days` days ago: whole days only, so no test depends on its hour.
const moment = (days: number, hours: number, minutes = 0) =>
  new Date(kathmanduDayStart(day(days)).getTime() + (hours * 60 + minutes) * 60_000)
const noon = (days: number) => moment(days, 12).toISOString()
const windowOf = (from: number, to: number) => ({
  from: kathmanduDayStart(day(from)),
  before: kathmanduDayStart(day(to - 1)),
})
const rupees = (minor: number) => ({ amount_minor: minor, currency: 'NPR' })

// The cells of one line of the file (RFC 4180); no cell of these tests holds a line end.
function cellsOf(line: string) {
  const cells: string[] = []
  let rest = `${line},`
  while (rest !== '') {
    const [whole, quoted, plain] = /^(?:"((?:[^"]|"")*)"|([^",]*)),/.exec(rest) ?? []
    if (whole === undefined) throw new Error(`not a line of a CSV file: ${line}`)
    cells.push(quoted === undefined ? plain : quoted.replaceAll('""', '"'))
    rest = rest.slice(whole.length)
  }
  return cells
}

// The file as a program reads it: its rows by the names of its columns.
function rowsOf(csv: string) {
  const [columns, ...rows] = csv
    .replace(/^\uFEFF/, '')
    .trimEnd()
    .split('\r\n')
    .map(cellsOf)
  return rows.map((cells) => {
    if (cells.length !== columns.length) throw new Error(`a row of ${cells.length} cells`)
    return Object.fromEntries(columns.map((name, index) => [name, cells[index]]))
  })
}

const paisa = (rupeesText: string) => {
  const [whole, part] = rupeesText.split('.')
  return Number(whole) * 100 + Number(part)
}

async function world() {
  const shop = await createOwnerShop()
  const owner = { browser: await signIn(shop.ownerId), ip: randomIPv4() }
  const { shopId, slug } = shop
  const sell = (when: string, lines: Line[], options: Omit<Placed, 'at'> = {}) =>
    placed({ at: when, cash: 'to_collect', ...options }, [[shopId, lines]])

  const props = async (path: string): Promise<Props> => {
    const view = await visit(owner, `/seller/${slug}${path}`)
    if (view.status !== 200) throw new Error(`${path} answered ${view.status}`)
    return view.page.props
  }
  const csvPath = (query: Record<string, string>, of = slug) =>
    `/api/v1/seller/shops/${of}/reports/sales.csv?${new URLSearchParams(query)}`
  const file = async (query: Record<string, string>) => {
    const response = await owner.browser.request(csvPath(query))
    // `text()` takes the byte order mark away, and it must be there.
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await response.arrayBuffer())
    if (response.status !== 200) throw new Error(`the file answered ${response.status}: ${text}`)
    return { headers: response.headers, text, rows: rowsOf(text) }
  }
  return { shop, owner, sell, props, csvPath, file }
}

// A shop with every kind of sale: discounts, units gone, two channels, an ended order, another shop.
async function busyShop() {
  const w = await world()
  const other = await insertShop()
  const { shopId } = w.shop
  const kurta = await productOf(shopId, 'Kurta suruwal', { status: 'published' })
  const [small, large] = [await variantOf(shopId, kurta, {}), await variantOf(shopId, kurta, {})]
  const s = { productId: kurta, variantId: small }
  const l = { productId: kurta, variantId: large }
  const shawl = await insertVariant(shopId)
  await w.sell(moment(3, 0).toISOString(), [{ size: s, price: 99999, quantity: 3, discount: 100 }])
  await w.sell(noon(3), [{ size: l, price: 120050, quantity: 2, returned: 1, discount: 333 }], {
    channel: 'marketplace',
    status: 'completed',
  })
  await w.sell(noon(2), [{ size: shawl, price: 45000, quantity: 1, cancelled: 1 }])
  await w.sell(moment(2, 23, 59).toISOString(), [{ size: s, price: 99999, quantity: 1 }], {
    channel: null,
    status: 'awaiting_acceptance',
  })
  await w.sell(noon(2), [{ size: s, price: 99999, quantity: 5 }], { status: 'cancelled' })
  await w.sell(noon(1), [{ size: l, price: 120050, quantity: 9 }], { status: 'rejected' })
  // One order of two shops: each counts its own lines.
  await placed({ at: noon(1), channel: 'marketplace', cash: 'to_collect' }, [
    [other, [{ price: 777700, quantity: 4 }]],
    [shopId, [{ size: shawl, price: 45000, quantity: 2, discount: 1 }]],
  ])
  // Just outside the three days.
  await w.sell(moment(4, 23, 59).toISOString(), [{ price: 60000, quantity: 1 }])
  await w.sell(moment(0, 0).toISOString(), [{ price: 60000, quantity: 1 }])
  return { ...w, other, kurta, small, large, shawl }
}

test.group('T-ORD-123 the first page, the report and its file', () => {
  test('T-ORD-123 say the same for a period, on every channel', async ({ assert }) => {
    const w = await busyShop()
    const range = { from: day(3), to: day(1) }
    const seen: number[] = []
    for (const channel of [undefined, 'storefront', 'marketplace', 'unknown']) {
      const choice = { ...range, ...(channel ? { channel } : {}) }
      const query = new URLSearchParams({ period: 'custom', ...choice })
      const first = await w.props(`?${query}`)
      const report = await w.props(`/reports?${query}`)
      const { rows } = await w.file(choice)
      const { totals } = report
      const of = channel ?? 'every channel'
      assert.deepEqual(totals, first.sales.totals, of)
      seen.push(totals.net_sales.amount_minor)

      const sum = (list: Props[], pick: (one: Props) => number) =>
        list.reduce((total, one) => total + pick(one), 0)
      for (const by of ['day', 'week', 'month']) {
        const told = await w.props(`/reports?${query}&by=${by}`)
        assert.equal(told.by, by)
        assert.equal(
          sum(told.rows, (row) => row.orders),
          totals.orders,
          `${of} ${by}`
        )
        assert.equal(
          sum(told.rows, (row) => row.units),
          totals.units,
          `${of} ${by}`
        )
        assert.equal(
          sum(told.rows, (row) => row.net_sales.amount_minor),
          totals.net_sales.amount_minor,
          `${of} ${by}`
        )
      }
      assert.equal(
        sum(report.products, (product) => product.units),
        totals.units,
        of
      )
      assert.equal(
        sum(report.products, (product) => product.net_sales.amount_minor),
        totals.net_sales.amount_minor,
        of
      )
      assert.equal(
        sum(rows, (row) => paisa(row.net_sales_npr)),
        totals.net_sales.amount_minor,
        of
      )
      assert.equal(
        sum(rows, (row) => Number(row.units_sold)),
        totals.units,
        of
      )
      assert.equal(new Set(rows.map((row) => row.order_number)).size, totals.orders, of)
      assert.equal(report.outcomes.sold, totals.orders, of)
    }
    // 299,897 + 119,883 + 0 + 99,999 + 89,999 paisa: each channel is a part of the whole.
    assert.equal(seen[0], 609778)
    assert.equal(seen[1] + seen[2] + seen[3], seen[0])
    assert.isTrue(seen.every((amount) => amount > 0))
  })

  test('T-ORD-123 a row is a day of Nepal’s clock, the latest first, and one without a sale is there', async ({
    assert,
  }) => {
    const w = await world()
    await w.sell(moment(3, 23, 59).toISOString(), [{ price: 10000, quantity: 1 }])
    await w.sell(moment(2, 0).toISOString(), [{ price: 20000, quantity: 1 }])
    await w.sell(moment(2, 0, 1).toISOString(), [{ price: 20001, quantity: 1 }])
    const { rows, day: told } = await w.props(
      `/reports?period=custom&from=${day(3)}&to=${day(1)}&by=day`
    )
    assert.deepEqual([told.from, told.to], [day(3), day(1)])
    const none = { orders: 0, units: 0, net_sales: rupees(0), average_order: null }
    assert.deepEqual(rows, [
      { from: day(1), to: day(1), partial: false, ...none },
      {
        from: day(2),
        to: day(2),
        partial: false,
        orders: 2,
        units: 2,
        net_sales: rupees(40001),
        // Half up to a paisa.
        average_order: rupees(20001),
      },
      {
        from: day(3),
        to: day(3),
        partial: false,
        orders: 1,
        units: 1,
        net_sales: rupees(10000),
        average_order: rupees(10000),
      },
    ])
    const { rows: lines } = await w.file({ from: day(3), to: day(1) })
    assert.deepEqual(
      lines.map((line) => [line.placed_on, line.placed_at]),
      [
        [day(3), '23:59'],
        [day(2), '00:00'],
        [day(2), '00:01'],
      ]
    )
  })

  test('T-ORD-123 a product stands with its sizes, under its names of now', async ({ assert }) => {
    const w = await busyShop()
    await db.from('products').where('id', w.kurta).update({ title: 'Kurta set, red' })
    const { products } = await w.props(`/reports?period=custom&from=${day(3)}&to=${day(1)}`)
    assert.deepEqual(
      products.map((product: Props) => [product.product_id, product.units, product.net_sales]),
      [
        [w.kurta, 5, rupees(299897 + 99999 + 119883)],
        [w.shawl.productId, 2, rupees(89999)],
      ]
    )
    assert.equal(products[0].title, 'Kurta set, red')
    assert.deepEqual(
      products[0].sizes.map((size: Props) => [size.variant_id, size.units, size.is_default]),
      [
        [w.small, 4, false],
        [w.large, 1, false],
      ]
    )
    assert.isTrue(products[0].sizes.every((size: Props) => size.sku.startsWith('PT-')))
    // The order keeps the words it was placed with.
    const { rows } = await w.file({ from: day(3), to: day(1) })
    assert.isTrue(rows.every((row) => row.product === 'Kurta suruwal'))
  })
})

test.group('T-ORD-123 what became of the orders', () => {
  test('T-ORD-123 every order that reached the shop is sold, cancelled or rejected, with why', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const line = { price: 50000, quantity: 3 }
    const made: [Placed['status'], string | undefined, number][] = [
      ['awaiting_acceptance', undefined, 1],
      ['accepted', undefined, 2],
      ['completed', undefined, 1],
      ['cancelled', 'customer_cancelled', 2],
      ['cancelled', 'acceptance_timeout', 1],
      ['rejected', 'out_of_stock', 1],
      // Never reached the shop.
      ['awaiting_payment', undefined, 4],
    ]
    for (const [status, reason, orders] of made) {
      for (let n = 0; n < orders; n++) {
        await placed({ at: noon(1), status, reason }, [[shopId, [line]]])
      }
    }
    await placed({ at: noon(1) }, [[shopId, [{ ...line, rejected: 1, returned: 1 }, line]]])
    const filters = { shopId, ...windowOf(1, 1) }
    const told = await orderOutcomes(filters)
    assert.deepEqual(told, {
      placed: 9,
      sold: 5,
      cancelled: [
        { reason: 'customer_cancelled', orders: 2 },
        { reason: 'acceptance_timeout', orders: 1 },
      ],
      rejected: [{ reason: 'out_of_stock', orders: 1 }],
      unitsGone: 2,
      lines: 6,
    })
    const { totals } = await shopSales(filters, 'day')
    assert.equal(told.sold, totals.orders)
    assert.lengthOf(await saleLines(filters, 100), told.lines)
  })

  test('T-ORD-123 a period without an order says none, and no file is too long for it', async ({
    assert,
  }) => {
    const w = await world()
    const told = ownProps({ component: '', url: '', props: await w.props('/reports') })
    assert.deepEqual(told.totals, {
      orders: 0,
      units: 0,
      net_sales: rupees(0),
      average_order: null,
    })
    assert.deepEqual(told.products, [])
    assert.deepEqual(told.outcomes, {
      placed: 0,
      sold: 0,
      cancelled: [],
      rejected: [],
      units_gone: 0,
    })
    assert.isFalse(told.csv_too_long)
    const { rows, text } = await w.file({ from: day(1), to: day(1) })
    assert.deepEqual(rows, [])
    assert.match(text, /^\uFEFForder_number,[a-z_,]+\r\n$/)
  })

  test('T-ORD-123 the parcels of the orders of the period stand at the steps of the delivery queue', async ({
    assert,
  }) => {
    const { shop, accepted, parcelAgain, list } = await sellerWithParcels()
    await accepted('packed', 'manual')
    await accepted('booked', 'courier')
    await accepted('shipped', 'courier')
    await accepted('delivery_failed', 'manual')
    await accepted('returning', 'courier')
    await accepted('delivered', 'manual')
    const second = await accepted('delivered', 'courier')
    await db.from('shipments').where('id', second.shipmentId).update({ attempt_count: 2 })
    // A cancelled booking is no parcel any more; the one after it is.
    await parcelAgain(await accepted('cancelled', 'courier'), 'shipped')
    // Placed the day before.
    await accepted('delivered', 'manual', { placedAt: new Date('2026-12-09T18:14:59Z') })
    const filters = {
      shopId: shop.shopId,
      from: new Date('2026-12-09T18:15:00Z'),
      before: new Date('2026-12-10T18:15:00Z'),
    }
    const { steps, deliveredAtFirst } = await deliveryOutcomes(filters)
    const { total: onTheWay } = await list({ parcel: 'on_the_way' })
    assert.deepEqual(steps, {
      to_pack: 0,
      ready_for_pickup: 2,
      booking_problem: 0,
      on_the_way: 2,
      delivery_failed: 1,
      returning: 1,
      delivered: 2,
      returned: 0,
    })
    assert.equal(deliveredAtFirst, 1)
    // The orders list finds as many on the way, by the same words.
    assert.equal(onTheWay, steps.on_the_way)
  })
})

test.group('T-ORD-123 the file', () => {
  test('T-ORD-123 a line is what was ordered, what left and what the rest cost', async ({
    assert,
  }) => {
    const w = await world()
    const [order] = await w.sell(moment(2, 9, 5).toISOString(), [
      { price: 120050, quantity: 3, discount: 1000, cancelled: 1, returned: 1 },
    ])
    const [gone] = await w.sell(noon(1), [{ price: 5000, quantity: 1, returned: 1 }], {
      channel: null,
    })
    const { headers, text, rows } = await w.file({ from: day(2), to: day(1) })
    assert.equal(headers.get('content-type'), 'text/csv; charset=utf-8')
    assert.equal(
      headers.get('content-disposition'),
      `attachment; filename="${w.shop.slug}-sales-${day(2)}-to-${day(1)}.csv"`
    )
    assert.equal(headers.get('cache-control'), 'private, no-store')
    assert.isTrue(
      text.startsWith('\uFEFForder_number,placed_on,placed_at,channel,product,size,sku,')
    )
    assert.deepEqual(rows, [
      {
        order_number: order.number,
        placed_on: day(2),
        placed_at: '09:05',
        channel: 'storefront',
        product: 'Kurta suruwal',
        size: '',
        sku: 'KS-001',
        unit_price_npr: '1200.50',
        units_ordered: '3',
        units_gone: '2',
        units_sold: '1',
        discount_npr: '10.00',
        // 359,150 less two units of it, 239,433 half up.
        net_sales_npr: '1197.17',
      },
      {
        order_number: gone.number,
        placed_on: day(1),
        placed_at: '12:00',
        channel: 'unknown',
        product: 'Kurta suruwal',
        size: '',
        sku: 'KS-001',
        unit_price_npr: '50.00',
        units_ordered: '1',
        units_gone: '1',
        units_sold: '0',
        discount_npr: '0.00',
        net_sales_npr: '0.00',
      },
    ])
  })

  test('T-ORD-123 it holds nothing of the customer, and no text a spreadsheet would work out', async ({
    assert,
  }) => {
    const w = await world()
    const names = {
      title: '=HYPERLINK("https://example.com","Kurta, red")',
      size: 'साइज M',
      sku: '-1+1',
    }
    await w.sell(noon(1), [{ price: 5000, quantity: 1, names }])
    const { text, rows } = await w.file({ from: day(1), to: day(1) })
    assert.equal(rows[0].product, `'=HYPERLINK("https://example.com","Kurta, red")`)
    assert.equal(rows[0].size, 'साइज M')
    assert.equal(rows[0].sku, "'-1+1")
    const [head] = text.split('\r\n')
    assert.notMatch(head, /customer|recipient|phone|email|address|note/)
    assert.lengthOf(head.split(','), 13)
  })

  test('T-ORD-123 a file has an end: more lines than it takes are refused, not cut', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const line = { price: 5000, quantity: 1 }
    await placed({ at: noon(1) }, [[shopId, [line, line, line]]])
    const filters = { shopId, ...windowOf(1, 1) }
    assert.lengthOf(rowsOf(await salesCsv(filters, 3)), 3)
    const refused = await salesCsv(filters, 2).then(
      () => null,
      (error: unknown) => error
    )
    if (!(refused instanceof DomainError)) throw new Error('the file was not refused')
    assert.equal(refused.problemCode, 'INVALID_QUERY_PARAMETER')
    assert.match(refused.options.detail ?? '', /at most 2 lines/)
  })

  test('T-ORD-123 it is asked for by its days: {label} is refused')
    .with([
      { label: 'no first day', query: { to: day(1) }, field: 'from' },
      { label: 'no last day', query: { from: day(1) }, field: 'to' },
      { label: 'a day to come', query: { from: day(1), to: day(-1) }, field: 'to' },
      { label: 'the wrong way round', query: { from: day(1), to: day(2) }, field: 'to' },
      { label: '367 days', query: { from: day(366), to: day(0) }, field: 'from' },
      { label: 'a word for a period', query: { period: 'today' }, field: 'period' },
      {
        label: 'a channel that is none',
        query: { from: day(1), to: day(1), channel: 'shop' },
        field: 'channel',
      },
    ])
    .run(async ({ assert }, { query, field }) => {
      const w = await world()
      const response = await w.owner.browser.request(
        w.csvPath(query as unknown as Record<string, string>)
      )
      const body = (await response.json()) as Props
      assert.equal(response.status, 400)
      assert.equal(body.code, 'INVALID_QUERY_PARAMETER')
      assert.equal(body.errors[0].field, field)
    })

  test('T-ORD-123 a year is a file, a leap year too', async ({ assert }) => {
    const w = await world()
    const { rows } = await w.file({ from: day(365), to: day(0) })
    assert.deepEqual(rows, [])
  })
})

test.group('T-ORD-123 who reads the reports', () => {
  test('T-ORD-123 the owner and a manager, and no other role', async ({ assert }) => {
    const w = await world()
    const range = { from: day(1), to: day(1) }
    for (const role of ['manager', 'catalog_editor', 'order_fulfiller', 'viewer']) {
      const browser = await signIn(await addMember(w.shop.shopId, role))
      const may = role === 'manager'
      const file = await browser.request(w.csvPath(range))
      await file.arrayBuffer()
      assert.equal(file.status, may ? 200 : 403, role)
      const page = await browser.request(`/seller/${w.shop.slug}/reports`, {
        headers: { Accept: 'text/html' },
      })
      await page.arrayBuffer()
      assert.equal(page.status, may ? 200 : 403, role)
    }
  })

  test('T-ORD-123 another shop’s owner finds neither, and a closed gate shuts both', async ({
    assert,
  }) => {
    const w = await busyShop()
    const range = { from: day(3), to: day(1) }
    const stranger = await createOwnerShop()
    const browser = await signIn(stranger.ownerId)
    for (const path of [w.csvPath(range), `/seller/${w.shop.slug}/reports`]) {
      const response = await browser.request(path, { headers: { Accept: '*/*' } })
      await response.arrayBuffer()
      assert.equal(response.status, 404, path)
    }
    // Their own file has nothing of this shop's.
    const own = await browser.request(w.csvPath(range, stranger.slug))
    assert.deepEqual(rowsOf(await own.text()), [])

    await setShopStatus(w.shop.shopId, 'pending_review')
    const refused = await w.owner.browser.request(w.csvPath(range))
    assert.equal(refused.status, 403)
    const { code } = (await refused.json()) as Props
    assert.equal(code, 'SHOP_NOT_ACTIVE')
  })

  test('T-ORD-123 the page opens on this month, takes up to a year, and drops what it does not know', async ({
    assert,
  }) => {
    const w = await world()
    const told = await w.props('/reports')
    assert.deepEqual(
      [told.day.key, told.day.from, told.day.to, told.by],
      ['this_month', `${TODAY.slice(0, 7)}-01`, TODAY, 'day']
    )
    const year = await w.props(`/reports?period=custom&from=${day(365)}&to=${day(0)}`)
    assert.equal(year.by, 'month')
    for (const [query, left] of [
      ['?by=year&channel=marketplace', '?channel=marketplace'],
      [`?period=custom&from=${day(366)}&to=${day(0)}`, ''],
      ['?sort=units', ''],
    ]) {
      let path = `/seller/${w.shop.slug}/reports${query}`
      for (let hop = 0; hop < 4; hop++) {
        const response = await w.owner.browser.request(path, { headers: { Accept: 'text/html' } })
        await response.arrayBuffer()
        if (response.status === 200) break
        assert.equal(response.status, 302, path)
        const next = new URL(response.headers.get('location') ?? '', 'http://localhost')
        path = next.pathname + next.search
      }
      assert.equal(path, `/seller/${w.shop.slug}/reports${left}`)
    }
  })

  test('T-ORD-123 every size that sold is counted once, and one that only came back is not named', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const size = await insertVariant(shopId)
    const back = await insertVariant(shopId)
    await placed({ at: noon(1) }, [
      [
        shopId,
        [
          { size, price: 5000, quantity: 2 },
          { size: back, price: 5000, quantity: 1, returned: 1 },
        ],
      ],
    ])
    await placed({ at: noon(1) }, [[shopId, [{ size, price: 7000, quantity: 1 }]]])
    assert.deepEqual(await sizeSales({ shopId, ...windowOf(1, 1) }), [
      { ...size, units: 3, netSalesMinor: 17000 },
    ])
  })
})
