import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { cashCsv } from '#controllers/support/shop_cash_list'
import { DomainError } from '#exceptions/domain_error'
import { shopCash, shopCashTotals, type SalesChannel } from '#modules/orders/queries'
import { kathmanduDayOf, kathmanduDayStart } from '#shared/format/kathmandu'
import { CASH_STATES } from '#shared/orders/cash_state'
import { insertAccountOrder } from '#tests/support/checkout'
import { signIn } from '#tests/support/courier_http'
import { randomIPv4 } from '#tests/support/identity'
import { visit } from '#tests/support/inertia_pages'
import { insertShop } from '#tests/support/schema_rows'
import { at, sellerWithParcels } from '#tests/support/seller_parcels'
import { addMember, createOwnerShop, setShopStatus } from '#tests/support/shops'

/*
 * The seller's Cash page and its CSV (docs/01 FR-SHOP-017, proposed; 06 §13.5 `exportShopCash`; 08
 * §2.5 `/finance`; vendor workspace part V6b), on real rows.
 *
 * - T-ORD-124: an order's cash is in one state or none; each state's total is what its rows add up
 *   to and what the first page shows, on every channel; the days of the collection are Nepal's; the
 *   pages go on and back; what the file holds and what it never does; what is refused, who may read
 *   it, and that another shop's cash is in none of it (T-SEC-001).
 */
type Props = Record<string, any>

const rupees = (minor: number) => ({ amount_minor: minor, currency: 'NPR' })
const TENTH = { from: '2026-12-10', to: '2026-12-10' }

async function world() {
  const seller = await sellerWithParcels()
  const { shop } = seller
  const reader = { browser: seller.owner, ip: randomIPv4() }
  const page = async (query: Record<string, string> = {}): Promise<Props> => {
    const view = await visit(reader, `/seller/${shop.slug}/finance?${new URLSearchParams(query)}`)
    if (view.status !== 200) throw new Error(`the page answered ${view.status}`)
    return view.page.props.cash as Props
  }
  const filePath = (query: Record<string, string> = {}, slug = shop.slug) =>
    `/api/v1/seller/shops/${slug}/reports/cash.csv?${new URLSearchParams(query)}`
  const file = async (query: Record<string, string> = {}) => {
    const response = await reader.browser.request(filePath(query))
    const text = await response.text()
    if (response.status !== 200) throw new Error(`the file answered ${response.status}: ${text}`)
    return { headers: response.headers, rows: rowsOf(text) }
  }
  return { ...seller, reader, page, filePath, file }
}

// No cell of these tests holds a comma or a quote.
function rowsOf(csv: string): Record<string, string>[] {
  const [columns, ...rows] = csv
    .replace(/^\uFEFF/, '')
    .trimEnd()
    .split('\r\n')
    .map((line) => line.split(','))
  return rows.map((cells) => Object.fromEntries(columns.map((name, index) => [name, cells[index]])))
}

const numbers = (cash: Props) => cash.items.map((item: Props) => item.number)
const paisa = (text: string) => Math.round(Number(text) * 100)

// A shop with cash in every state, on two channels, each amount its own, and orders without any.
async function busyShop() {
  const w = await world()
  const { accepted } = w
  const packed = await accepted('packed', 'manual', { shippingMinor: 1 })
  const failed = await accepted('delivery_failed', 'courier', { shippingMinor: 20 })
  const own = await accepted('delivered', 'manual', {
    cod: 'collected',
    shippingMinor: 300,
    channel: 'storefront',
  })
  const courier = await accepted('delivered', 'courier', {
    cod: 'collected',
    shippingMinor: 4000,
    channel: 'marketplace',
  })
  // Its booking was cancelled, and the shop took the parcel itself.
  const again = await accepted('cancelled', 'courier', {
    cod: 'collected',
    shippingMinor: 50000,
    channel: null,
  })
  await w.parcelAgain(again, 'delivered')
  const refused = await accepted('returned_to_origin', 'manual', {
    cod: 'not_collected',
    shippingMinor: 600000,
  })
  // Still to confirm, and one that ended with its cash cancelled: no cash of either.
  await insertAccountOrder(w.customerId, [w.shop.shopId], { placedAt: at('03:00') })
  const ended = await accepted('packed', 'manual')
  await db
    .from('shop_orders')
    .where('id', ended.id)
    .update({ status: 'cancelled', cancel_reason: 'customer_cancelled', cancelled_at: at('05:00') })
  await db.from('payments').where('shop_order_id', ended.id).update({ status: 'cancelled' })
  return { ...w, packed, failed, own, courier, again, refused }
}

