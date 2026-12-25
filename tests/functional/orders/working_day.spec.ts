import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { dayPlus, kathmanduDayOf, kathmanduDayStart } from '#shared/format/kathmandu'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import { world as shopWorld, type World } from '#tests/support/catalog'
import {
  addLine,
  call,
  cartOfUser,
  customer,
  forgetMade,
  insertAccountOrder,
  PLACE,
  placeBody,
  QUOTE,
  savedAddress,
  tee,
} from '#tests/support/checkout'
import { key, send } from '#tests/support/courier_http'
import { csvPaisa, csvRows } from '#tests/support/csv'
import { randomIPv4 } from '#tests/support/identity'
import { visit } from '#tests/support/inertia_pages'
import { useJobBoss } from '#tests/support/jobs'
import { placed } from '#tests/support/placed_orders'
import { insertUser } from '#tests/support/schema_rows'
import { publishedPlain } from '#tests/support/storefront_products'

/*
 * T-ORD-125: a seller's whole day (docs/12 §9, workspace part V7; 01 FR-SHOP-017), through the
 * operations the pages call and nothing else: customers place orders, one of them from two shops, and
 * the seller confirms, rejects, packs, sends, fails to deliver, takes back and is paid. After it the
 * first page, the reports, the Cash page, the lists they open and both files say the same, and the
 * figures are worked out by hand here. Three more orders are rows, since no operation makes them yet:
 * one on either side of Nepal's midnight, and one with a unit that came back and a discount.
 */
type Props = Record<string, any>
type Basket = { variantId: string; quantity: number }[]

const TEE = 129900
const WATCH = 350000
const FEE = 10000
// The one line of an order made as rows (`insertAccountOrder`): 2 units.
const MADE = { goods: 100000, units: 2 }
// Three kurtas at 45,050 paisa less 900, of which one came back after it was paid: two thirds of
// 134,250 are left. The cash that was collected stays the whole order's; a refund is another matter.
const PART = { price: 45050, quantity: 3, discount: 900, returned: 1 }
const PART_LEFT = { goods: 89500, units: 2, cash: 134250 + 15000 }

let phones = 0

// A new customer's order for `basket`, at the price the checkout quoted.
async function buy(basket: Basket) {
  phones += 1
  const { user, client } = await customer()
  for (const { variantId, quantity } of basket) await addLine(client, variantId, quantity)
  // A number of their own: open orders are counted by it.
  const addressId = await savedAddress(client, { recipient_phone: `98455${10000 + phones}` })
  const quote = await call(client, 'POST', QUOTE, { address_id: addressId, payment_method: 'cod' })
  if (quote.status !== 200) throw new Error(`the quote answered ${quote.status}`)
  const cart = await cartOfUser(user.id)
  const total = quote.body.data.grand_total.amount_minor as number
  const response = await call(client, 'POST', PLACE, placeBody(addressId, total, cart.version), {
    'Idempotency-Key': key(),
  })
  if (response.status !== 201) throw new Error(`placeOrder answered ${response.status}`)
  return response.body.data.number as string
}

function sellerOf({ shop, owner }: World) {
  const api = `/api/v1/seller/shops/${shop.slug}`
  const reader = { browser: owner, ip: randomIPv4() }
  const post = (number: string, step: string, body?: unknown, idempotencyKey = key()) =>
    send(owner, 'POST', `${api}/orders/${number}/${step}`, body, {
      'Idempotency-Key': idempotencyKey,
    })
  // A step of the day: it must be taken, or the figures would be of another day.
  const step = async (number: string, name: string, body?: unknown) => {
    const response = await post(number, name, body)
    if (response.status !== 200) throw new Error(`${name} of ${number}: ${response.text}`)
    return response
  }
  const parcel = (number: string, event: string, more: Record<string, unknown> = {}) =>
    step(number, 'fulfillment-events', { event, ...more })
  const page = async (path: string): Promise<Props> => {
    const view = await visit(reader, `/seller/${shop.slug}${path}`)
    if (view.status !== 200) throw new Error(`${path} answered ${view.status}`)
    return view.page.props
  }
  const file = async (path: string) => {
    const response = await owner.request(`${api}/reports/${path}`)
    const text = await response.text()
    if (response.status !== 200) throw new Error(`${path} answered ${response.status}: ${text}`)
    return { text, rows: csvRows(text) }
  }
  const total = async (query: string) => {
    const response = await send(owner, 'GET', `${api}/orders?${query}`)
    if (response.status !== 200) throw new Error(`the list answered ${response.text}`)
    return response.body.meta.total as number
  }
  const itemsOf = async (number: string) => {
    const rows = await db
      .from('order_items as oi')
      .join('shop_orders as so', 'so.id', 'oi.shop_order_id')
      .where('so.number', number)
      .select('oi.id')
    return rows.map((row) => row.id as string)
  }
  return { shop, api, owner, post, step, parcel, page, file, total, itemsOf }
}
type Seller = ReturnType<typeof sellerOf>

