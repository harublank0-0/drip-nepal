import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import type { ShipmentStatus } from '#modules/orders/domain/shipment_status'
import { shopParcelCounts } from '#modules/orders/queries'
import {
  DELIVERY_STEPS,
  isFinishedStep,
  PARCEL_STEPS,
  type DeliveryStep,
} from '#shared/orders/parcel_step'
import { insertAccountOrder } from '#tests/support/checkout'
import { send } from '#tests/support/courier_http'
import { randomIPv4 } from '#tests/support/identity'
import { cacheControl, html, visit } from '#tests/support/inertia_pages'
import { useJobBoss } from '#tests/support/jobs'
import { insertShop } from '#tests/support/schema_rows'
import { at, PARCELS_ON_PATH, sellerWithParcels } from '#tests/support/seller_parcels'

/*
 * The shop's delivery queue (docs/06 §6.3, §13.5 `listShopParcels`, proposed; 08 §2.5 `/delivery`;
 * 01 FR-SHOP-017; vendor workspace part V4a), on real rows. Who may open it is T-SEC-030's matrix
 * (tests/functional/shops/seller_route_matrix.spec.ts).
 *
 * - T-ORD-120: which parcels each step holds, on both paths; that the steps left to do hold
 *   exactly what the orders list's `parcel` filter finds, so the work list, which counts those,
 *   opens what it counted; the numbers on the tabs; the order by the last news and the pages in
 *   it; what a row says; the search; what it refuses; that no other shop's parcel is in a row or a
 *   number (T-SEC-001), and no contact in any (T-SEC-033); and the page over it.
 */
type Row = {
  number: string
  status: string
  order_status: string
  courier_name: string | null
  tracking_number: string | null
  tracking_url: string | null
  cancel_requested_at: string | null
  last_event: { event: string; by: string } | null
  updated_at: string
  deliver_by: string | null
  late: boolean
  payment: { method: string; status: string }
  cash: { amount_minor: number; currency: string }
  recipient_masked: Record<string, string | null>
}
type Body = {
  data: Row[]
  meta: {
    total: number
    next_cursor: string | null
    prev_cursor: string | null
    step_counts: Record<string, { count: number; is_capped: boolean }>
  }
}

const EXPECTED: Record<DeliveryStep, ShipmentStatus[]> = {
  to_pack: ['pending'],
  ready_for_pickup: ['packed', 'booking_requested', 'booked'],
  booking_problem: ['booking_failed', 'needs_reconciliation'],
  on_the_way: ['shipped', 'out_for_delivery'],
  delivery_failed: ['delivery_failed'],
  returning: ['returning'],
  delivered: ['delivered'],
  returned: ['returned_to_origin'],
}

async function queue() {
  const w = await sellerWithParcels()
  const path = `/api/v1/seller/shops/${w.shop.slug}/parcels`
  const ask = (query: Record<string, string> = {}) =>
    send(w.owner, 'GET', `${path}?${new URLSearchParams(query)}`)
  const parcels = async (query: Record<string, string> = {}): Promise<Body> => {
    const response = await ask(query)
    if (response.status !== 200) throw new Error(`listShopParcels answered ${response.text}`)
    return response.body as Body
  }
  const numbers = async (query: Record<string, string> = {}) => {
    const { data } = await parcels(query)
    return data.map((row) => row.number)
  }
  const page = `/seller/${w.shop.slug}/delivery`
  return {
    ...w,
    askParcels: ask,
    parcels,
    numbers,
    page,
    guest: { browser: w.owner, ip: randomIPv4() },
  }
}

const countsOf = ({ meta }: Body) =>
  Object.fromEntries(Object.entries(meta.step_counts).map(([step, tab]) => [step, tab.count]))

const updateOf = (shipmentId: string, columns: Record<string, unknown>) =>
  db.from('shipments').where('id', shipmentId).update(columns)

