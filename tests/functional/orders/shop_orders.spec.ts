import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import {
  PHONE,
  PHONE_E164,
  PLACED_TOTAL,
  SNAPSHOT_RECIPIENT,
  forgetMade,
  insertAccountOrder,
  npr,
  placedGuestOrder,
} from '#tests/support/checkout'
import { send, signIn } from '#tests/support/courier_http'
import { useJobBoss } from '#tests/support/jobs'
import { insertShop, insertUser } from '#tests/support/schema_rows'
import { addMember, createOwnerShop, setShopStatus } from '#tests/support/shops'

/*
 * The seller's orders over the JSON API: `listShopOrders` (`GET /api/v1/seller/
 * shops/{shopSlug}/orders`) and `getShopOrder` (`GET …/orders/{shopOrderNumber}`)
 * (06 §13.5, §6.3, §3.6; 02 J-12 steps 1 to 3, AC-J12-01, AC-J12-02; 01 FR-ORD-008;
 * 07 §5.2; R1-S part 6a). A guest order placed through the real `placeOrder`
 * (`placedGuestOrder`: the tee shop's standard cart, 399700, the guest's recipient)
 * is the order of the detail's contract test; orders that need an explicit time,
 * several per shop or two shop orders are inserted row by row
 * (`insertAccountOrder`, recipient `SNAPSHOT_RECIPIENT`). Statuses, shipments and
 * events are written as the later parts will write them, within the CHECKs of 04a
 * §11.2, §11.4 and §11.5. The transformer member by member is
 * tests/unit/orders/shop_order_seller_transformer.spec.ts and the window's
 * boundaries tests/unit/orders/contact_window.spec.ts.
 *
 * - T-ORD-016, `listShopOrders`: the shop's orders newest first, member by member,
 *   by cursor; `status` (`awaiting_payment` matches nothing); `due_asc`, the
 *   default with `status=awaiting_acceptance` and refused without it; `late` in
 *   the query, so pages hold late rows only; `from` and `to` as Kathmandu days;
 *   every other parameter or value 400 `INVALID_QUERY_PARAMETER`; a cursor of
 *   another shop's list only moves inside this shop's (T-API-003).
 * - T-ORD-016, `getShopOrder`: the `SellerShopOrder` contract member by member;
 *   the live shipment, the timeline (this shop order's and the order's own `shop`
 *   and `customer` events, never an `internal` one or another shop order's), the
 *   lines of this shop order only; no query parameter.
 * - T-SEC-001: another shop's order is missing from the list and 404 on the
 *   detail, with the body of an unknown number; a shop order that never reached
 *   `awaiting_acceptance` (07 §5.2 rule 0) is neither listed nor shown; a
 *   non-member gets 404.
 * - T-SEC-030 and T-SEC-031: every role with `shop.orders.view` reads, a
 *   `catalog_editor` gets 403; the "orders view" gate opens while `active` or
 *   `suspended`.
 * - T-SEC-033: the recipient unmasked for the owner, a manager and an
 *   `order_fulfiller` while the shop order is open and for 30 days after it ends,
 *   masked for a `viewer` and 30 days and a minute after completion; no list row
 *   has `recipient` for any role; no answer holds the customer's email or account.
 *
 * Each test's shop is its own, signed in as its owner (`createOwnerShop`). The
 * limiter store commits on its own connection, so each test deletes the keys the
 * guests made (`forgetMade`, docs/10 §3.3).
 */

const listPath = (slug: string) => `/api/v1/seller/shops/${slug}/orders`
const orderPath = (slug: string, number: string) => `${listPath(slug)}/${number}`

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const hoursAgo = (hours: number) => new Date(Date.now() - hours * HOUR)
const daysAgo = (days: number) => new Date(Date.now() - days * DAY)
const hoursFromNow = (hours: number) => new Date(Date.now() + hours * HOUR)

// The recipient `insertAccountOrder` seals, as the masked form shows it.
const SNAPSHOT_MASKED = {
  name_initial: 'G',
  district: 'Kathmandu',
  phone_last4: SNAPSHOT_RECIPIENT.last4,
}

// A problem body without its `request_id`, which differs per request.
const withoutRequestId = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([member]) => member !== 'request_id'))

// Every key of a JSON value, at any depth.
function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysOf)
  if (typeof value !== 'object' || value === null) return []
  return Object.entries(value).flatMap(([key, member]) => [key, ...keysOf(member)])
}

const numbersOf = (body: { data: { number: string }[] }) => body.data.map((row) => row.number)

// A shop of its own, signed in as its owner.
async function sellerShop() {
  const shop = await createOwnerShop()
  return { shop, owner: await signIn(shop.ownerId) }
}

