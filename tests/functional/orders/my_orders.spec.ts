import { createHash } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import {
  PHONE,
  PLACED_TOTAL,
  SNAPSHOT_RECIPIENT,
  call,
  customer,
  forgetMade,
  insertAccountOrder,
  npr,
  placedAccountOrder,
  visitor,
} from '#tests/support/checkout'
import { useJobBoss } from '#tests/support/jobs'
import { insertGuestOrder, insertShop, insertStaff } from '#tests/support/schema_rows'

/*
 * The account's orders over the JSON API: `listMyOrders` (`GET /api/v1/me/orders`)
 * and `getMyOrder` (`GET /api/v1/me/orders/{orderNumber}`) (06 §13.4, §14.5; 02 J-07
 * steps 1 and 2, AC-J07-01; 07 §4.6; R1-S part 5c). An order placed through the real
 * `placeOrder` (`placedAccountOrder`: the tee shop's standard cart, 399700 to pay,
 * one shop order, the saved address of `addressBody`) is the order of the contract
 * test; orders that need an explicit `placed_at`, several per customer or two shop
 * orders are inserted row by row (`insertAccountOrder`), as `placeOrder` leaves
 * them. Shipments and timeline events are inserted as the fulfilment parts will
 * write them. The transformer member by member is
 * tests/unit/orders/customer_order_transformer.spec.ts; the late rule's boundaries
 * are tests/unit/orders/late_delivery.spec.ts (T-ORD-010).
 *
 * - T-ORD-015, `listMyOrders`: the caller's orders newest first, each with its
 *   number, time, status, total, package count and packages' numbers and statuses
 *   and nothing else; `cursor` and `limit` page through them to a null
 *   `next_cursor`; another customer's and a guest's orders never appear (T-SEC-002,
 *   AC-J07-01); an unknown parameter or a bad limit is 400
 *   `INVALID_QUERY_PARAMETER`; signed out is 401.
 * - T-ORD-015, `getMyOrder`: the `CustomerOrderResponse` contract member by member,
 *   with the recipient's name and place opened and the phone masked, and no ID,
 *   `customer_user_id` or commission anywhere in the JSON; the number in any case;
 *   another customer's order and an unknown number answer one 404 body
 *   (T-SEC-002); signed out is 401; a query parameter is 400.
 * - T-ORD-015, what a package shows: the live shipment with its real status and
 *   link; a `customer` event on the package and the order-level `order.placed` in
 *   its timeline, oldest first, never an `internal` or `shop` event; `late` for a
 *   package whose promise has passed (05 §6.1), not for one still within it; and
 *   `can_cancel` as `customerCancelAnswer` decides (T-ORD-112).
 *
 * The limiter store commits on its own connection, so each test deletes the keys
 * its customers made (`forgetMade`, docs/10 §3.3).
 */

const LIST = '/api/v1/me/orders'
const pathOf = (number: string) => `/api/v1/me/orders/${number}`

const DAY = 24 * 60 * 60 * 1000
const daysAgo = (days: number) => new Date(Date.now() - days * DAY)

// A problem body without its `request_id`, which differs per request.
const withoutRequestId = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([member]) => member !== 'request_id'))

// Every key of a JSON value, at any depth.
function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysOf)
  if (typeof value !== 'object' || value === null) return []
  return Object.entries(value).flatMap(([key, member]) => [key, ...keysOf(member)])
}

type ListItem = { number: string }