test.group('T-ORD-120 the parcels at each step', () => {
  test('T-ORD-120 every live parcel is at one step, on both paths, and each tab counts its list', async ({
    assert,
  }) => {
    const w = await queue()
    const numbers = new Map<ShipmentStatus, string[]>()
    for (const path of ['manual', 'courier'] as const) {
      for (const status of PARCELS_ON_PATH[path]) {
        const order = await w.accepted(status, path)
        numbers.set(status, [...(numbers.get(status) ?? []), order.number])
      }
    }
    // Not accepted yet, so no parcel.
    await insertAccountOrder(w.customerId, [w.shop.shopId], { placedAt: at('02:00') })

    const expected = Object.fromEntries(
      DELIVERY_STEPS.map((step) => [
        step,
        EXPECTED[step].flatMap((status) => numbers.get(status)!).toSorted(),
      ])
    ) as Record<DeliveryStep, string[]>
    const toDo = PARCEL_STEPS.flatMap((step) => expected[step])
    const counts = {
      all: toDo.length,
      ...Object.fromEntries(DELIVERY_STEPS.map((step) => [step, expected[step].length])),
    }
    for (const step of DELIVERY_STEPS) {
      const found = await w.parcels({ step, limit: '100' })
      assert.deepEqual(found.data.map((row) => row.number).toSorted(), expected[step], step)
      assert.equal(found.meta.total, expected[step].length, step)
      assert.deepEqual(countsOf(found), counts, step)
    }
    // Without a step: what is left to do, and no parcel that arrived or came back.
    const all = await w.parcels({ limit: '100' })
    assert.deepEqual(all.data.map((row) => row.number).toSorted(), toDo.toSorted())
    assert.equal(all.meta.total, toDo.length)
    // The cancelled booking of the courier path is no parcel, and nothing else is missing.
    const [cancelled] = numbers.get('cancelled')!
    assert.notInclude(Object.values(expected).flat(), cancelled)
    assert.lengthOf(Object.values(expected).flat(), [...numbers.values()].flat().length - 1)

    // What the work list counts through the orders list is what the queue opens.
    for (const step of PARCEL_STEPS) {
      assert.deepEqual(expected[step], await w.numbersOf({ parcel: step }), step)
    }
  })

  test('T-ORD-120 an order that ended has nothing left to do, but a parcel that arrived or came back stays', async ({
    assert,
  }) => {
    const w = await queue()
    const completed = await w.accepted('delivered', 'manual', { cod: 'collected' })
    const unsent = await w.accepted('packed', 'manual')
    const back = await w.accepted('returned_to_origin', 'manual', { cod: 'not_collected' })
    await db
      .from('shop_orders')
      .where('id', completed.id)
      .update({ status: 'completed', completed_at: at('10:00') })
    for (const [id, reason] of [
      [unsent.id, 'admin_cancelled'],
      [back.id, 'undeliverable'],
    ]) {
      await db
        .from('shop_orders')
        .where('id', id)
        .update({ status: 'cancelled', cancelled_at: at('10:00'), cancel_reason: reason })
    }
    const all = await w.parcels()
    assert.deepEqual(all.data, [])
    assert.deepEqual(await w.numbers({ step: 'ready_for_pickup' }), [])
    assert.deepEqual(await w.numbers({ step: 'delivered' }), [completed.number])
    assert.deepEqual(await w.numbers({ step: 'returned' }), [back.number])
    const { all: left, delivered, returned, ready_for_pickup: ready } = countsOf(all)
    assert.deepEqual([left, delivered, returned, ready], [0, 1, 1, 0])
  })

  test('T-ORD-120 a row says when the estimate the customer was shown ends, and that it has passed', async ({
    assert,
  }) => {
    const w = await queue()
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000)
    // The estimate of these orders is of up to 3 days.
    const late = await w.accepted('shipped', 'manual', { placedAt: hoursAgo(73) })
    const inTime = await w.accepted('pending', 'manual', { placedAt: hoursAgo(71) })
    const arrived = await w.accepted('delivered', 'manual', { placedAt: hoursAgo(200) })
    const [open, done] = [await w.parcels(), await w.parcels({ step: 'delivered' })]
    const said = Object.fromEntries(
      [...open.data, ...done.data].map((row) => [row.number, [row.deliver_by !== null, row.late]])
    )
    assert.deepEqual(said, {
      [late.number]: [true, true],
      [inTime.number]: [true, false],
      [arrived.number]: [false, false],
    })
    // The same as the order's own page says.
    const row = open.data.find(({ number }) => number === late.number)!
    const order = await send(
      w.owner,
      'GET',
      `/api/v1/seller/shops/${w.shop.slug}/orders/${late.number}`
    )
    assert.equal(order.body.data.deliver_by, row.deliver_by)
    assert.isTrue(order.body.data.late)
  })

  test("T-ORD-120 no other shop's parcel is listed or counted, nor one of an order the shop has not seen [T-SEC-001]", async ({
    assert,
  }) => {
    const w = await queue()
    const other = await queue()
    await other.accepted('pending', 'manual')
    await other.accepted('delivered', 'courier')
    const unseen = await w.accepted('delivered', 'manual')
    await db
      .from('shop_orders')
      .where('id', unseen.id)
      .update({
        status: 'cancelled',
        cancelled_at: at('10:00'),
        cancel_reason: 'payment_expired',
        acceptance_due_at: null,
      })
    for (const step of [undefined, ...DELIVERY_STEPS]) {
      const { data, meta } = await w.parcels(step ? { step } : {})
      assert.deepEqual([data, meta.total], [[], 0], step)
      assert.isTrue(Object.values(meta.step_counts).every((tab) => tab.count === 0))
    }
    assert.lengthOf(await other.numbers(), 1)
  })

  test("T-ORD-120 a search never finds another shop's parcel, by its order or its tracking number [T-SEC-001]", async ({
    assert,
  }) => {
    const w = await queue()
    const other = await queue()
    await w.accepted('shipped', 'manual')
    const theirs = await other.accepted('shipped', 'manual')
    await db
      .from('shipments')
      .where('id', theirs.shipmentId)
      .update({ tracking_number: 'OTHERS-4471' })
    for (const q of [theirs.number, 'OTHERS-4471']) {
      assert.deepEqual(await other.numbers({ q }), [theirs.number], q)
      const { data, meta } = await w.parcels({ q })
      assert.deepEqual([data, meta.total], [[], 0], q)
      assert.isTrue(Object.values(meta.step_counts).every((tab) => tab.count === 0))
    }
  })

  test('T-ORD-120 a cancelled booking and the parcel that came after it are one row, the later one’s', async ({
    assert,
  }) => {
    const w = await queue()
    const order = await w.accepted('cancelled', 'courier')
    await w.event(order.shipmentId, 'booked', at('05:00'))
    await w.event(order.shipmentId, 'cancelled', at('07:00'))
    assert.deepEqual(await w.numbers(), [])
    await w.parcelAgain(order, 'packed')
    const { data, meta } = await w.parcels()
    assert.lengthOf(data, 1)
    assert.include(data[0], { number: order.number, status: 'packed', tracking_number: null })
    // The booking's own news is not the new parcel's: it waits since the order was accepted.
    assert.isNull(data[0].last_event)
    assert.equal(data[0].updated_at, at('04:00').toISOString())
    assert.equal(meta.step_counts.ready_for_pickup.count, 1)
  })

  test('T-ORD-120 a tab stops counting where it is told to, and says so', async ({ assert }) => {
    const w = await queue()
    for (let made = 0; made < 3; made += 1) await w.accepted('pending', 'manual')
    const counts = await shopParcelCounts({ shopId: w.shop.shopId }, { upTo: 2 })
    assert.deepEqual(counts.to_pack, { count: 2, isCapped: true })
    assert.deepEqual(counts.all, { count: 2, isCapped: true })
    assert.deepEqual(counts.delivered, { count: 0, isCapped: false })
  })
})