// One account order of `shopId` placed at `placedAt`, and its one shop order.
async function orderOf(
  shopId: string,
  placedAt: Date,
  options: { estMaxDays?: number; acceptanceDueAt?: Date } = {}
) {
  const order = await insertAccountOrder(await insertUser(), [shopId], { placedAt, ...options })
  return { ...order, shopOrder: order.shopOrders[0] }
}

/*
 * Moves a shop order to `status` at `at`, with the reason and the time column its
 * CHECKs tie to the state (04a §11.2), as the transitions of later parts will.
 */
async function moveTo(
  shopOrderId: string,
  status: 'accepted' | 'completed' | 'cancelled' | 'rejected',
  at: Date
) {
  const values: Record<string, unknown> = { status }
  if (status === 'accepted') values.accepted_at = at
  if (status === 'completed') {
    values.accepted_at = new Date(at.getTime() - 10 * DAY)
    values.completed_at = at
  }
  if (status === 'cancelled') {
    values.cancel_reason = 'acceptance_timeout'
    values.cancelled_at = at
  }
  if (status === 'rejected') {
    values.rejection_reason = 'out_of_stock'
    values.rejected_at = at
  }
  await db.from('shop_orders').where('id', shopOrderId).update(values)
}

// A shop order the shop never saw (07 §5.2 rule 0): still awaiting payment, so no deadline.
async function hide(shopOrderId: string) {
  await db
    .from('shop_orders')
    .where('id', shopOrderId)
    .update({ status: 'awaiting_payment', acceptance_due_at: null })
}

// A shipment of the manual path, as `recordFulfillmentEvent` leaves it.
async function insertShipment(
  shopOrderId: string,
  shopId: string,
  status: 'shipped' | 'delivered',
  at: Date
) {
  await db.table('shipments').insert({
    shop_order_id: shopOrderId,
    shop_id: shopId,
    status,
    courier_name: 'Nepal Can Move',
    tracking_number: 'NCM4815162342',
    tracking_url: 'https://courier.example/track/NCM4815162342',
    shipped_at: at,
    delivered_at: status === 'delivered' ? at : null,
    return_window_ends_at: status === 'delivered' ? new Date(at.getTime() + 7 * DAY) : null,
    attempt_count: 1,
    created_at: at,
    updated_at: at,
  })
}

