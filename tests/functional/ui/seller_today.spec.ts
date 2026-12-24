import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { shopCash } from '#modules/orders/queries'
import { dayPlus, kathmanduDayOf, kathmanduDayStart } from '#shared/format/kathmandu'
import { insertAccountOrder } from '#tests/support/checkout'
import { send, signIn } from '#tests/support/courier_http'
import { randomIPv4, type Guest } from '#tests/support/identity'
import { html, SHARED_PROPS, visit } from '#tests/support/inertia_pages'
import {
  insertCodPayment,
  insertCourierAccount,
  insertOrderLine,
  insertPickupAddress,
  insertShop,
  insertShopOrder,
  insertUser,
} from '#tests/support/schema_rows'
import { addMember, createOwnerShop, setShopStatus } from '#tests/support/shops'
import { archiveDefault, productOf, variantOf } from '#tests/support/table_products'

/*
 * The seller's first page, "Today" (docs/01 FR-SHOP-017, proposed; 08 §2.5 root row; vendor
 * workspace part V2b), on real rows.
 *
 * - T-ORD-119: the period and channel of the address and what is refused; that every figure is the
 *   total of the list it opens (`sold`, `channel`, `from`, `to`); the cash to collect and collected,
 *   by how the parcel went; the sizes that sold most, with what is left of each now; the newest orders with
 *   a photo and no contact details; which part each role
 *   and shop status gets, and that another shop's day is in none of it (T-SEC-001, T-SEC-036).
 */
type Props = Record<string, any>
type Told = 'day' | 'sales' | 'cash' | 'best_sellers' | 'work' | 'recent_orders'

const TODAY = kathmanduDayOf(new Date())
// Noon in Nepal, `days` days ago: whole days only, so no test depends on the hour it runs at.
const noon = (days: number) =>
  new Date(kathmanduDayStart(dayPlus(TODAY, -days)).getTime() + 12 * 3_600_000)
const day = (days: number) => dayPlus(TODAY, -days)

const GOODS = 100000
const FEE = 10000
// Of the one line of a made-up order (`insertOrderLine`).
const UNITS = 2

const member = async (userId: string): Promise<Guest> => ({
  browser: await signIn(userId),
  ip: randomIPv4(),
})

async function world() {
  const shop = await createOwnerShop()
  const customerId = await insertUser()
  const owner = await signIn(shop.ownerId)
  const page = await member(shop.ownerId)
  const path = `/seller/${shop.slug}`

  const placed = async (
    placedAt: Date,
    options: {
      status?: 'awaiting_acceptance' | 'accepted' | 'cancelled'
      channel?: 'storefront' | 'marketplace' | null
      imageUrl?: string
      shopId?: string
    } = {}
  ) => {
    const order = await insertAccountOrder(customerId, [options.shopId ?? shop.shopId], {
      placedAt,
      imageUrl: options.imageUrl,
      purchaseChannel: options.channel === undefined ? 'storefront' : options.channel,
    })
    const [shopOrder] = order.shopOrders
    const status = options.status ?? 'accepted'
    if (status !== 'awaiting_acceptance') {
      await db
        .from('shop_orders')
        .where('id', shopOrder.id)
        .update(
          status === 'accepted'
            ? { status, accepted_at: placedAt }
            : { status, cancel_reason: 'customer_cancelled', cancelled_at: placedAt }
        )
    }
    return shopOrder
  }

  const collect = (shopOrderId: string, at: Date) =>
    db
      .from('payments')
      .where('shop_order_id', shopOrderId)
      .update({ status: 'collected', captured_minor: db.raw('amount_minor'), captured_at: at })

  const props = async (query = ''): Promise<Props> => {
    const view = await visit(page, path + query)
    if (view.status !== 200) throw new Error(`the page answered ${view.status}`)
    return view.page.props
  }

  const listTotal = async (query: Record<string, string>) => {
    const response = await send(
      owner,
      'GET',
      `/api/v1/seller/shops/${shop.slug}/orders?${new URLSearchParams(query)}`
    )
    if (response.status !== 200) throw new Error(`listShopOrders answered ${response.text}`)
    return response.body.meta.total as number
  }
  return { shop, owner, page, path, placed, collect, props, listTotal }
}