test.group('T-ORD-120 the order of the queue', () => {
  test('T-ORD-120 the parcel that waited longest for news is first, and a corrected tracking number is no news', async ({
    assert,
  }) => {
    const w = await queue()
    // Accepted at 04:00 and nothing since.
    const quiet = await w.accepted('pending', 'manual')
    const sent = await w.accepted('shipped', 'manual')
    await w.event(sent.shipmentId, 'packed', at('04:30'))
    await w.event(sent.shipmentId, 'shipped', at('06:00'))
    await w.event(sent.shipmentId, 'shipped', at('11:00'), {
      note: 'the courier gave a new number',
      metadata: { tracking_corrected: true },
    })
    const moving = await w.accepted('shipped', 'courier')
    await w.event(moving.shipmentId, 'picked_up', at('09:00'), { byCourier: true })
    // An event that came in late is older news than the one before it.
    await w.event(moving.shipmentId, 'booked', at('05:00'), { note: 'late' })

    const { data } = await w.parcels()
    assert.deepEqual(
      data.map((row) => [row.number, row.updated_at, row.last_event]),
      [
        [quiet.number, at('04:00').toISOString(), null],
        [sent.number, at('06:00').toISOString(), { event: 'shipped', by: 'shop' }],
        [moving.number, at('09:00').toISOString(), { event: 'picked_up', by: 'courier' }],
      ]
    )
    assert.deepEqual(await w.numbers({ sort: 'updated_desc' }), [
      moving.number,
      sent.number,
      quiet.number,
    ])
  })

  test('T-ORD-120 the latest delivery is first among those that arrived, unless asked otherwise', async ({
    assert,
  }) => {
    const w = await queue()
    const made: Record<string, string[]> = { delivered: [], returned: [] }
    for (const step of ['delivered', 'returned'] as const) {
      const status = step === 'delivered' ? 'delivered' : 'returned_to_origin'
      for (const time of ['08:00', '10:00', '09:00']) {
        const order = await w.accepted(status, 'manual')
        await w.event(order.shipmentId, status, at(time))
        made[step].push(order.number)
      }
      const [eight, ten, nine] = made[step]
      assert.isTrue(isFinishedStep(step))
      assert.deepEqual(await w.numbers({ step }), [ten, nine, eight])
      assert.deepEqual(await w.numbers({ step, sort: 'updated_asc' }), [eight, nine, ten])
    }
  })

  test('T-ORD-120 the pages follow the order, there and back [T-API-016]', async ({ assert }) => {
    const w = await queue()
    const made: string[] = []
    // Two with the same time, so the row's own ID decides between them.
    for (const time of ['06:00', '07:00', '07:00', '08:00', '09:00']) {
      const order = await w.accepted('shipped', 'manual')
      await w.event(order.shipmentId, 'shipped', at(time))
      made.push(order.number)
    }
    const whole = await w.numbers()
    assert.sameMembers(whole, made)
    const first = await w.parcels({ limit: '2' })
    const second = await w.parcels({ limit: '2', cursor: first.meta.next_cursor! })
    const third = await w.parcels({ limit: '2', cursor: second.meta.next_cursor! })
    const back = await w.parcels({ limit: '2', cursor: third.meta.prev_cursor! })
    const seen = [first, second, third].flatMap(({ data }) => data.map((row) => row.number))
    assert.deepEqual(seen, whole)
    assert.isNull(third.meta.next_cursor)
    assert.isNull(first.meta.prev_cursor)
    assert.deepEqual(back.data, second.data)
    assert.equal(second.meta.total, 5)
  })
})