test.group('T-ORD-015 the account orders API', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    resetDeliveryFeeCache()
    resetCheckoutStatusCache()
    return () => {
      resetDeliveryFeeCache()
      resetCheckoutStatusCache()
    }
  })
  group.each.teardown(forgetMade)

  test("T-ORD-015 listMyOrders answers the caller's orders newest first, member by member, and pages by cursor; another customer's and a guest's never appear [T-SEC-002, AC-J07-01]", async ({
    assert,
  }) => {
    const placed = await placedAccountOrder()
    const shopId = placed.w.shop.shopId
    const secondShopId = await insertShop()
    // Three older orders of the same customer, the middle one with two packages.
    const older = await insertAccountOrder(placed.user.id, [shopId], { placedAt: daysAgo(1) })
    const twoShops = await insertAccountOrder(placed.user.id, [shopId, secondShopId], {
      placedAt: daysAgo(2),
    })
    const oldest = await insertAccountOrder(placed.user.id, [shopId], { placedAt: daysAgo(3) })
    // Another customer's order and a guest order, newer than all of them.
    const other = await customer()
    const othersOrder = await insertAccountOrder(other.user.id, [shopId], {
      placedAt: new Date(Date.now() + 60_000),
    })
    const guestOrder = await insertGuestOrder()

    const response = await call(placed.client, 'GET', LIST)
    assert.equal(response.status, 200, response.text)
    assert.sameMembers(Object.keys(response.body), ['data', 'meta'])
    assert.deepEqual(response.body.meta, { limit: 25, next_cursor: null })
    const numbers = (response.body.data as ListItem[]).map((item) => item.number)
    assert.deepEqual(numbers, [placed.number, older.number, twoShops.number, oldest.number])
    assert.notInclude(numbers, othersOrder.number)
    assert.notInclude(numbers, guestOrder.number)

    // The placed order, member by member.
    const row = await db.from('orders').where('number', placed.number).firstOrFail()
    assert.deepEqual(response.body.data[0], {
      number: placed.number,
      placed_at: new Date(row.placed_at).toISOString(),
      status: 'placed',
      grand_total: npr(PLACED_TOTAL),
      not_supplied: null,
      shop_order_count: 1,
      shop_orders: [{ number: `${placed.number}-1`, status: 'awaiting_acceptance' }],
    })
    // Two packages, in the order of their numbers.
    const twoShopsRow = await db.from('orders').where('number', twoShops.number).firstOrFail()
    assert.deepEqual(response.body.data[2], {
      number: twoShops.number,
      placed_at: new Date(twoShopsRow.placed_at).toISOString(),
      status: 'placed',
      grand_total: npr(220000),
      not_supplied: null,
      shop_order_count: 2,
      shop_orders: [
        { number: `${twoShops.number}-1`, status: 'awaiting_acceptance' },
        { number: `${twoShops.number}-2`, status: 'awaiting_acceptance' },
      ],
    })

    // Two at a time: a cursor to the second page, then none.
    const first = await call(placed.client, 'GET', `${LIST}?limit=2`)
    assert.equal(first.status, 200, first.text)
    assert.deepEqual(
      (first.body.data as ListItem[]).map((item) => item.number),
      [placed.number, older.number]
    )
    assert.equal(first.body.meta.limit, 2)
    assert.isString(first.body.meta.next_cursor)
    const second = await call(
      placed.client,
      'GET',
      `${LIST}?limit=2&cursor=${encodeURIComponent(first.body.meta.next_cursor)}`
    )
    assert.equal(second.status, 200, second.text)
    assert.deepEqual(
      (second.body.data as ListItem[]).map((item) => item.number),
      [twoShops.number, oldest.number]
    )
    assert.deepEqual(second.body.meta, { limit: 2, next_cursor: null })

    // The other customer sees only their own order.
    const theirs = await call(other.client, 'GET', LIST)
    assert.equal(theirs.status, 200, theirs.text)
    assert.deepEqual(
      (theirs.body.data as ListItem[]).map((item) => item.number),
      [othersOrder.number]
    )
  })

  test('T-ORD-015 listMyOrders answers an empty list to a customer with no order', async ({
    assert,
  }) => {
    const { client } = await customer()
    const response = await call(client, 'GET', LIST)
    assert.equal(response.status, 200, response.text)
    assert.deepEqual(response.body, { data: [], meta: { limit: 25, next_cursor: null } })
  })

  // A cursor this list could have made, for the newest-first order with no filters, but with `key` as its date.
  const forgedCursor = (key: string) =>
    Buffer.from(
      JSON.stringify({
        v: 1,
        s: 'placed_desc',
        k: [key, '01929a71-0000-7000-8000-000000000001'],
        f: createHash('sha256').update(JSON.stringify([])).digest('hex').slice(0, 8),
      })
    ).toString('base64url')

  test(
    'T-ORD-015 listMyOrders refuses an unknown parameter, a bad limit and a foreign cursor and a cursor whose date cannot exist with 400 INVALID_QUERY_PARAMETER: {query}'
  )
    .with([
      { query: 'status=placed', field: 'status' },
      { query: 'limit=0', field: 'limit' },
      { query: 'limit=101', field: 'limit' },
      { query: 'cursor=bm90LWEtY3Vyc29y', field: 'cursor' },
      { query: `cursor=${forgedCursor('2026-13-45T99:99:99.000000Z')}`, field: 'cursor' },
      { query: `cursor=${forgedCursor('2026-02-30T10:00:00.000000Z')}`, field: 'cursor' },
      { query: `cursor=${forgedCursor('0000-01-01T00:00:00.000000Z')}`, field: 'cursor' },
    ])
    .run(async ({ assert }, { query, field }) => {
      const { client } = await customer()
      const response = await call(client, 'GET', `${LIST}?${query}`)
      assert.equal(response.status, 400, response.text)
      assert.equal(response.body.code, 'INVALID_QUERY_PARAMETER')
      assert.equal(response.body.errors[0].field, field)
    })

  test('T-ORD-015 two orders placed at the same moment page one at a time in id order, neither lost nor repeated', async ({
    assert,
  }) => {
    const placed = await placedAccountOrder()
    const shopId = placed.w.shop.shopId
    const at = new Date(Date.now() - 86_400_000)
    const first = await insertAccountOrder(placed.user.id, [shopId], { placedAt: at })
    const second = await insertAccountOrder(placed.user.id, [shopId], { placedAt: at })
    const byIdDesc = [first, second].sort((a, b) => (a.id < b.id ? 1 : -1)).map((o) => o.number)
    const seen: string[] = []
    let next: string | null = null
    for (let page = 0; page < 4; page++) {
      const query = next ? `?limit=1&cursor=${encodeURIComponent(next)}` : '?limit=1'
      const response = await call(placed.client, 'GET', `${LIST}${query}`)
      assert.equal(response.status, 200, response.text)
      const rows = response.body.data as { number: string }[]
      seen.push(...rows.map((row) => row.number))
      next = response.body.meta.next_cursor
      if (!next) break
    }
    // The placed order is the newest; then the two ties, by id descending.
    assert.deepEqual(seen, [placed.number, ...byIdDesc])
  })

  test('T-ORD-015 signed out, both operations are 401', async ({ assert }) => {
    const placed = await placedAccountOrder()
    const stranger = await visitor()
    for (const path of [LIST, pathOf(placed.number)]) {
      const response = await call(stranger, 'GET', path)
      assert.equal(response.status, 401, path)
      assert.equal(response.body.code, 'UNAUTHENTICATED', path)
    }
  })

  test('T-ORD-015 getMyOrder answers the CustomerOrderResponse contract: the address opened for its owner with the phone masked, and no ID, account or commission [T-SEC-002]', async ({
    assert,
  }) => {
    const placed = await placedAccountOrder()
    const order = await db.from('orders').where('number', placed.number).firstOrFail()
    const shopOrder = await db.from('shop_orders').where('order_id', order.id).firstOrFail()
    const lines = await db
      .from('order_items')
      .where('order_id', order.id)
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc')
    const placedEvent = await db
      .from('order_events')
      .where({ order_id: order.id, type: 'order.placed' })
      .firstOrFail()
    // `addressBody`'s place: Kathmandu (306), its metropolitan city (30608), ward 5.
    const province = await db.from('provinces').where('code', '3').firstOrFail()
    const district = await db.from('districts').where('code', '306').firstOrFail()
    const localLevel = await db.from('local_levels').where('code', '30608').firstOrFail()

    const response = await call(placed.client, 'GET', pathOf(placed.number))
    assert.equal(response.status, 200, response.text)
    assert.include(response.headers.get('cache-control') ?? '', 'no-store')
    assert.deepEqual(response.body, {
      data: {
        number: placed.number,
        status: 'placed',
        placed_at: new Date(order.placed_at).toISOString(),
        payment_method: 'cod',
        shipping_address: {
          recipient_name: 'Sita Shrestha',
          recipient_phone_masked: `******${PHONE.slice(-4)}`,
          province: province.name_en,
          district: district.name_en,
          local_level: localLevel.name_en,
          ward_no: 5,
          area_tole: 'Thamel',
          street_landmark: null,
        },
        grand_total: npr(PLACED_TOTAL),
        shop_orders: [
          {
            number: shopOrder.number,
            shop: { slug: placed.w.shop.slug, name: placed.w.shop.name },
            shop_social: { whatsapp: null, instagram: null, tiktok: null, facebook: null },
            status: 'awaiting_acceptance',
            late: false,
            items: lines.map((line) => ({
              title: line.product_title_snapshot,
              variant_label: line.variant_label_snapshot,
              quantity: line.quantity,
              rejected_quantity: 0,
              unit_price: npr(Number(line.unit_price_minor)),
              image: null,
            })),
            shipment: null,
            payment: {
              method: 'cod',
              status: 'awaiting_collection',
              amount_due: npr(PLACED_TOTAL),
            },
            timeline: [
              { type: 'order.placed', at: new Date(placedEvent.created_at).toISOString() },
            ],
            // Waiting for the shop, so it can be cancelled (T-ORD-112).
            can_cancel: true,
            cancellation: null,
            not_supplied: null,
            shipping_fee: npr(Number(shopOrder.shipping_fee_minor)),
            est_min_days: shopOrder.est_min_days_snapshot,
            est_max_days: shopOrder.est_max_days_snapshot,
            confirm_by: new Date(shopOrder.acceptance_due_at).toISOString(),
          },
        ],
      },
    })
    assert.lengthOf(lines, 2)

    // No ID, account, commission or ciphertext anywhere in the JSON.
    const keys = keysOf(response.body)
    for (const hidden of [
      'id',
      'order_id',
      'shop_id',
      'customer_user_id',
      'commission_minor',
      'commission_total_minor',
      'commission_rate_bp',
      'recipient_phone_enc',
      'recipient_name_enc',
    ]) {
      assert.notInclude(keys, hidden)
    }
    const text = JSON.stringify(response.body)
    for (const hidden of [order.id, shopOrder.id, placed.user.id, placed.w.shop.shopId, PHONE]) {
      assert.notInclude(text, hidden)
    }

    // The number in any case is the same order (06 §3.1).
    const lower = await call(placed.client, 'GET', pathOf(placed.number.toLowerCase()))
    assert.equal(lower.status, 200, lower.text)
    assert.deepEqual(lower.body, response.body)
  })

  test("T-ORD-015 getMyOrder answers another customer's order and an unknown number with one 404 body [T-SEC-002, AC-J07-01]", async ({
    assert,
  }) => {
    const placed = await placedAccountOrder()
    const other = await customer()
    const guestOrder = await insertGuestOrder()
    const bodies: Record<string, unknown>[] = []
    const misses: [string, string][] = [
      ["another customer's order", placed.number],
      ['a guest order', guestOrder.number],
      ['an unknown number', 'DN-ZZZZZZZ'],
      ['a number of the wrong shape', 'NOT-AN-ORDER'],
      ['a NUL, which PostgreSQL refuses', '%00'],
      ['a number and a NUL', `${placed.number}%00`],
    ]
    for (const [label, number] of misses) {
      const response = await call(other.client, 'GET', pathOf(number))
      assert.equal(response.status, 404, label)
      assert.equal(response.body.code, 'NOT_FOUND', label)
      bodies.push(withoutRequestId(response.body))
    }
    for (const body of bodies) assert.deepEqual(body, bodies[0])

    // The owner still reads it.
    const own = await call(placed.client, 'GET', pathOf(placed.number))
    assert.equal(own.status, 200, own.text)
  })

  test('T-ORD-015 getMyOrder takes no query parameter', async ({ assert }) => {
    const placed = await placedAccountOrder()
    const response = await call(placed.client, 'GET', `${pathOf(placed.number)}?expand=items`)
    assert.equal(response.status, 400, response.text)
    assert.equal(response.body.code, 'INVALID_QUERY_PARAMETER')
  })

  test("T-ORD-015 a package shows its live shipment with its status and link, its customer events and the order's placement, never an internal or shop event", async ({
    assert,
  }) => {
    const placed = await placedAccountOrder()
    const order = await db.from('orders').where('number', placed.number).firstOrFail()
    const shopOrder = await db.from('shop_orders').where('order_id', order.id).firstOrFail()
    const placedEvent = await db
      .from('order_events')
      .where({ order_id: order.id, type: 'order.placed' })
      .firstOrFail()

    // The shop accepted the order and handed the parcel to the courier (the manual path).
    await db
      .from('shop_orders')
      .where('id', shopOrder.id)
      .update({ status: 'accepted', accepted_at: new Date() })
    const placedAt = new Date(placedEvent.created_at)
    const acceptedAt = new Date(placedAt.getTime() + 60_000)
    const noteAt = new Date(placedAt.getTime() + 120_000)
    const shippedAt = new Date(placedAt.getTime() + 180_000)
    await db.table('shipments').insert({
      shop_order_id: shopOrder.id,
      shop_id: shopOrder.shop_id,
      status: 'shipped',
      courier_name: 'Nepal Can Move',
      tracking_number: 'NCM4815162342',
      tracking_url: 'https://courier.example/track/NCM4815162342',
      shipped_at: shippedAt,
      attempt_count: 1,
      created_at: shippedAt,
      updated_at: shippedAt,
    })
    // now() is constant inside the test transaction, so each row is given its own time.
    const staffId = await insertStaff('support_agent')
    await db.table('order_events').insert([
      {
        order_id: order.id,
        shop_order_id: shopOrder.id,
        type: 'shop_order.accepted',
        visibility: 'customer',
        data: JSON.stringify({ from: 'awaiting_acceptance', to: 'accepted' }),
        actor_type: 'shop_member',
        actor_user_id: placed.w.shop.ownerId,
        created_at: acceptedAt,
      },
      {
        order_id: order.id,
        shop_order_id: null,
        type: 'order.note',
        visibility: 'internal',
        data: JSON.stringify({ text: 'Asked the shop to pack with care' }),
        actor_type: 'platform_staff',
        actor_user_id: staffId,
        created_at: noteAt,
      },
    ])

    const response = await call(placed.client, 'GET', pathOf(placed.number))
    assert.equal(response.status, 200, response.text)
    const [first] = response.body.data.shop_orders
    assert.equal(first.status, 'accepted')
    assert.deepEqual(first.shipment, {
      status: 'shipped',
      courier_name: 'Nepal Can Move',
      tracking_number: 'NCM4815162342',
      tracking_url: 'https://courier.example/track/NCM4815162342',
      shipped_at: shippedAt.toISOString(),
      delivered_at: null,
    })
    assert.deepEqual(first.timeline, [
      { type: 'order.placed', at: placedAt.toISOString() },
      { type: 'shop_order.accepted', at: acceptedAt.toISOString() },
    ])
    assert.isFalse(first.can_cancel)
    const text = JSON.stringify(response.body)
    for (const hidden of ['order.note', 'shop_order.placed', 'Asked the shop']) {
      assert.notInclude(text, hidden)
    }
  })

  test('T-ORD-015 a package is late once its promise has passed, not while it is still within it [T-ORD-010]', async ({
    assert,
  }) => {
    const { user, client } = await customer()
    const shopId = await insertShop()
    // Placed five days ago with a three-day promise: late. Placed a day ago with the same: not yet.
    const late = await insertAccountOrder(user.id, [shopId], { placedAt: daysAgo(5) })
    const onTime = await insertAccountOrder(user.id, [shopId], { placedAt: daysAgo(1) })
    // A same-day promise placed two days ago counts as one day: late.
    const sameDay = await insertAccountOrder(user.id, [shopId], {
      placedAt: daysAgo(2),
      estMaxDays: 0,
    })

    const lateAnswer = await call(client, 'GET', pathOf(late.number))
    assert.equal(lateAnswer.status, 200, lateAnswer.text)
    assert.isTrue(lateAnswer.body.data.shop_orders[0].late)
    const onTimeAnswer = await call(client, 'GET', pathOf(onTime.number))
    assert.equal(onTimeAnswer.status, 200, onTimeAnswer.text)
    assert.isFalse(onTimeAnswer.body.data.shop_orders[0].late)
    const sameDayAnswer = await call(client, 'GET', pathOf(sameDay.number))
    assert.equal(sameDayAnswer.status, 200, sameDayAnswer.text)
    assert.isTrue(sameDayAnswer.body.data.shop_orders[0].late)

    // The inserted snapshot opens for its owner too.
    assert.deepEqual(lateAnswer.body.data.shipping_address, {
      recipient_name: SNAPSHOT_RECIPIENT.name,
      recipient_phone_masked: `******${SNAPSHOT_RECIPIENT.last4}`,
      province: 'Bagmati',
      district: 'Kathmandu',
      local_level: 'Kathmandu Metropolitan City',
      ward_no: 10,
      area_tole: SNAPSHOT_RECIPIENT.area,
      street_landmark: SNAPSHOT_RECIPIENT.landmark,
    })

    // Delivered, the late package is no longer late.
    await db
      .from('shop_orders')
      .where('id', late.shopOrders[0].id)
      .update({ status: 'accepted', accepted_at: new Date() })
    const deliveredAt = new Date()
    await db.table('shipments').insert({
      shop_order_id: late.shopOrders[0].id,
      shop_id: shopId,
      status: 'delivered',
      courier_name: 'Nepal Can Move',
      shipped_at: new Date(deliveredAt.getTime() - DAY),
      delivered_at: deliveredAt,
      return_window_ends_at: new Date(deliveredAt.getTime() + 7 * DAY),
      attempt_count: 1,
      created_at: deliveredAt,
      updated_at: deliveredAt,
    })
    const deliveredAnswer = await call(client, 'GET', pathOf(late.number))
    assert.equal(deliveredAnswer.status, 200, deliveredAnswer.text)
    assert.isFalse(deliveredAnswer.body.data.shop_orders[0].late)
    assert.equal(deliveredAnswer.body.data.shop_orders[0].shipment.status, 'delivered')
  })
})
