import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { shopOrderCounts } from '#modules/orders/queries'
import { insertAccountOrder } from '#tests/support/checkout'
import { insertEncryptedPickupAddress, insertNcmAccount } from '#tests/support/courier'
import { send, signIn } from '#tests/support/courier_http'
import { insertShop, insertUser } from '#tests/support/schema_rows'
import { createOwnerShop, setShopStatus } from '#tests/support/shops'

/*
 * What the seller's orders table asks of `listShopOrders` (docs/06 §6.2, §6.3; 08 §7.2): a
 * search by the order's number, its parcel's or the end of the customer's phone, the sorts of its
 * column headers, the page before as well as the next one, and the counts of its tabs. The list
 * itself (who may read it, its rows, `status`, `late` and the dates) is
 * tests/functional/orders/shop_orders.spec.ts, and the paging rule over a plain list
 * tests/unit/platform/list_page.spec.ts.
 *
 * - T-ORD-116: the search, the sorts, the counts and the total; every test has another shop
 *   whose orders would match, and none of them ever shows in a row, a count or a total
 *   (T-SEC-001).
 * - T-API-016: `prev_cursor` and `next_cursor`, there and back again.
 */
const listPath = (slug: string) => `/api/v1/seller/shops/${slug}/orders`

const HOUR = 60 * 60 * 1000
const hoursAgo = (hours: number) => new Date(Date.now() - hours * HOUR)
const daysAgo = (days: number) => hoursAgo(days * 24)

type OrderOptions = {
  number?: string
  shippingMinor?: number
  acceptanceDueAt?: Date
  estMaxDays?: number
  paymentMethod?: 'cod' | 'esewa'
}

type ListBody = {
  data: { number: string }[]
  meta: {
    limit: number
    next_cursor: string | null
    prev_cursor: string | null
    total: number
    total_is_capped: boolean
    status_counts: Record<string, { count: number; is_capped: boolean }>
  }
}

async function orderOf(shopId: string, placedAt: Date, options: OrderOptions = {}) {
  const order = await insertAccountOrder(await insertUser(), [shopId], { placedAt, ...options })
  return order.shopOrders[0]
}

async function sellerShop() {
  const shop = await createOwnerShop()
  const owner = await signIn(shop.ownerId)
  const list = async (query: Record<string, string> = {}): Promise<ListBody> => {
    const response = await send(
      owner,
      'GET',
      `${listPath(shop.slug)}?${new URLSearchParams(query)}`
    )
    if (response.status !== 200) throw new Error(`listShopOrders answered ${response.text}`)
    return response.body as ListBody
  }
  return { shop, owner, list }
}

const numbersOf = (body: ListBody) => body.data.map((row) => row.number)

// Each tab's number, as the page prints it.
const countsOf = (body: ListBody) =>
  Object.fromEntries(
    Object.entries(body.meta.status_counts).map(([status, tab]) => [status, tab.count])
  )

async function accept(shopOrderId: string) {
  await db
    .from('shop_orders')
    .where('id', shopOrderId)
    .update({ status: 'accepted', accepted_at: new Date() })
}

async function reject(shopOrderId: string) {
  await db
    .from('shop_orders')
    .where('id', shopOrderId)
    .update({ status: 'rejected', rejection_reason: 'out_of_stock', rejected_at: new Date() })
}