const rupees = (minor: number) => ({ amount_minor: minor, currency: 'NPR' })

test.group('T-ORD-119 the period in the address', () => {
  test('T-ORD-119 {label}')
    .with([
      { label: 'today without a word', query: '', from: 0, to: 0, before: [1, 1], by: 'hour' },
      {
        label: 'yesterday',
        query: '?period=yesterday',
        from: 1,
        to: 1,
        before: [2, 2],
        by: 'hour',
      },
      {
        label: 'the last 7 days',
        query: '?period=last_7_days',
        from: 6,
        to: 0,
        before: [13, 7],
        by: 'day',
      },
      {
        label: 'two dates',
        query: `?period=custom&from=${day(4)}&to=${day(2)}`,
        from: 4,
        to: 2,
        before: [7, 5],
        by: 'day',
      },
    ])
    .run(async ({ assert }, { query, from, to, before, by }) => {
      const w = await world()
      const { day: told } = await w.props(query)
      assert.equal(told.from, day(from))
      assert.equal(told.to, day(to))
      assert.equal(told.by, by)
      assert.equal(told.running, to === 0)
      assert.deepEqual(told.previous, {
        from: day(before[0]),
        to: day(before[1]),
        through_same_time: to === 0,
      })
      assert.equal(told.today, TODAY)
      assert.isNull(told.channel)
      assert.approximately(Date.parse(told.read_at), Date.now(), 60_000)
    })

  test('T-ORD-119 {label} is dropped from the address')
    .with([
      { label: 'a period that is none', query: '?period=year', to: '' },
      {
        label: 'a channel that is none',
        query: '?channel=shop&period=yesterday',
        to: '?period=yesterday',
      },
      { label: 'a date without its period', query: `?from=${day(3)}`, to: '' },
      { label: 'chosen dates with only one', query: `?period=custom&to=${day(1)}`, to: '' },
      {
        label: 'a day to come',
        query: `?period=custom&from=${day(1)}&to=${dayPlus(TODAY, 1)}`,
        to: '',
      },
      {
        label: 'dates the wrong way round',
        query: `?period=custom&from=${day(1)}&to=${day(2)}`,
        to: '',
      },
      { label: 'more than 92 days', query: `?period=custom&from=${day(92)}&to=${day(0)}`, to: '' },
    ])
    .run(async ({ assert }, { query, to }) => {
      const w = await world()
      // Followed to its end: what is left of the address is a page that opens.
      let path = w.path + query
      for (let hop = 0; hop < 4; hop++) {
        const response = await w.owner.request(path, { headers: { Accept: 'text/html' } })
        await response.arrayBuffer()
        if (response.status === 200) break
        assert.equal(response.status, 302, path)
        const next = new URL(response.headers.get('location') ?? '', 'http://localhost')
        path = next.pathname + next.search
      }
      assert.equal(path, w.path + to)
    })

  test('T-ORD-119 92 days are still a period', async ({ assert }) => {
    const w = await world()
    const { day: told } = await w.props(`?period=custom&from=${day(91)}&to=${day(0)}`)
    assert.equal(told.key, 'custom')
    assert.equal(told.from, day(91))
  })
})