test.group('T-ORD-124 where the cash of an order stands', () => {
  test('T-ORD-124 an order is in one state or in none, and each total is what its rows add up to', async ({
    assert,
  }) => {
    const w = await busyShop()
    const all = await w.page()
    const stateOf = Object.fromEntries(
      all.items.map((item: Props) => [item.number, [item.state, item.amount.amount_minor]])
    )
    assert.deepEqual(stateOf, {
      [w.packed.number]: ['to_collect', 100001],
      [w.failed.number]: ['to_collect', 100020],
      [w.own.number]: ['by_shop', 100300],
      [w.courier.number]: ['by_courier', 104000],
      [w.again.number]: ['by_shop', 150000],
      [w.refused.number]: ['not_collected', 700000],
    })
    assert.equal(all.meta.total, 6)
    assert.equal(all.orders, 6)
    assert.deepEqual(all.totals, {
      to_collect: { orders: 2, amount: rupees(200021) },
      by_courier: { orders: 1, amount: rupees(104000) },
      by_shop: { orders: 2, amount: rupees(250300) },
      not_collected: { orders: 1, amount: rupees(700000) },
    })
    for (const state of CASH_STATES) {
      const tab = await w.page({ state })
      assert.equal(tab.meta.total, tab.items.length, state)
      assert.isTrue(
        tab.items.every((item: Props) => item.state === state),
        state
      )
      const sum = tab.items.reduce((of: number, item: Props) => of + item.amount.amount_minor, 0)
      assert.deepEqual(tab.totals[state], { orders: tab.items.length, amount: rupees(sum) }, state)
      // The totals of the other tabs stay what they were.
      assert.deepEqual(tab.totals, all.totals, state)
    }
  })

  test('T-ORD-124 a row says the courier and its number, the times, and nothing of the customer or a fee', async ({
    assert,
  }) => {
    const w = await world()
    const order = await w.accepted('delivered', 'courier', { cod: 'collected' })
    await db
      .from('shipments')
      .where('id', order.shipmentId)
      .update({ tracking_number: 'NCM-1', tracking_url: 'https://courier.example/NCM-1' })
    const { items } = await w.page()
    assert.deepEqual(items, [
      {
        number: order.number,
        order_number: order.number.replace(/-1$/, ''),
        placed_at: at('03:00').toISOString(),
        state: 'by_courier',
        amount: rupees(110000),
        courier_name: 'Test Courier',
        tracking_number: 'NCM-1',
        tracking_url: 'https://courier.example/NCM-1',
        collected_at: at('09:00').toISOString(),
      },
    ])
  })
})