test.group('T-ORD-116 the search of the orders table', () => {
  test("T-ORD-116 q finds a shop order by the start of its number, and never another shop's [T-SEC-001]", async ({
    assert,
  }) => {
    const { shop, list } = await sellerShop()
    const first = await orderOf(shop.shopId, hoursAgo(1), { number: 'DN-ZT7K3M9' })
    const second = await orderOf(shop.shopId, hoursAgo(2), { number: 'DN-ZT7K4AB' })
    const third = await orderOf(shop.shopId, hoursAgo(3), { number: 'DN-ZX00001' })
    await orderOf(await insertShop(), hoursAgo(1), { number: 'DN-ZT7K3AA' })

    const found = async (q: string) => numbersOf(await list({ q }))
    assert.deepEqual(await found('DN-ZT7K'), [first.number, second.number])
    assert.deepEqual(await found('DN-ZT7K3'), [first.number])
    // The whole number of the order, and of the package.
    assert.deepEqual(await found('DN-ZT7K3M9'), [first.number])
    assert.deepEqual(await found(first.number), [first.number])
    // As people type it: without `DN-`, in small letters, with a space at the end.
    assert.deepEqual(await found('zt7k3'), [first.number])
    assert.deepEqual(await found('dn-zx '), [third.number])
    // Every number starts with these.
    assert.lengthOf(await found('dn'), 3)
    assert.lengthOf(await found('DN-'), 3)
    // The start of the number only, and no pattern: `%` and `_` stand for themselves.
    assert.deepEqual(await found('T7K3'), [])
    assert.deepEqual(await found('%'), [])
    assert.deepEqual(await found('DN-ZT7K_'), [])
    assert.deepEqual(await found('\\'), [])
  })

  test('T-ORD-116 q finds a shop order by its parcel’s tracking number, in any case [T-SEC-001]', async ({
    assert,
  }) => {
    const { shop, list } = await sellerShop()
    const other = await insertShop()
    const sent = async (shopId: string, tracking: string) => {
      const order = await orderOf(shopId, hoursAgo(1))
      await accept(order.id)
      await db.table('shipments').insert({
        shop_order_id: order.id,
        shop_id: shopId,
        status: 'shipped',
        tracking_number: tracking,
        courier_name: 'Test Courier',
        attempt_count: 1,
        shipped_at: hoursAgo(1),
      })
      return order.number
    }
    const mine = await sent(shop.shopId, 'NCM-88412Ab')
    await sent(other, 'NCM-88412AC')
    // A booking that was cancelled is no parcel: its number leads nowhere.
    const cancelled = await orderOf(shop.shopId, hoursAgo(1))
    await accept(cancelled.id)
    await db.table('shipments').insert({
      shop_order_id: cancelled.id,
      shop_id: shop.shopId,
      status: 'cancelled',
      cancelled_at: hoursAgo(1),
      tracking_number: 'NCM-88412ZZ',
      logistics_account_id: await insertNcmAccount(shop.shopId),
      pickup_address_id: await insertEncryptedPickupAddress(shop.shopId),
      merchant_reference: `${cancelled.number}-S1`,
      cod_amount_minor: 0,
    })

    const found = async (q: string) => numbersOf(await list({ q }))
    assert.deepEqual(await found('ncm-88412aB'), [mine])
    assert.deepEqual(await found('NCM-8'), [mine])
    // The start only, and no pattern.
    assert.deepEqual(await found('88412'), [])
    assert.deepEqual(await found('NCM_8'), [])
    assert.include(countsOf(await list({ q: 'ncm-8' })), { all: 1, accepted: 1 })
  })

  test('T-ORD-116 four digits find a shop order by the end of the customer’s phone, and nothing more does [T-SEC-033]', async ({
    assert,
  }) => {
    const { shop, list } = await sellerShop()
    const phone = async (shopId: string, last4: string | null) => {
      const order = await orderOf(shopId, hoursAgo(1))
      await db
        .from('orders')
        .where('id', db.from('shop_orders').where('id', order.id).select('order_id'))
        .update({
          shipping_address: db.raw(
            `jsonb_set(shipping_address, '{recipient_phone_last4}', ?::jsonb)`,
            [JSON.stringify(last4)]
          ),
        })
      return order.number
    }
    const mine = await phone(shop.shopId, '7947')
    await phone(shop.shopId, '1229')
    await phone(await insertShop(), '7947')

    const found = async (q: string) => numbersOf(await list({ q }))
    assert.deepEqual(await found('7947'), [mine])
    assert.deepEqual(await found(' 7947 '), [mine])
    // Neither a part of them nor a longer run, and never the whole number.
    for (const q of ['794', '947', '17947', '9849917947', '+9779849917947']) {
      assert.deepEqual(await found(q), [], q)
    }
    assert.include(countsOf(await list({ q: '7947' })), { all: 1, awaiting_acceptance: 1 })
  })

  test('T-ORD-116 the search joins the other filters, and its cursor belongs to it', async ({
    assert,
  }) => {
    const { shop, owner, list } = await sellerShop()
    const waiting = await orderOf(shop.shopId, hoursAgo(1), { number: 'DN-ZT7K3M9' })
    const accepted = await orderOf(shop.shopId, hoursAgo(2), { number: 'DN-ZT7K4AB' })
    await accept(accepted.id)

    assert.deepEqual(numbersOf(await list({ q: 'zt7k', status: 'accepted' })), [accepted.number])
    const page = await list({ q: 'zt7k', limit: '1' })
    assert.deepEqual(numbersOf(page), [waiting.number])
    const cursor = String(page.meta.next_cursor)
    assert.deepEqual(numbersOf(await list({ q: 'zt7k', limit: '1', cursor })), [accepted.number])
    const other = new URLSearchParams({ q: 'zx', limit: '1', cursor })
    const refused = await send(owner, 'GET', `${listPath(shop.slug)}?${other}`)
    assert.equal(refused.status, 400, refused.text)
    assert.equal(refused.body.errors[0].field, 'cursor')
  })

  test('T-ORD-116 q refuses {label} with 400 INVALID_QUERY_PARAMETER')
    .with([
      { label: 'nothing but spaces', q: '  ' },
      { label: 'more than 100 characters', q: 'x'.repeat(101) },
      { label: 'a control character', q: 'DN\u0000-7' },
    ])
    .run(async ({ assert }, { q }) => {
      const { shop, owner } = await sellerShop()
      const path = `${listPath(shop.slug)}?${new URLSearchParams({ q })}`
      const response = await send(owner, 'GET', path)
      assert.equal(response.status, 400, response.text)
      assert.equal(response.body.code, 'INVALID_QUERY_PARAMETER')
      assert.equal(response.body.errors[0].field, 'q')
    })
})