const sum = <T>(rows: T[], of: (row: T) => number) =>
  rows.reduce((total, row) => total + of(row), 0)

/*
 * Every place that says what the shop sold and what became of the cash, each worked out from what it
 * shows: the pages' own figures, their rows added up, the lists they open and the files.
 */
async function everyFigure(seller: Seller, from: string) {
  // The day the test began, and the next one if midnight passed meanwhile.
  const to = kathmanduDayOf(new Date())
  const days = `from=${from}&to=${to}`
  const today = await seller.page(`?period=custom&${days}`)
  const report = await seller.page(`/reports?period=custom&${days}&by=day`)
  const cash = await seller.page('/finance')
  const byShop = await seller.page(`/finance?state=by_shop&${days}`)
  const sales = await seller.file(`sales.csv?${days}`)
  const cashFile = await seller.file('cash.csv')
  const inState = (state: string) => cashFile.rows.filter((row) => row.state === state)

  const figures = ({ orders, units, net_sales: net }: Props) => [orders, units, net.amount_minor]
  return {
    sold: {
      first_page: figures(today.sales.totals),
      chart: figures({
        orders: sum(today.sales.buckets, (bucket: Props) => bucket.orders),
        units: sum(today.sales.buckets, (bucket: Props) => bucket.units),
        net_sales: {
          amount_minor: sum(today.sales.buckets, (one: Props) => one.net_sales.amount_minor),
        },
      }),
      report: figures(report.totals),
      report_rows: figures({
        orders: sum(report.rows, (row: Props) => row.orders),
        units: sum(report.rows, (row: Props) => row.units),
        net_sales: { amount_minor: sum(report.rows, (row: Props) => row.net_sales.amount_minor) },
      }),
      file: [
        new Set(sales.rows.map((row) => row.order_number)).size,
        sum(sales.rows, (row) => Number(row.units_sold)),
        sum(sales.rows, (row) => csvPaisa(row.net_sales_npr)),
      ],
    },
    products: [
      sum(report.products, (product: Props) => product.units),
      sum(report.products, (product: Props) => product.net_sales.amount_minor),
    ],
    orders: {
      listed: await seller.total(`sold=true&${days}`),
      outcomes: report.outcomes,
      steps: report.deliveries.steps,
    },
    cash: Object.fromEntries(
      Object.entries(cash.cash.totals as Record<string, Props>).map(
        ([state, { orders, amount }]) => [state, [orders, amount.amount_minor]]
      )
    ),
    cash_file: Object.fromEntries(
      Object.keys(cash.cash.totals).map((state) => [
        state,
        [inState(state).length, sum(inState(state), (row) => csvPaisa(row.amount_npr))],
      ])
    ),
    cash_of_the_day: {
      first_page: [
        today.cash.to_collect.orders,
        today.cash.to_collect.amount.amount_minor,
        today.cash.collected_by_shop.amount_minor,
        today.cash.collected_by_courier.amount_minor,
      ],
      by_shop: byShop.cash.totals.by_shop.amount.amount_minor,
    },
    waiting: Object.fromEntries(
      today.work.items.map(({ kind, count }: Props) => [kind, count])
    ) as Record<string, number>,
    files: sales.text + cashFile.text,
  }
}

const NOTE = 'Synthetic note: ring the blue door, never the bell'