test.group('T-ORD-119 the figures and the lists they open', () => {
  test('T-ORD-119 the figures of a period, the one before it, and their list agree', async ({
    assert,
  }) => {
    const w = await world()
    await w.placed(noon(1))
    await w.placed(noon(1), { channel: 'marketplace', status: 'awaiting_acceptance' })
    await w.placed(noon(1), { channel: null })
    await w.placed(noon(1), { status: 'cancelled' })
    await w.placed(noon(2))

    const { sales } = await w.props('?period=yesterday')
    assert.deepEqual(sales.totals, {
      orders: 3,
      units: 3 * UNITS,
      net_sales: rupees(3 * GOODS),
      average_order: rupees(GOODS),
    })
    assert.equal(sales.previous.orders, 1)
    assert.deepEqual(
      sales.buckets.map((bucket: Props) => [bucket.at, bucket.orders, bucket.net_sales]),
      [[`${day(1)}T12`, 3, rupees(3 * GOODS)]]
    )
    const range = { from: day(1), to: day(1) }
    assert.equal(await w.listTotal({ ...range, sold: 'true' }), 3)
    // Without `sold` the cancelled one is listed too.
    assert.equal(await w.listTotal(range), 4)

    for (const channel of ['storefront', 'marketplace', 'unknown']) {
      const one = await w.props(`?period=yesterday&channel=${channel}`)
      assert.equal(one.day.channel, channel)
      assert.equal(one.sales.totals.orders, 1, channel)
      assert.equal(await w.listTotal({ ...range, sold: 'true', channel }), 1, channel)
    }
  })

  test('T-ORD-119 a period without orders has no average, not a zero one', async ({ assert }) => {
    const w = await world()
    const { sales } = await w.props()
    assert.deepEqual(sales, {
      totals: { orders: 0, units: 0, net_sales: rupees(0), average_order: null },
      previous: { orders: 0, units: 0, net_sales: rupees(0), average_order: null },
      buckets: [],
    })
  })

  test('T-ORD-119 `sold` and `channel` take only their own values, and a cursor belongs to them', async ({
    assert,
  }) => {
    const w = await world()
    for (let n = 0; n < 2; n++) await w.placed(noon(1))
    const ask = (query: Record<string, string>) =>
      send(
        w.owner,
        'GET',
        `/api/v1/seller/shops/${w.shop.slug}/orders?${new URLSearchParams(query)}`
      )
    const refusedValues: [string, string][] = [
      ['sold', 'false'],
      ['channel', 'app'],
    ]
    for (const [field, value] of refusedValues) {
      const refused = await ask({ [field]: value })
      assert.equal(refused.status, 400, field)
      assert.equal(refused.body.errors[0].field, field)
    }
    const both = { sold: 'true', channel: 'storefront', limit: '1' }
    const first = await ask(both)
    const cursor = String(first.body.meta.next_cursor)
    const next = await ask({ ...both, cursor })
    assert.equal(next.status, 200, next.text)
    const others: Record<string, string>[] = [
      { sold: 'true' },
      { channel: 'storefront' },
      { sold: 'true', channel: 'marketplace' },
    ]
    for (const other of others) {
      const refused = await ask({ ...other, limit: '1', cursor })
      assert.equal(refused.status, 400, JSON.stringify(other))
      assert.equal(refused.body.errors[0].field, 'cursor')
    }
  })
})