test.group('T-ORD-116 the sorts of the orders table', () => {
  test('T-ORD-116 {sort} gives every row once, there and back')
    .with([
      { sort: 'created_desc', column: 'created' as const },
      { sort: 'created_asc', column: 'created' as const },
      { sort: 'total_desc', column: 'total' as const },
      { sort: 'total_asc', column: 'total' as const },
      { sort: 'due_asc', column: 'due' as const },
      { sort: 'due_desc', column: 'due' as const },
    ])
    .run(async ({ assert }, row) => {
      const { shop, list } = await sellerShop()
      // Two equal totals and two equal deadlines, so the ID decides between them.
      const a = await orderOf(shop.shopId, hoursAgo(4), {
        shippingMinor: 20000,
        acceptanceDueAt: new Date('2027-01-03T00:00:00.000Z'),
      })
      const b = await orderOf(shop.shopId, hoursAgo(3), {
        shippingMinor: 5000,
        acceptanceDueAt: new Date('2027-01-01T00:00:00.000Z'),
      })
      const c = await orderOf(shop.shopId, hoursAgo(2), {
        shippingMinor: 20000,
        acceptanceDueAt: new Date('2027-01-02T00:00:00.000Z'),
      })
      const d = await orderOf(shop.shopId, hoursAgo(1), {
        // Ten times the digits: a number, not a text, is what is compared.
        shippingMinor: 1000000,
        acceptanceDueAt: new Date('2027-01-02T00:00:00.000Z'),
      })
      await orderOf(await insertShop(), hoursAgo(1))
      const orders = { a, b, c, d }
      const byId = (x: 'a' | 'c' | 'd', y: 'a' | 'c' | 'd') =>
        orders[x].id < orders[y].id ? [x, y] : [y, x]
      const ascending = {
        created: ['a', 'b', 'c', 'd'],
        total: ['b', ...byId('a', 'c'), 'd'],
        due: ['b', ...byId('c', 'd'), 'a'],
      }[row.column]
      const order = (row.sort.endsWith('_desc') ? [...ascending].reverse() : ascending) as 'a'[]
      const expected = order.map((name) => orders[name].number)

      const query: Record<string, string> = { sort: row.sort }
      if (row.column === 'due') query.status = 'awaiting_acceptance'
      const whole = await list(query)
      assert.deepEqual(numbersOf(whole), expected)
      assert.isNull(whole.meta.next_cursor)
      assert.isNull(whole.meta.prev_cursor)

      // One at a time to the end, then back to the start.
      const there: string[] = []
      let page = await list({ ...query, limit: '1' })
      assert.isNull(page.meta.prev_cursor)
      there.push(...numbersOf(page))
      while (page.meta.next_cursor !== null) {
        page = await list({ ...query, limit: '1', cursor: page.meta.next_cursor })
        there.push(...numbersOf(page))
        assert.isAtMost(there.length, 4)
      }
      assert.deepEqual(there, expected)
      const back = [...numbersOf(page)]
      while (page.meta.prev_cursor !== null) {
        page = await list({ ...query, limit: '1', cursor: page.meta.prev_cursor })
        back.unshift(...numbersOf(page))
        assert.isAtMost(back.length, 4)
      }
      assert.deepEqual(back, expected)
    })

  test('T-ORD-116 T-ORD-003 the total sorts by what the row shows: less the rejected units, as placed once the order ended', async ({
    assert,
  }) => {
    const { shop, list } = await sellerShop()
    const reduced = await orderOf(shop.shopId, hoursAgo(3), { shippingMinor: 50000 })
    const plain = await orderOf(shop.shopId, hoursAgo(2), { shippingMinor: 40000 })
    const ended = await orderOf(shop.shopId, hoursAgo(1), { shippingMinor: 45000 })
    for (const one of [reduced, ended]) {
      const payment = db.from('payments').where('shop_order_id', one.id)
      await payment.decrement('amount_minor', 20000)
    }
    await reject(ended.id)
    const expected = [ended.number, plain.number, reduced.number]
    assert.deepEqual(numbersOf(await list({ sort: 'total_desc' })), expected)
    const there: string[] = []
    let cursor: string | null = null
    do {
      const page: ListBody = await list({
        sort: 'total_asc',
        limit: '1',
        ...(cursor ? { cursor } : {}),
      })
      there.push(...numbersOf(page))
      cursor = page.meta.next_cursor
    } while (cursor !== null && there.length < 4)
    assert.deepEqual(there, [...expected].reverse())
  })

  test('T-ORD-116 due_desc needs status=awaiting_acceptance, as due_asc does', async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    for (const query of ['sort=due_desc', 'sort=due_desc&status=accepted']) {
      const response = await send(owner, 'GET', `${listPath(shop.slug)}?${query}`)
      assert.equal(response.status, 400, response.text)
      assert.equal(response.body.errors[0].field, 'sort')
    }
  })
})