test.group('T-ORD-124 the first page, the Cash page and the file', () => {
  test('T-ORD-124 say the same for a day, on every channel', async ({ assert }) => {
    const w = await busyShop()
    // The address of the first page's own link says the same as the first page, for a period by name.
    const today = await visit(
      w.reader,
      `/seller/${w.shop.slug}?period=custom&from=2026-12-10&to=2026-12-10`
    )
    const { day, cash: told } = today.page.props as Props
    const linked = await w.page({ state: 'by_courier', from: day.from, to: day.to })
    assert.deepEqual(linked.totals.by_courier.amount, told.collected_by_courier)
    assert.deepEqual(linked.totals.by_shop.amount, told.collected_by_shop)
    assert.deepEqual(linked.totals.to_collect, told.to_collect)
    // Collected the day after: in none of the figures of the 10th.
    await w.accepted('delivered', 'manual', {
      cod: 'collected',
      collectedAt: new Date('2026-12-10T18:15:00Z'),
    })
    const window = {
      from: kathmanduDayStart(TENTH.from),
      before: kathmanduDayStart(TENTH.to, 1),
    }
    const seen: number[] = []
    for (const channel of [undefined, 'storefront', 'marketplace', 'unknown'] as (
      | SalesChannel
      | undefined
    )[]) {
      const choice = { ...TENTH, ...(channel ? { channel } : {}) }
      const first = await shopCash({ shopId: w.shop.shopId, ...window, channel })
      for (const [state, minor] of [
        ['by_courier', first.collected.byCourierMinor],
        ['by_shop', first.collected.byShopMinor],
      ] as const) {
        const cash = await w.page({ state, ...choice })
        const { rows } = await w.file({ state, ...choice })
        const of = `${channel ?? 'every channel'} ${state}`
        assert.deepEqual(cash.totals[state].amount, rupees(minor), of)
        assert.equal(cash.meta.total, rows.length, of)
        assert.equal(
          rows.reduce((sum, row) => sum + paisa(row.amount_npr), 0),
          minor,
          of
        )
        seen.push(minor)
      }
      // What is to come is of no day.
      const cash = await w.page({ state: 'by_shop', ...choice })
      if (channel === undefined) {
        assert.deepEqual(cash.totals.to_collect, {
          orders: first.toCollect.orders,
          amount: rupees(first.toCollect.amountMinor),
        })
      }
    }
    assert.deepEqual(seen, [104000, 250300, 0, 100300, 104000, 0, 0, 150000])
  })

  test('T-ORD-124 a day of the collection is Nepal’s, from its first moment to its last', async ({
    assert,
  }) => {
    const w = await world()
    const collectedAt = async (time: string) => {
      const { number } = await w.accepted('delivered', 'manual', {
        cod: 'collected',
        collectedAt: new Date(time),
      })
      return number
    }
    await collectedAt('2026-12-09T18:14:59.999Z')
    const first = await collectedAt('2026-12-09T18:15:00Z')
    const last = await collectedAt('2026-12-10T18:14:59.999Z')
    await collectedAt('2026-12-10T18:15:00Z')
    const cash = await w.page({ state: 'by_shop', ...TENTH })
    assert.deepEqual(numbers(cash), [last, first])
    assert.equal(cash.totals.by_shop.orders, 2)
    // The tab without a state has no days, so its number has none either.
    assert.equal(cash.orders, 4)
    const all = await w.page()
    assert.equal(all.meta.total, 4)
    // One end alone is open on the other side.
    const since = await w.page({ state: 'by_shop', from: TENTH.from })
    assert.equal(since.totals.by_shop.orders, 3)
    const until = await w.page({ state: 'by_shop', to: TENTH.to })
    assert.equal(until.totals.by_shop.orders, 3)
    assert.lengthOf(until.items, 3)
  })
})