// The day of the first shop, and one order of the second.
async function workingDay() {
  const day = kathmanduDayOf(new Date())
  const first = await tee()
  const second = await shopWorld()
  const watch = await publishedPlain(second, { priceMinor: WATCH, onHand: 5 })
  const seller = sellerOf(first.w)
  const other = sellerOf(second)
  const tees = (quantity: number) => [{ variantId: first.wm, quantity }]
  const { step, parcel } = seller
  const sent = { courier_name: 'Sajilo Courier', tracking_number: 'SJ-4411' }

  const paid = `${await buy(tees(1))}-1`
  await step(paid, 'accept')
  await parcel(paid, 'packed')
  await parcel(paid, 'shipped', sent)
  await parcel(paid, 'delivered')
  await step(paid, 'cod-collection', { outcome: 'collected', amount_minor: TEE + FEE })

  // One order of two shops: this shop's part is delivered and its cash still to come.
  const split = await buy([...tees(2), { variantId: watch.variants.get('PL')!, quantity: 1 }])
  await step(`${split}-1`, 'accept')
  await parcel(`${split}-1`, 'shipped', sent)
  await parcel(`${split}-1`, 'delivered')

  const packed = `${await buy([{ variantId: first.bm, quantity: 2 }])}-1`
  await step(packed, 'accept')
  await parcel(packed, 'packed')

  // Nobody was at home; the parcel is still to be tried again.
  const missed = `${await buy(tees(3))}-1`
  await step(missed, 'accept')
  await parcel(missed, 'shipped', sent)
  await parcel(missed, 'delivery_failed', { failure_reason: 'customer_unreachable' })
  const noted = await send(
    first.w.owner,
    'POST',
    `${seller.api}/orders/${missed}/comments`,
    { body: NOTE },
    { 'Idempotency-Key': key() }
  )
  if (noted.status !== 201) throw new Error(`the note answered ${noted.text}`)

  const refused = `${await buy(tees(1))}-1`
  await step(refused, 'accept')
  await parcel(refused, 'shipped', sent)
  await parcel(refused, 'delivery_failed', { failure_reason: 'refused' })
  await parcel(refused, 'returning')
  const [whiteTee] = await seller.itemsOf(refused)
  await parcel(refused, 'returned_to_origin', {
    items: [{ order_item_id: whiteTee, restock_quantity: 1 }],
  })

  const rejected = `${await buy(tees(1))}-1`
  await step(rejected, 'reject', { scope: 'all', reason: 'cannot_fulfil' })
  const waiting = `${await buy(tees(1))}-1`

  // As a later return would leave it: delivered, paid and completed before one unit came back.
  await placed({ at: new Date().toISOString(), status: 'completed', cash: 'collected' }, [
    [first.w.shop.shopId, [PART]],
  ])
  // The last moment of yesterday, and the first of today.
  const customerId = await insertUser()
  const midnight = kathmanduDayStart(day)
  for (const placedAt of [new Date(midnight.getTime() - 1), midnight]) {
    const made = await insertAccountOrder(customerId, [first.w.shop.shopId], { placedAt })
    await db
      .from('shop_orders')
      .where('id', made.shopOrders[0].id)
      .update({ status: 'accepted', accepted_at: placedAt })
  }
  return { day, seller, other, paid, split, missed, waiting }
}