test.group('T-ORD-119 the cash on delivery', () => {
  test('T-ORD-119 only accepted orders are still to be collected, whatever their day', async ({
    assert,
  }) => {
    const w = await world()
    await w.placed(noon(40))
    await w.placed(noon(1))
    await w.placed(noon(1), { status: 'awaiting_acceptance' })
    await w.placed(noon(1), { status: 'cancelled' })
    const paid = await w.placed(noon(1))
    await w.collect(paid.id, noon(1))
    const { cash } = await w.props('?period=yesterday')
    assert.deepEqual(cash.to_collect, { orders: 2, amount: rupees(2 * (GOODS + FEE)) })
  })

  test('T-ORD-119 cash is told by the day it was collected, and by how the parcel went', async ({
    assert,
  }) => {
    const w = await world()
    const accountId = await insertCourierAccount(w.shop.shopId)
    const addressId = await insertPickupAddress(w.shop.shopId)
    const collected = async (at: Date, courier: boolean) => {
      const order = await w.placed(noon(5))
      const parcel = {
        shop_order_id: order.id,
        shop_id: w.shop.shopId,
        status: 'shipped',
        shipped_at: noon(4),
        courier_name: 'Test Courier',
        attempt_count: 1,
      }
      await db.table('shipments').insert(
        courier
          ? {
              ...parcel,
              logistics_account_id: accountId,
              pickup_address_id: addressId,
              merchant_reference: `${order.number}-S1`,
              external_shipment_id: `TODAY-${order.number}`,
              booked_at: noon(4),
              cod_amount_minor: GOODS + FEE,
            }
          : parcel
      )
      await w.collect(order.id, at)
    }
    // The first and the last moment of the day before yesterday, and those just outside it.
    const start = kathmanduDayStart(day(2)).getTime()
    const end = kathmanduDayStart(day(1)).getTime()
    await collected(new Date(start), true)
    await collected(new Date(end - 1), true)
    await collected(noon(2), false)
    await collected(new Date(start - 1), false)
    await collected(new Date(end), true)
    const { cash, sales } = await w.props(`?period=custom&from=${day(2)}&to=${day(2)}`)
    assert.deepEqual(cash.collected_by_courier, rupees(2 * (GOODS + FEE)))
    assert.deepEqual(cash.collected_by_shop, rupees(GOODS + FEE))
    // Cash is not a sale of that day: the orders were placed three days before.
    assert.equal(sales.totals.orders, 0)
  })

  test('T-ORD-119 the channel picks the cash collected, and not the cash to collect', async ({
    assert,
  }) => {
    const w = await world()
    const kept = [
      ['storefront', 1],
      ['marketplace', 2],
      ['unknown', 3],
    ] as const
    for (const [channel, orders] of kept) {
      for (let made = 0; made < orders; made++) {
        const order = await w.placed(noon(3), { channel: channel === 'unknown' ? null : channel })
        await w.collect(order.id, noon(1))
      }
    }
    await w.placed(noon(1), { channel: 'marketplace' })
    const collected = async (query: string) => {
      const { cash } = await w.props(`?period=yesterday${query}`)
      assert.equal(cash.to_collect.orders, 1, query)
      return cash.collected_by_shop
    }
    assert.deepEqual(await collected(''), rupees(6 * (GOODS + FEE)))
    for (const [channel, orders] of kept) {
      const one = await collected(`&channel=${channel}`)
      assert.deepEqual(one, rupees(orders * (GOODS + FEE)), channel)
    }
  })

  test('T-ORD-119 a visit that asks for the figures alone gets only those', async ({ assert }) => {
    const w = await world()
    const { page } = await visit(w.page, w.path, {
      component: 'seller/overview',
      only: ['day', 'sales', 'cash'],
    })
    const parts = ['checklist', 'day', 'sales', 'cash', 'best_sellers', 'work', 'recent_orders']
    assert.deepEqual(
      parts.filter((part) => part in page.props),
      ['day', 'sales', 'cash']
    )
  })

  test('T-ORD-119 a cancelled booking does not make the shop’s own cash the courier’s', async ({
    assert,
  }) => {
    const w = await world()
    const accountId = await insertCourierAccount(w.shop.shopId)
    const addressId = await insertPickupAddress(w.shop.shopId)
    const order = await w.placed(noon(3))
    await db.table('shipments').insert({
      shop_order_id: order.id,
      shop_id: w.shop.shopId,
      status: 'cancelled',
      cancelled_at: noon(3),
      logistics_account_id: accountId,
      pickup_address_id: addressId,
      merchant_reference: `${order.number}-S1`,
      cod_amount_minor: GOODS + FEE,
    })
    await w.collect(order.id, noon(1))
    const { collected } = await shopCash({
      shopId: w.shop.shopId,
      from: kathmanduDayStart(day(1)),
      before: kathmanduDayStart(day(0)),
    })
    assert.deepEqual(collected, { byCourierMinor: 0, byShopMinor: GOODS + FEE })
  })
})