test.group('T-ORD-016 listShopOrders', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test("T-ORD-016 the shop's orders newest first, member by member, paged by cursor; another shop's and one it never saw are missing [T-SEC-001, T-SEC-033]", async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const newest = await orderOf(shop.shopId, hoursAgo(1))
    const middle = await orderOf(shop.shopId, daysAgo(1))
    const oldest = await orderOf(shop.shopId, daysAgo(2))
    const elsewhere = await orderOf(await insertShop(), hoursAgo(2))
    const unseen = await orderOf(shop.shopId, hoursAgo(3))
    await hide(unseen.shopOrder.id)

    const response = await send(owner, 'GET', listPath(shop.slug))
    assert.equal(response.status, 200, response.text)
    assert.include(response.headers.get('cache-control') ?? '', 'no-store')
    assert.sameMembers(Object.keys(response.body), ['data', 'meta'])
    assert.deepEqual(response.body.meta, { limit: 25, next_cursor: null })
    assert.deepEqual(numbersOf(response.body), [
      newest.shopOrder.number,
      middle.shopOrder.number,
      oldest.shopOrder.number,
    ])
    assert.notInclude(numbersOf(response.body), elsewhere.shopOrder.number)
    assert.notInclude(numbersOf(response.body), unseen.shopOrder.number)

    const order = await db.from('orders').where('id', newest.id).firstOrFail()
    const row = await db.from('shop_orders').where('id', newest.shopOrder.id).firstOrFail()
    assert.deepEqual(response.body.data[0], {
      number: newest.shopOrder.number,
      order_number: newest.number,
      status: 'awaiting_acceptance',
      placed_at: new Date(order.placed_at).toISOString(),
      acceptance_due_at: new Date(row.acceptance_due_at).toISOString(),
      late: false,
      item_count: 2,
      total: npr(110000),
      payment: { method: 'cod', status: 'awaiting_collection' },
      shipment_status: null,
      recipient_masked: SNAPSHOT_MASKED,
    })
    // Never the recipient, an ID, the account or the email (07 §5.2 rules 1 and 3).
    const keys = keysOf(response.body)
    for (const hidden of ['recipient', 'id', 'customer_user_id', 'customer_email_snapshot']) {
      assert.notInclude(keys, hidden)
    }
    const text = JSON.stringify(response.body)
    for (const hidden of [
      SNAPSHOT_RECIPIENT.name,
      SNAPSHOT_RECIPIENT.area,
      SNAPSHOT_RECIPIENT.landmark,
      'buyer@example.com',
      order.customer_user_id as string,
    ]) {
      assert.notInclude(text, hidden)
    }

    // Two at a time: a cursor to the second page, then none.
    const first = await send(owner, 'GET', `${listPath(shop.slug)}?limit=2`)
    assert.equal(first.status, 200, first.text)
    assert.deepEqual(numbersOf(first.body), [newest.shopOrder.number, middle.shopOrder.number])
    assert.isString(first.body.meta.next_cursor)
    const second = await send(
      owner,
      'GET',
      `${listPath(shop.slug)}?limit=2&cursor=${encodeURIComponent(first.body.meta.next_cursor)}`
    )
    assert.equal(second.status, 200, second.text)
    assert.deepEqual(numbersOf(second.body), [oldest.shopOrder.number])
    assert.deepEqual(second.body.meta, { limit: 2, next_cursor: null })
  })

  test('T-ORD-016 an empty shop answers an empty list', async ({ assert }) => {
    const { shop, owner } = await sellerShop()
    const response = await send(owner, 'GET', listPath(shop.slug))
    assert.equal(response.status, 200, response.text)
    assert.deepEqual(response.body, { data: [], meta: { limit: 25, next_cursor: null } })
  })

  test('T-ORD-016 status keeps one status; awaiting_payment matches nothing [T-SEC-001]', async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const waiting = await orderOf(shop.shopId, hoursAgo(1))
    const accepted = await orderOf(shop.shopId, hoursAgo(2))
    await moveTo(accepted.shopOrder.id, 'accepted', hoursAgo(1))
    const rejected = await orderOf(shop.shopId, hoursAgo(3))
    await moveTo(rejected.shopOrder.id, 'rejected', hoursAgo(2))
    const unseen = await orderOf(shop.shopId, hoursAgo(4))
    await hide(unseen.shopOrder.id)

    const byStatus = async (status: string) => {
      const response = await send(owner, 'GET', `${listPath(shop.slug)}?status=${status}`)
      assert.equal(response.status, 200, response.text)
      return numbersOf(response.body)
    }
    assert.deepEqual(await byStatus('accepted'), [accepted.shopOrder.number])
    assert.deepEqual(await byStatus('rejected'), [rejected.shopOrder.number])
    assert.deepEqual(await byStatus('awaiting_acceptance'), [waiting.shopOrder.number])
    assert.deepEqual(await byStatus('awaiting_payment'), [])
    assert.deepEqual(await byStatus('completed'), [])
  })

  test('T-ORD-016 the new-orders tab lists the soonest deadline first by default, pages ascending, and takes created_desc', async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const late = await orderOf(shop.shopId, hoursAgo(3), { acceptanceDueAt: hoursFromNow(30) })
    const soon = await orderOf(shop.shopId, hoursAgo(2), { acceptanceDueAt: hoursFromNow(10) })
    const mid = await orderOf(shop.shopId, hoursAgo(1), { acceptanceDueAt: hoursFromNow(20) })
    const accepted = await orderOf(shop.shopId, hoursAgo(4), { acceptanceDueAt: hoursFromNow(5) })
    await moveTo(accepted.shopOrder.id, 'accepted', hoursAgo(1))
    const tab = `${listPath(shop.slug)}?status=awaiting_acceptance`

    const byDue = await send(owner, 'GET', tab)
    assert.equal(byDue.status, 200, byDue.text)
    const ascending = [soon.shopOrder.number, mid.shopOrder.number, late.shopOrder.number]
    assert.deepEqual(numbersOf(byDue.body), ascending)
    const explicit = await send(owner, 'GET', `${tab}&sort=due_asc`)
    assert.deepEqual(numbersOf(explicit.body), ascending)

    const first = await send(owner, 'GET', `${tab}&limit=2`)
    assert.deepEqual(numbersOf(first.body), ascending.slice(0, 2))
    const cursor = encodeURIComponent(first.body.meta.next_cursor)
    const second = await send(owner, 'GET', `${tab}&limit=2&cursor=${cursor}`)
    assert.equal(second.status, 200, second.text)
    assert.deepEqual(numbersOf(second.body), ascending.slice(2))
    assert.isNull(second.body.meta.next_cursor)

    const newest = await send(owner, 'GET', `${tab}&sort=created_desc`)
    assert.equal(newest.status, 200, newest.text)
    assert.deepEqual(numbersOf(newest.body), [
      mid.shopOrder.number,
      soon.shopOrder.number,
      late.shopOrder.number,
    ])
    // A cursor of the deadline order is refused by the newest-first one.
    const crossed = await send(owner, 'GET', `${tab}&sort=created_desc&limit=2&cursor=${cursor}`)
    assert.equal(crossed.status, 400, crossed.text)
    assert.equal(crossed.body.errors[0].field, 'cursor')
  })

  test('T-ORD-016 late is a condition of the query: the flag on each row, its pages, and the detail agree [T-ORD-010]', async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    // A three-day promise placed five and six days ago: late. A day ago: not yet.
    const lateNewer = await orderOf(shop.shopId, daysAgo(5))
    const lateOlder = await orderOf(shop.shopId, daysAgo(6))
    const onTime = await orderOf(shop.shopId, daysAgo(1))
    // Late by the promise, but delivered: not late. Completed: never late.
    const delivered = await orderOf(shop.shopId, daysAgo(7))
    await moveTo(delivered.shopOrder.id, 'accepted', daysAgo(6))
    await insertShipment(delivered.shopOrder.id, shop.shopId, 'delivered', daysAgo(1))
    const completed = await orderOf(shop.shopId, daysAgo(8))
    await moveTo(completed.shopOrder.id, 'completed', daysAgo(1))

    const late = await send(owner, 'GET', `${listPath(shop.slug)}?late=true`)
    assert.equal(late.status, 200, late.text)
    assert.deepEqual(numbersOf(late.body), [lateNewer.shopOrder.number, lateOlder.shopOrder.number])
    for (const row of late.body.data) assert.isTrue(row.late, row.number)

    const notLate = await send(owner, 'GET', `${listPath(shop.slug)}?late=false`)
    assert.equal(notLate.status, 200, notLate.text)
    assert.deepEqual(numbersOf(notLate.body), [
      onTime.shopOrder.number,
      delivered.shopOrder.number,
      completed.shopOrder.number,
    ])
    for (const row of notLate.body.data) assert.isFalse(row.late, row.number)
    assert.equal(notLate.body.data[1].shipment_status, 'delivered')

    // One late row a page: the cursor pages through the late rows only.
    const page1 = await send(owner, 'GET', `${listPath(shop.slug)}?late=true&limit=1`)
    assert.deepEqual(numbersOf(page1.body), [lateNewer.shopOrder.number])
    const cursor = encodeURIComponent(page1.body.meta.next_cursor)
    const page2 = await send(
      owner,
      'GET',
      `${listPath(shop.slug)}?late=true&limit=1&cursor=${cursor}`
    )
    assert.deepEqual(numbersOf(page2.body), [lateOlder.shopOrder.number])
    assert.isNull(page2.body.meta.next_cursor)

    // The list's flag is the detail's flag (`LATE_SQL` and `isShopOrderLate`).
    const all = await send(owner, 'GET', listPath(shop.slug))
    for (const row of all.body.data as { number: string; late: boolean }[]) {
      const detail = await send(owner, 'GET', orderPath(shop.slug, row.number))
      assert.equal(detail.body.data.late, row.late, row.number)
    }
  })

  test('T-ORD-016 from and to are Kathmandu days, each inclusive', async ({ assert }) => {
    const { shop, owner } = await sellerShop()
    // Kathmandu is UTC+05:45: 18:15Z is midnight there.
    const nov10Late = await orderOf(shop.shopId, new Date('2026-11-10T18:14:59.000Z'))
    const nov11Start = await orderOf(shop.shopId, new Date('2026-11-10T18:15:00.000Z'))
    const nov11Late = await orderOf(shop.shopId, new Date('2026-11-11T18:14:59.000Z'))
    const nov12Start = await orderOf(shop.shopId, new Date('2026-11-11T18:15:00.000Z'))
    const between = async (query: string) => {
      const response = await send(owner, 'GET', `${listPath(shop.slug)}?${query}`)
      assert.equal(response.status, 200, response.text)
      return numbersOf(response.body)
    }
    assert.deepEqual(await between('from=2026-11-11'), [
      nov12Start.shopOrder.number,
      nov11Late.shopOrder.number,
      nov11Start.shopOrder.number,
    ])
    assert.deepEqual(await between('to=2026-11-10'), [nov10Late.shopOrder.number])
    assert.deepEqual(await between('from=2026-11-11&to=2026-11-11'), [
      nov11Late.shopOrder.number,
      nov11Start.shopOrder.number,
    ])
  })

  test('T-ORD-016 listShopOrders refuses {label} with 400 INVALID_QUERY_PARAMETER')
    .with([
      { label: 'an unknown parameter', query: 'q=tee', field: 'q' },
      { label: 'an unknown status', query: 'status=paused', field: 'status' },
      { label: 'a repeated status', query: 'status=accepted&status=completed', field: 'status' },
      { label: 'a late that is not a boolean', query: 'late=yes', field: 'late' },
      { label: 'a 13th month', query: 'from=2026-13-01', field: 'from' },
      { label: 'a 30 February', query: 'from=2026-02-30', field: 'from' },
      { label: 'a date in another shape', query: 'to=11/01/2026', field: 'to' },
      { label: 'a to before from', query: 'from=2026-11-02&to=2026-11-01', field: 'to' },
      { label: 'an unknown sort', query: 'sort=price_asc', field: 'sort' },
      { label: 'due_asc without a status', query: 'sort=due_asc', field: 'sort' },
      {
        label: 'due_asc with another status',
        query: 'status=accepted&sort=due_asc',
        field: 'sort',
      },
      { label: 'a limit of 0', query: 'limit=0', field: 'limit' },
      { label: 'a limit of 101', query: 'limit=101', field: 'limit' },
      {
        label: 'a cursor this list did not make',
        query: 'cursor=bm90LWEtY3Vyc29y',
        field: 'cursor',
      },
    ])
    .run(async ({ assert }, { query, field }) => {
      const { shop, owner } = await sellerShop()
      const response = await send(owner, 'GET', `${listPath(shop.slug)}?${query}`)
      assert.equal(response.status, 400, response.text)
      assert.equal(response.body.code, 'INVALID_QUERY_PARAMETER')
      assert.equal(response.body.errors[0].field, field)
    })

  test("T-API-003 a cursor made for other filters is 400; another shop's cursor only moves inside this shop", async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    await orderOf(shop.shopId, hoursAgo(1))
    await orderOf(shop.shopId, hoursAgo(2))
    const accepted = await send(owner, 'GET', `${listPath(shop.slug)}?status=accepted&limit=1`)
    assert.equal(accepted.status, 200, accepted.text)
    const first = await send(owner, 'GET', `${listPath(shop.slug)}?limit=1`)
    const cursor = encodeURIComponent(first.body.meta.next_cursor)
    const otherFilters = await send(
      owner,
      'GET',
      `${listPath(shop.slug)}?status=completed&limit=1&cursor=${cursor}`
    )
    assert.equal(otherFilters.status, 400, otherFilters.text)
    assert.equal(otherFilters.body.errors[0].field, 'cursor')

    // The same cursor on another shop's list: that shop's rows only.
    const other = await sellerShop()
    const theirs = await orderOf(other.shop.shopId, daysAgo(1))
    const moved = await send(
      other.owner,
      'GET',
      `${listPath(other.shop.slug)}?limit=1&cursor=${cursor}`
    )
    assert.equal(moved.status, 200, moved.text)
    assert.deepEqual(numbersOf(moved.body), [theirs.shopOrder.number])
  })
})