test.group('T-ORD-125 a working day', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    const reset = () => {
      resetDeliveryFeeCache()
      resetCheckoutStatusCache()
    }
    reset()
    return reset
  })
  group.each.teardown(forgetMade)

  test('T-ORD-125 the first page, the reports, the Cash page, the lists and the files say the same', async ({
    assert,
  }) => {
    const { day, seller, other, split } = await workingDay()
    const said = await everyFigure(seller, day)

    // Paid 1, split 2, packed 2, missed 3 and waiting 1, the order of midnight, and the one in part.
    const net = 9 * TEE + MADE.goods + PART_LEFT.goods
    const units = 9 + MADE.units + PART_LEFT.units
    for (const [place, figures] of Object.entries(said.sold)) {
      assert.deepEqual(figures, [7, units, net], place)
    }
    assert.deepEqual(said.products, [units, net])
    assert.equal(said.orders.listed, 7)
    const { outcomes, steps } = said.orders
    assert.equal(outcomes.placed, 9)
    assert.equal(outcomes.sold, 7)
    assert.deepEqual(outcomes.cancelled, [{ reason: 'undeliverable', orders: 1 }])
    assert.deepEqual(outcomes.rejected, [{ reason: 'cannot_fulfil', orders: 1 }])
    assert.equal(outcomes.units_gone, 1)
    // Each parcel at one step. The orders that are rows have none.
    assert.deepEqual(steps, {
      to_pack: 0,
      ready_for_pickup: 1,
      booking_problem: 0,
      on_the_way: 0,
      delivery_failed: 1,
      returning: 0,
      delivered: 2,
      returned: 1,
    })

    const cash = {
      // Split, packed, missed, midnight's and yesterday's: to come is of any day.
      to_collect: [5, 7 * TEE + 2 * MADE.goods + 5 * FEE],
      by_courier: [0, 0],
      // Paid, and the one in part.
      by_shop: [2, TEE + FEE + PART_LEFT.cash],
      not_collected: [1, TEE + FEE],
    }
    assert.deepEqual(said.cash, cash)
    assert.deepEqual(said.cash_file, cash)
    assert.deepEqual(said.cash_of_the_day, {
      first_page: [...cash.to_collect, TEE + FEE + PART_LEFT.cash, 0],
      by_shop: TEE + FEE + PART_LEFT.cash,
    })
    // The new order, the missed parcel, the packed one, and the cash of the split one.
    assert.deepInclude(said.waiting, {
      to_confirm: 1,
      delivery_failed: 1,
      ready_for_pickup: 1,
      cod_missing: 1,
    })

    // The other shop's part of the split order, and nothing of the first shop's.
    const theirs = await everyFigure(other, day)
    for (const [place, figures] of Object.entries(theirs.sold)) {
      assert.deepEqual(figures, [1, 1, WATCH], place)
    }
    assert.deepEqual(theirs.cash.to_collect, [0, 0])
    assert.include(theirs.files, `${split}-2`)
    assert.notInclude(theirs.files, `${split}-1`)
    assert.notInclude(said.files, `${split}-2`)
  })

  test('T-ORD-125 a step taken twice counts once', async ({ assert }) => {
    const { day, seller, paid, waiting } = await workingDay()
    const before = await everyFigure(seller, day)
    const again = key()
    const accepted = await seller.post(waiting, 'accept', undefined, again)
    const replayed = await seller.post(waiting, 'accept', undefined, again)
    assert.deepEqual([accepted.status, replayed.status], [200, 200])
    assert.equal(replayed.headers.get('idempotency-replayed'), 'true')
    const second = await seller.post(waiting, 'accept')
    assert.equal(second.status, 409)
    // The same outcome again is a 200 that changes nothing (05 §6.5); the other one is refused.
    const cash = { outcome: 'collected', amount_minor: TEE + FEE }
    const collected = await seller.post(paid, 'cod-collection', cash)
    assert.equal(collected.status, 200)
    const missing = await seller.post(paid, 'cod-collection', { outcome: 'not_collected' })
    assert.equal(missing.status, 409)

    const after = await everyFigure(seller, day)
    // The order waits for its parcel and its cash now, and what was sold and collected is the same.
    assert.deepEqual(after.sold, before.sold)
    assert.deepEqual(after.cash.by_shop, before.cash.by_shop)
    const [orders, amount] = before.cash.to_collect
    assert.deepEqual(after.cash.to_collect, [orders + 1, amount + TEE + FEE])
    assert.deepEqual(after.cash_file, after.cash)
    assert.equal(after.waiting.to_confirm, 0)
  })

  test('T-ORD-125 another shop’s owner reaches none of it, and the note stays with the team', async ({
    assert,
  }) => {
    const { seller, other, missed, split, waiting } = await workingDay()
    const { slug } = seller.shop
    const pages = [
      '',
      '/orders',
      `/orders/${missed}`,
      '/delivery',
      '/inventory',
      '/reports',
      '/finance',
    ]
    const reads = ['orders', `orders/${missed}`, 'parcels', `orders/${missed}/comments`]
    const yesterday = dayPlus(kathmanduDayOf(new Date()), -1)
    const files = [`reports/sales.csv?from=${yesterday}&to=${yesterday}`, 'reports/cash.csv']
    const own = [
      ...pages.map((page) => `/seller/${slug}${page}`),
      ...[...reads, ...files].map((read) => `${seller.api}/${read}`),
    ]
    // Each is there for its own shop, so the 404s below are refusals and not wrong addresses.
    for (const path of own) {
      const response = await seller.owner.request(path, { headers: { Accept: '*/*' } })
      await response.text()
      assert.equal(response.status, 200, path)
    }
    for (const path of [
      ...own,
      // The first shop's orders under the second shop's own address.
      `/seller/${other.shop.slug}/orders/${missed}`,
      `${other.api}/orders/${split}-1`,
      `${other.api}/orders/${missed}/comments`,
    ]) {
      const response = await other.owner.request(path, { headers: { Accept: '*/*' } })
      const text = await response.text()
      assert.equal(response.status, 404, path)
      assert.notInclude(text, NOTE, path)
    }
    for (const [step, body] of [
      ['accept', undefined],
      ['fulfillment-events', { event: 'reattempt' }],
      ['cod-collection', { outcome: 'not_collected' }],
      ['comments', { body: 'x' }],
    ] as const) {
      const response = await other.post(missed, step, body)
      assert.equal(response.status, 404, step)
    }
    // Nor under the first shop's own address, where the step is a real one.
    const taken = await send(
      other.owner,
      'POST',
      `${seller.api}/orders/${waiting}/accept`,
      undefined,
      { 'Idempotency-Key': key() }
    )
    assert.equal(taken.status, 404)
    assert.equal(await seller.total('status=awaiting_acceptance'), 1)

    const [note, ...more] = await db
      .from('shop_order_comments')
      .where('shop_id', seller.shop.shopId)
    assert.include(note, { body: NOTE, audience: 'team', shipment_id: null, posting_state: null })
    assert.lengthOf(more, 0)
    const { files: told } = await everyFigure(seller, yesterday)
    assert.notInclude(told, NOTE)
  })
})