test.group('T-ORD-124 the list', () => {
  test('T-ORD-124 the pages go on and back, by the order and by the collection', async ({
    assert,
  }) => {
    const w = await world()
    const made: string[] = []
    // Placed one after the other and collected the other way round.
    for (const hour of [1, 2, 3, 4, 5]) {
      const order = await w.accepted('delivered', 'manual', {
        cod: 'collected',
        placedAt: at(`0${hour}:00`),
        collectedAt: at(`${20 - hour}:00`),
      })
      made.push(order.number)
    }
    const latest = made.toReversed()
    for (const [query, expected] of [
      [{}, latest],
      [{ sort: 'created_asc' }, made],
      [{ state: 'by_shop' }, made],
      [{ state: 'by_shop', sort: 'collected_asc' }, latest],
      [{ state: 'by_shop', sort: 'created_desc' }, latest],
    ] as [Record<string, string>, string[]][]) {
      const first = await w.page({ ...query, limit: '2' })
      const second = await w.page({ ...query, limit: '2', cursor: first.meta.next_cursor })
      const third = await w.page({ ...query, limit: '2', cursor: second.meta.next_cursor })
      const label = JSON.stringify(query)
      assert.deepEqual([first, second, third].flatMap(numbers), expected, label)
      assert.isNull(third.meta.next_cursor, label)
      assert.equal(third.meta.total, 5, label)
      const back = await w.page({ ...query, limit: '2', cursor: third.meta.prev_cursor })
      assert.deepEqual(numbers(back), numbers(second), label)
    }
  })

  test('T-ORD-124 orders of one moment are each on one page, on and back', async ({ assert }) => {
    const w = await world()
    const made: string[] = []
    // Placed and collected at the same moment, as one transaction records several.
    for (let order = 0; order < 5; order += 1) {
      const { number } = await w.accepted('delivered', 'manual', { cod: 'collected' })
      made.push(number)
    }
    for (const query of [
      {},
      { sort: 'created_asc' },
      { state: 'by_shop' },
      { state: 'by_shop', sort: 'collected_asc' },
    ] as Record<string, string>[]) {
      const label = JSON.stringify(query)
      const first = await w.page({ ...query, limit: '2' })
      const second = await w.page({ ...query, limit: '2', cursor: first.meta.next_cursor })
      const third = await w.page({ ...query, limit: '2', cursor: second.meta.next_cursor })
      assert.sameMembers([first, second, third].flatMap(numbers), made, label)
      assert.lengthOf([first, second, third].flatMap(numbers), 5, label)
      const back = await w.page({ ...query, limit: '2', cursor: third.meta.prev_cursor })
      assert.deepEqual(numbers(back), numbers(second), label)
      const start = await w.page({ ...query, limit: '2', cursor: back.meta.prev_cursor })
      assert.deepEqual(numbers(start), numbers(first), label)
    }
  })

  test('T-ORD-124 the search finds an order by its number or its parcel’s, in the totals too', async ({
    assert,
  }) => {
    const w = await busyShop()
    await db
      .from('shipments')
      .where('id', w.courier.shipmentId)
      .update({ tracking_number: 'NCM-77812' })
    for (const q of ['ncm-778', w.courier.number]) {
      const found = await w.page({ q })
      assert.deepEqual(numbers(found), [w.courier.number], q)
      assert.equal(found.totals.by_courier.orders, 1, q)
      assert.equal(found.totals.by_shop.orders, 0, q)
    }
  })
})

test.group('T-ORD-124 the file', () => {
  test('T-ORD-124 a line is an order, the oldest first, with nothing of the customer', async ({
    assert,
  }) => {
    const w = await world()
    const own = await w.accepted('delivered', 'manual', {
      cod: 'collected',
      placedAt: at('02:00'),
      shippingMinor: 5,
      collectedAt: new Date('2026-12-10T18:20:00Z'),
    })
    const open = await w.accepted('packed', 'manual', { placedAt: at('03:00') })
    const { headers, rows } = await w.file()
    assert.equal(headers.get('content-type'), 'text/csv; charset=utf-8')
    assert.equal(
      headers.get('content-disposition'),
      `attachment; filename="${w.shop.slug}-cash-${kathmanduDayOf(new Date())}.csv"`
    )
    assert.equal(headers.get('cache-control'), 'private, no-store')
    assert.deepEqual(rows, [
      {
        order_number: own.number,
        placed_on: '2026-12-10',
        state: 'by_shop',
        amount_npr: '1000.05',
        courier: 'Test Courier',
        tracking_number: '',
        collected_on: '2026-12-11',
        collected_at: '00:05',
      },
      {
        order_number: open.number,
        placed_on: '2026-12-10',
        state: 'to_collect',
        amount_npr: '1100.00',
        courier: '',
        tracking_number: '',
        collected_on: '',
        collected_at: '',
      },
    ])
  })

  test('T-ORD-124 a file has an end: more orders than it takes are refused, not cut', async ({
    assert,
  }) => {
    const w = await busyShop()
    const query = {
      state: undefined,
      from: undefined,
      to: undefined,
      channel: undefined,
      q: undefined,
    }
    assert.lengthOf(rowsOf(await cashCsv(w.shop.shopId, query, 6)), 6)
    const refused = await cashCsv(w.shop.shopId, query, 5).then(
      () => null,
      (error: unknown) => error
    )
    if (!(refused instanceof DomainError)) throw new Error('the file was not refused')
    assert.equal(refused.problemCode, 'INVALID_QUERY_PARAMETER')
    assert.match(refused.options.detail ?? '', /at most 5 lines/)
  })

  test('T-ORD-124 {label} is refused by the file, and dropped by the page')
    .with([
      { label: 'a state there is not', query: { state: 'passed_on' }, field: 'state' },
      { label: 'a first day without a collection', query: { from: '2026-12-10' }, field: 'from' },
      {
        label: 'a last day of cash still to come',
        query: { state: 'to_collect', to: '2026-12-10' },
        field: 'to',
      },
      {
        label: 'days the wrong way round',
        query: { state: 'by_shop', from: '2026-12-11', to: '2026-12-10' },
        field: 'to',
      },
      { label: 'a channel that is none', query: { channel: 'shop' }, field: 'channel' },
      { label: 'a word it does not know', query: { period: 'today' }, field: 'period' },
    ])
    .run(async ({ assert }, { query, field }) => {
      const w = await world()
      const asked = query as unknown as Record<string, string>
      const response = await w.reader.browser.request(w.filePath(asked))
      const body = (await response.json()) as Props
      assert.equal(response.status, 400)
      assert.equal(body.code, 'INVALID_QUERY_PARAMETER')
      assert.equal(body.errors[0].field, field)
      const page = await w.reader.browser.request(
        `/seller/${w.shop.slug}/finance?${new URLSearchParams(asked)}`,
        { headers: { Accept: 'text/html' } }
      )
      await page.arrayBuffer()
      assert.equal(page.status, 302)
      const left = new URL(page.headers.get('location') ?? '', 'http://localhost').searchParams
      assert.isFalse(left.has(field))
    })

  test('T-ORD-124 the file has no order and no pages of its own, and the page sorts by a collection only where there is one', async ({
    assert,
  }) => {
    const w = await world()
    for (const [name, value] of [
      ['sort', 'created_asc'],
      ['limit', '5'],
    ]) {
      const response = await w.reader.browser.request(w.filePath({ [name]: value }))
      await response.arrayBuffer()
      assert.equal(response.status, 400)
    }
    const page = await w.reader.browser.request(
      `/seller/${w.shop.slug}/finance?sort=collected_desc`,
      { headers: { Accept: 'text/html' } }
    )
    await page.arrayBuffer()
    assert.equal(page.status, 302)
  })
})