test.group('T-ORD-016 getShopOrder', (group) => {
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

  test('T-ORD-016 getShopOrder answers the SellerShopOrder contract for the owner, the recipient opened, and no email, account or ID [T-SEC-033]', async ({
    assert,
  }) => {
    const placed = await placedGuestOrder({ customer_note: 'Please ring the bell twice.' })
    const shop = placed.w.shop
    const order = await db.from('orders').where('number', placed.number).firstOrFail()
    const shopOrder = await db.from('shop_orders').where('order_id', order.id).firstOrFail()
    const lines = await db
      .from('order_items')
      .where('shop_order_id', shopOrder.id)
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc')
    const events = await db
      .from('order_events')
      .where('order_id', order.id)
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc')
    const province = await db.from('provinces').where('code', '3').firstOrFail()
    const district = await db.from('districts').where('code', '306').firstOrFail()
    const localLevel = await db.from('local_levels').where('code', '30608').firstOrFail()

    const response = await send(placed.w.owner, 'GET', orderPath(shop.slug, shopOrder.number))
    assert.equal(response.status, 200, response.text)
    assert.include(response.headers.get('cache-control') ?? '', 'no-store')
    assert.deepEqual(response.body, {
      data: {
        number: shopOrder.number,
        order_number: placed.number,
        status: 'awaiting_acceptance',
        placed_at: new Date(order.placed_at).toISOString(),
        acceptance_due_at: new Date(shopOrder.acceptance_due_at).toISOString(),
        late: false,
        items: lines.map((line) => ({
          title: line.product_title_snapshot,
          variant_label: line.variant_label_snapshot,
          sku: line.sku_snapshot,
          quantity: line.quantity,
          rejected_quantity: 0,
          unit_price: npr(Number(line.unit_price_minor)),
          line_total: npr(Number(line.line_total_minor)),
        })),
        shipping_fee: npr(Number(shopOrder.shipping_fee_minor)),
        total: npr(PLACED_TOTAL),
        customer_note: 'Please ring the bell twice.',
        payment: { method: 'cod', status: 'awaiting_collection', amount_due: npr(PLACED_TOTAL) },
        shipment: null,
        timeline: events.map((event) => ({
          type: event.type,
          at: new Date(event.created_at).toISOString(),
        })),
        verification: { status: 'pending' },
        recipient: {
          name: 'Sita Shrestha',
          phone: PHONE_E164,
          address: {
            province: province.name_en,
            district: district.name_en,
            local_level: localLevel.name_en,
            ward_no: 5,
            area_tole: 'Thamel',
            street_landmark: 'Near the Garden of Dreams',
          },
        },
        recipient_masked: {
          name_initial: 'S',
          district: district.name_en,
          phone_last4: PHONE.slice(-4),
        },
      },
    })
    assert.lengthOf(lines, 2)
    assert.sameMembers(
      events.map((event) => event.type),
      ['order.placed', 'shop_order.placed']
    )

    // Never an ID, the account or the email (07 §5.2 rule 3).
    const keys = keysOf(response.body)
    for (const hidden of [
      'id',
      'order_id',
      'shop_id',
      'customer_user_id',
      'customer_email_snapshot',
      'email',
      'commission_minor',
      'commission_total_minor',
      'recipient_phone_enc',
      'recipient_name_enc',
    ]) {
      assert.notInclude(keys, hidden)
    }
    const text = JSON.stringify(response.body)
    for (const hidden of ['sita@example.com', order.id, shopOrder.id, shop.shopId]) {
      assert.notInclude(text, hidden)
    }

    // The number in any case is the same shop order (06 §3.1).
    const lower = await send(
      placed.w.owner,
      'GET',
      orderPath(shop.slug, shopOrder.number.toLowerCase())
    )
    assert.equal(lower.status, 200, lower.text)
    assert.deepEqual(lower.body, response.body)
  })

  test("T-SEC-001 another shop's number, an unknown one, one the shop never saw and a malformed one answer one 404 body", async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const elsewhere = await orderOf(await insertShop(), hoursAgo(1))
    const unseen = await orderOf(shop.shopId, hoursAgo(2))
    await hide(unseen.shopOrder.id)
    // Cancelled before it ever reached the shop (`payment_expired`, 07 §5.2 rule 0).
    const expired = await orderOf(shop.shopId, hoursAgo(3))
    await db
      .from('shop_orders')
      .where('id', expired.shopOrder.id)
      .update({
        status: 'cancelled',
        cancel_reason: 'payment_expired',
        cancelled_at: hoursAgo(2),
        acceptance_due_at: null,
      })
    const bodies: Record<string, unknown>[] = []
    const misses: [string, string][] = [
      ["another shop's number", elsewhere.shopOrder.number],
      ['an unknown number', 'DN-ZZZZZZZ-1'],
      ['a shop order awaiting payment', unseen.shopOrder.number],
      ['a shop order cancelled before acceptance', expired.shopOrder.number],
      ['a number of the wrong shape', 'NOT-AN-ORDER'],
    ]
    for (const [label, number] of misses) {
      const response = await send(owner, 'GET', orderPath(shop.slug, number))
      assert.equal(response.status, 404, label)
      assert.equal(response.body.code, 'NOT_FOUND', label)
      bodies.push(withoutRequestId(response.body))
    }
    for (const body of bodies) assert.deepEqual(body, bodies[0])

    // Neither unseen shop order is listed, whatever the status asked for.
    for (const status of ['awaiting_payment', 'cancelled']) {
      const listed = await send(owner, 'GET', `${listPath(shop.slug)}?status=${status}`)
      assert.deepEqual(numbersOf(listed.body), [], status)
    }
  })

  test("T-SEC-001 a non-member gets 404 on the shop's order routes; the owner of another shop reads only their own", async ({
    assert,
  }) => {
    const { shop } = await sellerShop()
    const own = await orderOf(shop.shopId, hoursAgo(1))
    const other = await sellerShop()
    for (const path of [listPath(shop.slug), orderPath(shop.slug, own.shopOrder.number)]) {
      const response = await send(other.owner, 'GET', path)
      assert.equal(response.status, 404, path)
    }
    // Under their own slug, the number of the first shop's order is a miss.
    const crossed = await send(other.owner, 'GET', orderPath(other.shop.slug, own.shopOrder.number))
    assert.equal(crossed.status, 404, crossed.text)
  })

  test('T-ORD-016 getShopOrder takes no query parameter', async ({ assert }) => {
    const { shop, owner } = await sellerShop()
    const own = await orderOf(shop.shopId, hoursAgo(1))
    const response = await send(
      owner,
      'GET',
      `${orderPath(shop.slug, own.shopOrder.number)}?expand=items`
    )
    assert.equal(response.status, 400, response.text)
    assert.equal(response.body.code, 'INVALID_QUERY_PARAMETER')
  })

  test("T-ORD-016 the live shipment, the shop order's own lines, and its timeline: its shop and customer events and the order's own, never internal ones or another shop order's", async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const secondShopId = await insertShop()
    const order = await insertAccountOrder(await insertUser(), [shop.shopId, secondShopId], {
      placedAt: hoursAgo(5),
    })
    const [ours, theirs] = order.shopOrders
    await moveTo(ours.id, 'accepted', hoursAgo(4))
    const shippedAt = hoursAgo(2)
    await insertShipment(ours.id, shop.shopId, 'shipped', shippedAt)
    const event = (
      shopOrderId: string | null,
      type: string,
      visibility: 'customer' | 'shop' | 'internal',
      at: Date
    ) => ({
      order_id: order.id,
      shop_order_id: shopOrderId,
      type,
      visibility,
      data: JSON.stringify({}),
      actor_type: 'system',
      actor_user_id: null,
      created_at: at,
    })
    // now() is constant inside the test transaction, so each row is given its own time.
    await db
      .table('order_events')
      .insert([
        event(null, 'order.placed', 'customer', hoursAgo(5)),
        event(ours.id, 'shop_order.placed', 'shop', hoursAgo(5)),
        event(theirs.id, 'shop_order.placed', 'shop', hoursAgo(5)),
        event(ours.id, 'shop_order.accepted', 'customer', hoursAgo(4)),
        event(null, 'order.note', 'internal', hoursAgo(3)),
        event(theirs.id, 'shop_order.rejected', 'customer', hoursAgo(3)),
        event(ours.id, 'shipment.shipped', 'customer', hoursAgo(2)),
      ])

    const response = await send(owner, 'GET', orderPath(shop.slug, ours.number))
    assert.equal(response.status, 200, response.text)
    const data = response.body.data
    assert.equal(data.status, 'accepted')
    assert.deepEqual(data.shipment, {
      status: 'shipped',
      courier_name: 'Nepal Can Move',
      tracking_number: 'NCM4815162342',
      tracking_url: 'https://courier.example/track/NCM4815162342',
      attempt_count: 1,
      shipped_at: shippedAt.toISOString(),
      delivered_at: null,
    })
    assert.deepEqual(
      data.timeline.map((entry: { type: string }) => entry.type),
      ['order.placed', 'shop_order.placed', 'shop_order.accepted', 'shipment.shipped']
    )
    // Its own line only, and its own total, not the order's.
    assert.lengthOf(data.items, 1)
    assert.deepEqual(data.total, npr(110000))
    assert.notInclude(JSON.stringify(response.body), theirs.number)
    assert.notInclude(JSON.stringify(response.body), 'shop_order.rejected')

    // The list shows the shipment's status.
    const listed = await send(owner, 'GET', listPath(shop.slug))
    assert.equal(listed.body.data[0].shipment_status, 'shipped')
  })
})