test.group('T-ORD-119 the newest orders', () => {
  test('T-ORD-119 the six newest as the list tells them, with a photo and no contact details', async ({
    assert,
  }) => {
    const w = await world()
    const photo = 'https://media.example.com/tee-240.webp'
    for (let days = 9; days > 1; days--) await w.placed(noon(days))
    const newest = await w.placed(noon(1), { imageUrl: photo, status: 'cancelled' })
    const { recent_orders: recent } = await w.props()
    const api = await send(
      w.owner,
      'GET',
      `/api/v1/seller/shops/${w.shop.slug}/orders?sort=created_desc`
    )
    assert.lengthOf(recent, 6)
    assert.deepEqual(recent, api.body.data.slice(0, 6))
    assert.equal(recent[0].number, newest.number)
    assert.equal(recent[0].lead_item.photo.src, photo)
    assert.isString(recent[0].lead_item.title)
    assert.isNull(recent[1].lead_item.photo)
    assert.notInclude(JSON.stringify(recent), '984')
  })
})

test.group('T-ORD-119 the best sellers', () => {
  test('T-ORD-119 the five sizes that sold most, as they are now, with what is left of each', async ({
    assert,
  }) => {
    const w = await world()
    const orders = []
    for (let made = 0; made < 6; made++) orders.push(await w.placed(noon(1)))
    // Six sizes of one order each; the first is bought once more.
    const lines = await db
      .from('order_items')
      .whereIn(
        'shop_order_id',
        orders.map((order) => order.id)
      )
      .orderBy('created_at')
      .select('variant_id', 'product_id')
    const [first, second] = lines
    const again = await insertShopOrder(w.shop.shopId, {
      status: 'accepted',
      created_at: noon(1),
      accepted_at: noon(1),
    })
    await insertOrderLine(again, {
      product_id: first.product_id,
      variant_id: first.variant_id,
      quantity: 7,
      line_subtotal_minor: 7 * 50000,
      line_total_minor: 7 * 50000,
    })
    await insertCodPayment(again, false)
    await db.from('products').where('id', first.product_id).update({ title: 'Its name today' })
    await db.table('inventory_items').insert([
      { variant_id: first.variant_id, shop_id: w.shop.shopId, on_hand: 7, reserved: 4 },
      { variant_id: second.variant_id, shop_id: w.shop.shopId, on_hand: 5, reserved: 0 },
    ])
    await db.from('shops').where('id', w.shop.shopId).update({ low_stock_threshold: 3 })
    const { best_sellers: best } = await w.props('?period=yesterday')
    assert.equal(best.low_stock_threshold, 3)
    assert.lengthOf(best.items, 5)
    const variant = await db.from('product_variants').where('id', first.variant_id).firstOrFail()
    assert.deepEqual(best.items[0], {
      variant_id: first.variant_id,
      title: 'Its name today',
      label: 'Default',
      is_default: true,
      sku: variant.sku,
      status: 'active',
      photo: null,
      units: 9,
      net_sales: rupees(450000),
      available: 3,
    })
    // Its page is where the row leads, and it opens.
    const opened = await visit(w.page, `${w.path}/inventory/${first.variant_id}`)
    assert.equal(opened.status, 200)
    const today = await w.props()
    assert.deepEqual(today.best_sellers.items, [])
  })
})

test.group('T-ORD-119 the products running low', () => {
  test('T-ORD-119 only products on sale count, as many as the list the line opens', async ({
    assert,
  }) => {
    const w = await world()
    const sized = async (
      title: string,
      onHand: number,
      status: 'published' | 'draft' = 'published'
    ) => {
      const id = await productOf(w.shop.shopId, title, { status })
      await archiveDefault(id)
      await variantOf(w.shop.shopId, id, { onHand })
    }
    await sized('Nearly gone', 1)
    await sized('Sold out', 0)
    await sized('Plenty', 40)
    // Nobody can buy a draft, so an empty one is not work for today.
    await sized('Not on sale yet', 0, 'draft')

    const props = await w.props()
    const low = props.work.items.find((item: Props) => item.kind === 'low_stock')
    assert.equal(low.count, 2)
    const list = await send(
      w.owner,
      'GET',
      `/api/v1/seller/shops/${w.shop.slug}/inventory?status=published&low_stock=true`
    )
    assert.equal(list.body.meta.total, low.count)

    // At the number the shop chose, and no longer at the one it started with.
    await db.from('shops').where('id', w.shop.shopId).update({ low_stock_threshold: 40 })
    const { work } = await w.props()
    assert.equal(work.items.find((item: Props) => item.kind === 'low_stock').count, 3)
  })
})