test.group('T-ORD-124 who reads the cash', () => {
  test('T-ORD-124 the owner and a manager, and no other role', async ({ assert }) => {
    const w = await world()
    for (const role of ['manager', 'catalog_editor', 'order_fulfiller', 'viewer']) {
      const browser = await signIn(await addMember(w.shop.shopId, role))
      for (const path of [w.filePath(), `/seller/${w.shop.slug}/finance`]) {
        const response = await browser.request(path, { headers: { Accept: '*/*' } })
        await response.arrayBuffer()
        assert.equal(response.status, role === 'manager' ? 200 : 403, `${role} ${path}`)
      }
    }
  })

  test('T-ORD-124 another shop’s owner finds neither, and a closed gate shuts the file (T-SEC-031 the page)', async ({
    assert,
  }) => {
    const w = await busyShop()
    const stranger = await createOwnerShop()
    const browser = await signIn(stranger.ownerId)
    for (const path of [w.filePath(), `/seller/${w.shop.slug}/finance`]) {
      const response = await browser.request(path, { headers: { Accept: '*/*' } })
      await response.arrayBuffer()
      assert.equal(response.status, 404, path)
    }
    const own = await browser.request(w.filePath({}, stranger.slug))
    assert.deepEqual(rowsOf(await own.text()), [])

    await setShopStatus(w.shop.shopId, 'pending_review')
    const refused = await w.reader.browser.request(w.filePath())
    assert.equal(refused.status, 403)
    assert.equal(((await refused.json()) as Props).code, 'SHOP_NOT_ACTIVE')
  })

  test('T-ORD-124 of an order of two shops each has its own cash', async ({ assert }) => {
    const w = await world()
    const other = await insertShop()
    const order = await insertAccountOrder(w.customerId, [w.shop.shopId, other], {
      placedAt: at('03:00'),
    })
    await db
      .from('shop_orders')
      .where('order_id', order.id)
      .update({ status: 'accepted', accepted_at: at('04:00') })
    const { items, totals } = await w.page()
    assert.deepEqual(
      items.map((item: Props) => item.number),
      [order.shopOrders[0].number]
    )
    assert.deepEqual(totals.to_collect, { orders: 1, amount: rupees(110000) })
    const theirs = await shopCashTotals({ shopId: other })
    assert.deepEqual(theirs.byState.to_collect, { orders: 1, amountMinor: 110000 })
  })
})