test.group('T-ORD-120 what a row says', () => {
  test('T-ORD-120 the courier, the tracking link when it is https, the cash and who asked to stop it, and no contact [T-SEC-033]', async ({
    assert,
  }) => {
    const w = await queue()
    const booked = await w.accepted('booked', 'courier')
    await updateOf(booked.shipmentId, {
      courier_name: 'Nepal Can Move',
      tracking_number: 'NCM-778',
      tracking_url: 'https://example.com/track/NCM-778',
      cancel_requested_at: at('07:00'),
      cancel_requested_by: 'vendor',
    })
    const response = await w.askParcels()
    const [row] = (response.body as Body).data
    assert.deepEqual(Object.keys(row).toSorted(), [
      'cancel_requested_at',
      'cash',
      'courier_name',
      'deliver_by',
      'item_count',
      'last_event',
      'late',
      'lead_item',
      'number',
      'order_number',
      'order_status',
      'payment',
      'recipient_masked',
      'status',
      'tracking_number',
      'tracking_url',
      'updated_at',
    ])
    assert.containSubset(row, {
      number: booked.number,
      order_status: 'accepted',
      status: 'booked',
      courier_name: 'Nepal Can Move',
      tracking_number: 'NCM-778',
      tracking_url: 'https://example.com/track/NCM-778',
      cancel_requested_at: at('07:00').toISOString(),
      payment: { method: 'cod', status: 'awaiting_collection' },
    })
    const payment = await db
      .from('payments')
      .where('shop_order_id', booked.id)
      .select('amount_minor')
      .firstOrFail()
    assert.deepEqual(row.cash, { amount_minor: Number(payment.amount_minor), currency: 'NPR' })
    // The same masked recipient as on the orders list, and nothing of the address or the phone.
    const orders = await w.ask({})
    assert.deepEqual(row.recipient_masked, orders.body.data[0].recipient_masked)
    assert.notMatch(response.text, /\+977|recipient_phone|street|landmark|raw_status|Status at/)
  })
})