test.group('T-ORD-119 who gets what', () => {
  const EVERYTHING: Told[] = ['day', 'sales', 'cash', 'best_sellers', 'work', 'recent_orders']

  test('T-ORD-119 the {role} gets {parts} [T-SEC-030, T-SEC-036]')
    .with([
      { role: 'owner', parts: EVERYTHING, orders: true },
      { role: 'manager', parts: EVERYTHING, orders: true },
      { role: 'order_fulfiller', parts: ['day', 'work', 'recent_orders'], orders: true },
      { role: 'catalog_editor', parts: ['day', 'work'], orders: false },
      { role: 'viewer', parts: ['day', 'work', 'recent_orders'], orders: true },
    ])
    .run(async ({ assert }, { role, parts, orders }) => {
      const w = await world()
      await w.placed(noon(1))
      const userId = role === 'owner' ? w.shop.ownerId : await addMember(w.shop.shopId, role)
      const view = await visit(await member(userId), w.path)
      assert.equal(view.status, 200)
      const names = Object.keys(view.page.props).filter((name) => !SHARED_PROPS.has(name))
      assert.sameMembers(names, ['checklist', ...parts])
      const kinds = (view.page.props.work as Props).items.map((item: Props) => item.kind)
      assert.include(kinds, 'low_stock')
      assert.equal(kinds.includes('to_pack'), orders)
    })

  test('T-ORD-119 a shop that is {status} {mode} gets {parts}')
    .with([
      { status: 'pending_review' as const, mode: null, parts: ['day'] },
      { status: 'suspended' as const, mode: 'frozen' as const, parts: EVERYTHING },
      { status: 'suspended' as const, mode: 'fulfill_existing' as const, parts: EVERYTHING },
    ])
    .run(async ({ assert }, { status, mode, parts }) => {
      const w = await world()
      if (mode === null) await setShopStatus(w.shop.shopId, status)
      else await setShopStatus(w.shop.shopId, status, mode)
      const props = await w.props()
      const names = Object.keys(props).filter((name) => !SHARED_PROPS.has(name))
      assert.sameMembers(names, ['checklist', ...parts])
    })

  test('T-ORD-119 another shop’s orders and cash are in no part of the page [T-SEC-001]', async ({
    assert,
  }) => {
    const w = await world()
    const otherId = await insertShop()
    const theirs = await w.placed(noon(1), { shopId: otherId })
    const paid = await w.placed(noon(1), { shopId: otherId })
    await w.collect(paid.id, noon(1))
    const props = await w.props('?period=yesterday')
    assert.equal(props.sales.totals.orders, 0)
    assert.deepEqual(props.cash, {
      to_collect: { orders: 0, amount: rupees(0) },
      collected_by_courier: rupees(0),
      collected_by_shop: rupees(0),
    })
    assert.deepEqual(props.recent_orders, [])
    assert.deepEqual(props.best_sellers.items, [])
    assert.isTrue(props.work.items.every((item: Props) => item.count === 0))
    assert.notInclude(JSON.stringify(props), theirs.number)
  })

  test('T-ORD-119 the page is never stored, with a period too', async ({ assert }) => {
    const w = await world()
    const view = await html(w.page, `${w.path}?period=yesterday`)
    assert.equal(view.headers.get('cache-control'), 'private, no-store')
  })
})