test.group('T-SEC-033 the contact window', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  const SNAPSHOT_RECIPIENT_JSON = {
    name: SNAPSHOT_RECIPIENT.name,
    phone: `+977981234${SNAPSHOT_RECIPIENT.last4}`,
    address: {
      province: 'Bagmati',
      district: 'Kathmandu',
      local_level: 'Kathmandu Metropolitan City',
      ward_no: 10,
      area_tole: SNAPSHOT_RECIPIENT.area,
      street_landmark: SNAPSHOT_RECIPIENT.landmark,
    },
  }

  test(
    'T-SEC-033 an open shop order shows the recipient to the {role}; the viewer gets the masked form only [AC-J12-02, T-SEC-030]'
  )
    .with([
      { role: 'owner', unmasked: true },
      { role: 'manager', unmasked: true },
      { role: 'order_fulfiller', unmasked: true },
      { role: 'viewer', unmasked: false },
    ])
    .run(async ({ assert }, { role, unmasked }) => {
      const shop = await createOwnerShop()
      const userId = role === 'owner' ? shop.ownerId : await addMember(shop.shopId, role)
      const browser = await signIn(userId)
      const waiting = await orderOf(shop.shopId, hoursAgo(1))
      const accepted = await orderOf(shop.shopId, hoursAgo(2))
      await moveTo(accepted.shopOrder.id, 'accepted', hoursAgo(1))
      for (const number of [waiting.shopOrder.number, accepted.shopOrder.number]) {
        const response = await send(browser, 'GET', orderPath(shop.slug, number))
        assert.equal(response.status, 200, response.text)
        assert.deepEqual(
          response.body.data.recipient,
          unmasked ? SNAPSHOT_RECIPIENT_JSON : null,
          number
        )
        assert.deepEqual(response.body.data.recipient_masked, SNAPSHOT_MASKED)
        if (!unmasked) {
          const text = JSON.stringify(response.body)
          for (const hidden of [
            SNAPSHOT_RECIPIENT.name,
            SNAPSHOT_RECIPIENT.area,
            SNAPSHOT_RECIPIENT.landmark,
          ]) {
            assert.notInclude(text, hidden)
          }
        }
      }
    })

  test('T-SEC-033 a catalog_editor, without shop.orders.view, gets 403 on both operations [T-SEC-030]', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const editor = await signIn(await addMember(shop.shopId, 'catalog_editor'))
    const own = await orderOf(shop.shopId, hoursAgo(1))
    for (const path of [listPath(shop.slug), orderPath(shop.slug, own.shopOrder.number)]) {
      const response = await send(editor, 'GET', path)
      assert.equal(response.status, 403, path)
      assert.equal(response.body.code, 'FORBIDDEN', path)
    }
  })

  test('T-SEC-033 after the shop order ends: {label}')
    .with([
      {
        label: 'completed 30 days less a minute ago, shown',
        status: 'completed' as const,
        ago: 30 * DAY - MINUTE,
        unmasked: true,
      },
      {
        label: 'completed 30 days and a minute ago, masked',
        status: 'completed' as const,
        ago: 30 * DAY + MINUTE,
        unmasked: false,
      },
      {
        label: 'rejected 29 days ago, shown',
        status: 'rejected' as const,
        ago: 29 * DAY,
        unmasked: true,
      },
      {
        label: 'cancelled 31 days ago, masked',
        status: 'cancelled' as const,
        ago: 31 * DAY,
        unmasked: false,
      },
    ])
    .run(async ({ assert }, { status, ago, unmasked }) => {
      const { shop, owner } = await sellerShop()
      const ended = await orderOf(shop.shopId, new Date(Date.now() - ago - 10 * DAY))
      await moveTo(ended.shopOrder.id, status, new Date(Date.now() - ago))
      const response = await send(owner, 'GET', orderPath(shop.slug, ended.shopOrder.number))
      assert.equal(response.status, 200, response.text)
      assert.deepEqual(response.body.data.recipient, unmasked ? SNAPSHOT_RECIPIENT_JSON : null)
      assert.deepEqual(response.body.data.recipient_masked, SNAPSHOT_MASKED)
    })

  test(
    'T-SEC-033 no list row has recipient, and no answer the email or the account, for the {role}'
  )
    .with([{ role: 'owner' }, { role: 'manager' }, { role: 'order_fulfiller' }, { role: 'viewer' }])
    .run(async ({ assert }, { role }) => {
      const shop = await createOwnerShop()
      const userId = role === 'owner' ? shop.ownerId : await addMember(shop.shopId, role)
      const browser = await signIn(userId)
      const own = await orderOf(shop.shopId, hoursAgo(1))
      const order = await db.from('orders').where('id', own.id).firstOrFail()
      const list = await send(browser, 'GET', listPath(shop.slug))
      assert.equal(list.status, 200, list.text)
      assert.lengthOf(list.body.data, 1)
      assert.notInclude(keysOf(list.body), 'recipient')
      const detail = await send(browser, 'GET', orderPath(shop.slug, own.shopOrder.number))
      assert.equal(detail.status, 200, detail.text)
      for (const body of [list.body, detail.body]) {
        const keys = keysOf(body)
        assert.notInclude(keys, 'customer_user_id')
        assert.notInclude(keys, 'customer_email_snapshot')
        assert.notInclude(keys, 'email')
        const text = JSON.stringify(body)
        assert.notInclude(text, 'buyer@example.com')
        assert.notInclude(text, order.customer_user_id as string)
      }
    })

  test('T-SEC-031 the orders view gate: {status} {mode}')
    .with([
      { status: 'pending_review' as const, mode: null, expected: 403 },
      { status: 'rejected' as const, mode: null, expected: 403 },
      { status: 'closed' as const, mode: null, expected: 403 },
      { status: 'suspended' as const, mode: 'fulfill_existing' as const, expected: 200 },
      { status: 'suspended' as const, mode: 'frozen' as const, expected: 200 },
    ])
    .run(async ({ assert }, { status, mode, expected }) => {
      const { shop, owner } = await sellerShop()
      const own = await orderOf(shop.shopId, hoursAgo(1))
      await setShopStatus(shop.shopId, status, mode)
      for (const path of [listPath(shop.slug), orderPath(shop.slug, own.shopOrder.number)]) {
        const response = await send(owner, 'GET', path)
        assert.equal(response.status, expected, `${path}: ${response.text}`)
      }
    })
})