test.group('T-API-016 the page before', () => {
  test('T-API-016 a cursor back reads the rows just before, never those of another shop [T-SEC-001]', async ({
    assert,
  }) => {
    const { shop, list } = await sellerShop()
    const other = await insertShop()
    const mine: string[] = []
    for (let hour = 1; hour <= 5; hour += 1) {
      const shopOrder = await orderOf(shop.shopId, hoursAgo(hour))
      mine.push(shopOrder.number)
      await orderOf(other, hoursAgo(hour))
    }
    const first = await list({ limit: '2' })
    const second = await list({ limit: '2', cursor: String(first.meta.next_cursor) })
    const third = await list({ limit: '2', cursor: String(second.meta.next_cursor) })
    assert.deepEqual(numbersOf(third), mine.slice(4))
    assert.isNull(third.meta.next_cursor)

    const back = await list({ limit: '2', cursor: String(third.meta.prev_cursor) })
    assert.deepEqual(back.data, second.data)
    assert.deepEqual(back.meta, second.meta)
    const start = await list({ limit: '2', cursor: String(back.meta.prev_cursor) })
    assert.deepEqual(start.data, first.data)
    assert.deepEqual(start.meta, first.meta)
  })

  test('T-API-016 orders that arrive while the seller pages make the way back end on a full first page', async ({
    assert,
  }) => {
    const { shop, list } = await sellerShop()
    const old: string[] = []
    for (let hour = 2; hour <= 5; hour += 1) {
      const shopOrder = await orderOf(shop.shopId, hoursAgo(hour))
      old.push(shopOrder.number)
    }
    const first = await list({ limit: '2' })
    const second = await list({ limit: '2', cursor: String(first.meta.next_cursor) })
    const arrived = await orderOf(shop.shopId, hoursAgo(1))

    const back = await list({ limit: '2', cursor: String(second.meta.prev_cursor) })
    assert.deepEqual(numbersOf(back), old.slice(0, 2))
    const start = await list({ limit: '2', cursor: String(back.meta.prev_cursor) })
    assert.deepEqual(numbersOf(start), [arrived.number, old[0]])
    assert.isNull(start.meta.prev_cursor)
  })

  test('T-API-016 a list that only goes forward refuses a cursor that goes back', async ({
    assert,
  }) => {
    const { shop, owner, list } = await sellerShop()
    for (let hour = 1; hour <= 2; hour += 1) await orderOf(shop.shopId, hoursAgo(hour))
    const first = await list({ limit: '1' })
    const read = (cursor: string) =>
      JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Record<string, unknown>
    const forward = read(String(first.meta.next_cursor))
    // `listMyOrders`: the empty filter set hashes the same everywhere, so only the direction is at fault.
    const sent = async (cursor: Record<string, unknown>) => {
      const text = Buffer.from(JSON.stringify(cursor)).toString('base64url')
      return send(owner, 'GET', `/api/v1/me/orders?cursor=${text}`)
    }
    const taken = await sent({ ...forward, s: 'placed_desc' })
    assert.equal(taken.status, 200, taken.text)
    const refused = await sent({ ...forward, s: 'placed_desc', d: 'prev' })
    assert.equal(refused.status, 400, refused.text)
    assert.equal(refused.body.errors[0].field, 'cursor')
  })

  test('T-API-016 a tampered cursor is 400: {label}')
    .with([
      { label: 'a total with a point', sort: 'total_desc', change: { k: ['110000.5', null] } },
      { label: 'a total below zero', sort: 'total_desc', change: { k: ['-1', null] } },
      { label: 'a total in words', sort: 'total_desc', change: { k: ['lots', null] } },
      {
        label: 'a total no bigint holds',
        sort: 'total_desc',
        change: { k: ['9'.repeat(19), null] },
      },
      { label: 'a total as a time', sort: 'created_desc', change: { k: ['110000', null] } },
      { label: 'another direction', sort: 'created_desc', change: { d: 'sideways' } },
    ])
    .run(async ({ assert }, { sort, change }) => {
      const { shop, owner, list } = await sellerShop()
      for (let hour = 1; hour <= 2; hour += 1) await orderOf(shop.shopId, hoursAgo(hour))
      const page = await list({ sort, limit: '1' })
      const cursor = JSON.parse(
        Buffer.from(String(page.meta.next_cursor), 'base64url').toString('utf8')
      ) as { k: [string, string] }
      const { k, ...rest } = change as { k?: [string, null]; d?: string }
      const tampered = { ...cursor, ...rest, k: k ? [k[0], cursor.k[1]] : cursor.k }
      const text = Buffer.from(JSON.stringify(tampered)).toString('base64url')
      const path = `${listPath(shop.slug)}?sort=${sort}&limit=1&cursor=${text}`
      const response = await send(owner, 'GET', path)
      assert.equal(response.status, 400, response.text)
      assert.equal(response.body.errors[0].field, 'cursor')
    })
})