test.group('T-ORD-120 the search and what is refused', () => {
  test('T-ORD-120 q finds a parcel as it finds its order, at the step that is open, and the tabs follow it', async ({
    assert,
  }) => {
    const w = await queue()
    const one = await w.accepted('shipped', 'manual')
    const two = await w.accepted('pending', 'manual')
    await updateOf(one.shipmentId, { tracking_number: 'KTM-4455' })
    assert.deepEqual(await w.numbers({ q: 'ktm-44' }), [one.number])
    assert.deepEqual(await w.numbers({ q: two.number }), [two.number])
    assert.deepEqual(await w.numbers({ q: two.number, step: 'on_the_way' }), [])
    const found = await w.parcels({ q: 'KTM' })
    const { all, on_the_way: moving, to_pack: toPack } = countsOf(found)
    assert.deepEqual([all, moving, toPack, found.meta.total], [1, 1, 0, 1])
    const orders = await w.ask({})
    const last4 = orders.body.data[0].recipient_masked.phone_last4 as string
    assert.sameMembers(await w.numbers({ q: last4 }), [one.number, two.number])
  })

  test('T-ORD-120 it refuses {label} with 400 INVALID_QUERY_PARAMETER')
    .with<{ label: string; query: Record<string, string> }[]>([
      { label: 'an unknown step', query: { step: 'lost' } },
      { label: 'the name of a status', query: { step: 'shipped' } },
      { label: "a sort of the orders list's", query: { sort: 'created_desc' } },
      { label: 'an unknown parameter', query: { status: 'accepted' } },
      { label: 'a search over 100 characters', query: { q: 'x'.repeat(101) } },
    ])
    .run(async ({ assert }, { query }) => {
      const w = await queue()
      const response = await w.askParcels(query)
      assert.equal(response.status, 400)
      assert.equal(response.body.code, 'INVALID_QUERY_PARAMETER')
    })

  test('T-ORD-120 a cursor is of its own step', async ({ assert }) => {
    const w = await queue()
    await w.accepted('pending', 'manual')
    await w.accepted('pending', 'manual')
    const { meta } = await w.parcels({ step: 'to_pack', limit: '1' })
    const elsewhere = await w.askParcels({ limit: '1', cursor: meta.next_cursor! })
    assert.equal(elsewhere.status, 400)
  })
})

test.group('T-ORD-120 the delivery page', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test('T-ORD-120 /delivery opens with the queue as the operation answers it and the filters it read [T-SEC-036]', async ({
    assert,
  }) => {
    const w = await queue()
    await w.accepted('shipped', 'manual')
    await w.accepted('delivered', 'manual')
    const first = await html(w.guest, w.page)
    assert.equal(first.status, 200)
    assert.equal(first.page?.component, 'seller/delivery')
    assert.equal(cacheControl(first), 'private, no-store')
    const open = await w.parcels()
    assert.deepEqual(first.page?.props.parcels, { items: open.data, meta: open.meta })
    assert.deepEqual(first.page?.props.filters, {
      step: null,
      q: null,
      sort: 'updated_asc',
      limit: 25,
    })
    const visited = await visit(w.guest, `${w.page}?step=delivered&q=dn&limit=50`)
    const asked = await w.parcels({ step: 'delivered', q: 'dn', limit: '50' })
    assert.deepEqual(visited.page.props.parcels, { items: asked.data, meta: asked.meta })
    assert.lengthOf(asked.data, 1)
    assert.deepEqual(visited.page.props.filters, {
      step: 'delivered',
      q: 'dn',
      sort: 'updated_desc',
      limit: 50,
    })
  })

  test('T-ORD-120 /delivery drops a parameter it refuses', async ({ assert }) => {
    const w = await queue()
    const response = await w.owner.request(`${w.page}?step=lost&q=dn`, {
      headers: { Accept: 'text/html' },
    })
    await response.arrayBuffer()
    assert.equal(response.status, 302)
    const target = new URL(response.headers.get('location') ?? '', 'http://localhost')
    assert.equal(`${target.pathname}${target.search}`, `${w.page}?q=dn`)
  })

  test("T-ORD-120 another shop's /delivery is the 404 page [T-SEC-001]", async ({ assert }) => {
    const w = await queue()
    const other = await insertShop()
    const { slug } = await db.from('shops').where('id', other).select('slug').firstOrFail()
    const response = await html(w.guest, `/seller/${slug}/delivery`)
    assert.equal(response.status, 404)
    assert.notProperty(response.page?.props ?? {}, 'parcels')
  })
})