test.group('T-ORD-116 the counts of the orders table', () => {
  test("T-ORD-116 every tab counts the shop's own orders, whatever tab and page is open [T-SEC-001]", async ({
    assert,
  }) => {
    const { shop, list } = await sellerShop()
    const other = await insertShop()
    for (let hour = 1; hour <= 3; hour += 1) {
      await orderOf(shop.shopId, hoursAgo(hour))
      await orderOf(other, hoursAgo(hour))
    }
    const accepted = await orderOf(shop.shopId, hoursAgo(4))
    await accept(accepted.id)
    const rejected = await orderOf(shop.shopId, hoursAgo(5))
    await reject(rejected.id)
    // One the shop never saw (07 §5.2 rule 0).
    const unseen = await orderOf(shop.shopId, hoursAgo(6))
    await db
      .from('shop_orders')
      .where('id', unseen.id)
      .update({ status: 'awaiting_payment', acceptance_due_at: null })

    const all = await list({ limit: '1' })
    const counts = {
      all: 5,
      awaiting_acceptance: 3,
      accepted: 1,
      completed: 0,
      cancelled: 0,
      rejected: 1,
    }
    assert.deepEqual(countsOf(all), counts)
    assert.equal(all.meta.total, 5)
    assert.isFalse(all.meta.total_is_capped)
    for (const tab of Object.values(all.meta.status_counts)) assert.isFalse(tab.is_capped)

    const newOnes = await list({ status: 'awaiting_acceptance', limit: '1' })
    assert.deepEqual(countsOf(newOnes), counts)
    assert.equal(newOnes.meta.total, 3)
    const later = await list({
      status: 'awaiting_acceptance',
      limit: '1',
      cursor: String(newOnes.meta.next_cursor),
    })
    assert.deepEqual(countsOf(later), counts)
    assert.equal(later.meta.total, 3)
    // A status the shop never sees counts nothing.
    const none = await list({ status: 'awaiting_payment' })
    assert.equal(none.meta.total, 0)
    assert.deepEqual(countsOf(none), counts)
  })

  test('T-ORD-116 the counts follow the search, the dates and the late filter', async ({
    assert,
  }) => {
    const { shop, list } = await sellerShop()
    const late = await orderOf(shop.shopId, daysAgo(6), { number: 'DN-ZT7K3M9' })
    await accept(late.id)
    await orderOf(shop.shopId, hoursAgo(1), { number: 'DN-ZT7K4AB' })
    await orderOf(shop.shopId, hoursAgo(2), { number: 'DN-ZX00001' })

    const searched = countsOf(await list({ q: 'zt7k' }))
    assert.include(searched, { all: 2, awaiting_acceptance: 1, accepted: 1 })
    const lateOnly = countsOf(await list({ late: 'true' }))
    assert.include(lateOnly, { all: 1, awaiting_acceptance: 0, accepted: 1 })
    const onTime = countsOf(await list({ late: 'false' }))
    assert.include(onTime, { all: 2, awaiting_acceptance: 2, accepted: 0 })
    const day = new Date(daysAgo(3).getTime()).toISOString().slice(0, 10)
    assert.include(countsOf(await list({ from: day })), { all: 2, accepted: 0 })
    assert.include(countsOf(await list({ to: day })), { all: 1, accepted: 1 })
    assert.include(countsOf(await list({ q: 'zt7k', late: 'true' })), { all: 1, accepted: 1 })
  })

  test('T-ORD-116 only a cash order is late by its placement, in the rows and the counts alike', async ({
    assert,
  }) => {
    const { shop, list } = await sellerShop()
    const cash = await orderOf(shop.shopId, daysAgo(6))
    const paidOnline = await orderOf(shop.shopId, daysAgo(6), { paymentMethod: 'esewa' })

    const late = await list({ late: 'true' })
    assert.deepEqual(numbersOf(late), [cash.number])
    assert.equal(late.meta.total, 1)
    const onTime = await list({ late: 'false' })
    assert.deepEqual(numbersOf(onTime), [paidOnline.number])
    assert.equal(onTime.meta.total, 1)
  })

  test('T-ORD-116 a count stops at its limit and says so', async ({ assert }) => {
    const { shop } = await sellerShop()
    for (let hour = 1; hour <= 3; hour += 1) await orderOf(shop.shopId, hoursAgo(hour))
    for (let hour = 4; hour <= 5; hour += 1) {
      const shopOrder = await orderOf(shop.shopId, hoursAgo(hour))
      await accept(shopOrder.id)
    }
    const read = (upTo: number) =>
      shopOrderCounts({ shopId: shop.shopId, now: new Date() }, { upTo })
    const exact = await read(5)
    assert.deepEqual(exact.all, { count: 5, isCapped: false })
    // Two statuses under the limit whose sum is over it.
    const sum = await read(4)
    assert.deepEqual(sum.awaiting_acceptance, { count: 3, isCapped: false })
    assert.deepEqual(sum.accepted, { count: 2, isCapped: false })
    assert.deepEqual(sum.all, { count: 4, isCapped: true })
    const capped = await read(2)
    assert.deepEqual(capped.awaiting_acceptance, { count: 2, isCapped: true })
    assert.deepEqual(capped.accepted, { count: 2, isCapped: false })
    assert.deepEqual(capped.completed, { count: 0, isCapped: false })
    assert.deepEqual(capped.all, { count: 2, isCapped: true })
  })

  test('T-ORD-116 a suspended shop still reads its table', async ({ assert }) => {
    const { shop, list } = await sellerShop()
    await orderOf(shop.shopId, hoursAgo(1))
    await setShopStatus(shop.shopId, 'suspended')
    const body = await list()
    assert.equal(body.meta.total, 1)
  })
})
