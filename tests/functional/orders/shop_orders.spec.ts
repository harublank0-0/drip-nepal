import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { sellerShopOrderView, shopOrderList } from '#modules/orders/queries'
import { encryptField } from '#modules/platform/crypto/field_encrypter'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import { shopOrderSellerJson } from '#transformers/seller/shop_order_seller_transformer'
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
import { insertOrderLine, insertShop, insertUser } from '#tests/support/schema_rows'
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
 *   default with `status=awaiting_acceptance` and refused without it, paging
 *   through equal deadlines without losing or repeating a row; `late` in the
 *   query, so pages hold late rows only, with `LATE_SQL`'s boundaries over the
 *   database (T-ORD-010); `from` and `to` as Kathmandu days, from 2000 to 9999;
 *   every other parameter or value 400 `INVALID_QUERY_PARAMETER`; a cursor of
 *   another shop's list only moves inside this shop's (T-API-003); a recipient name
 *   that does not decrypt leaves its row listed with a null initial.
 * - T-ORD-016, `getShopOrder`: the `SellerShopOrder` contract member by member;
 *   the live shipment, the timeline (this shop order's own `shop` and `customer`
 *   events, never an order-level one, an `internal` one or another shop order's),
 *   the lines of this shop order only; no query parameter.
 * - T-SEC-001: another shop's order is missing from the list and 404 on the
 *   detail, with the body of an unknown number; a shop order that never reached
 *   `awaiting_acceptance` (07 §5.2 rule 0) is neither listed nor shown; a
 *   non-member gets 404.
 * - T-SEC-030 and T-SEC-031: every role with `shop.orders.view` reads, a
 *   `catalog_editor` gets 403; the "orders view" gate opens while `active` or
 *   `suspended`.
 * - T-SEC-033: the recipient and the customer's note unmasked for the owner, a
 *   manager and an `order_fulfiller` while the shop order is open and for 30 days
 *   after it ends, null for a `viewer` and 30 days and a minute after completion; no
 *   list row has `recipient` for any role; no answer holds the customer's email or
 *   account; a member without `shop.orders.view` gets 403 before any query
 *   parameter is read.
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

// The tabs' numbers (`meta.status_counts`), 0 where the test names none.
const statusCounts = (counts: Record<string, number>) =>
  Object.fromEntries(
    ['all', 'awaiting_acceptance', 'accepted', 'completed', 'cancelled', 'rejected'].map((tab) => [
      tab,
      { count: counts[tab] ?? 0, is_capped: false },
    ])
  )

// A note to the shop that carries contact, as a customer may write one (04 §19.2).
const NOTE = 'Please call 9812345678 before you come.'

async function noteOn(orderId: string) {
  await db.from('orders').where('id', orderId).update({ customer_note: NOTE })
}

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
    assert.deepEqual(response.body.meta, {
      limit: 25,
      next_cursor: null,
      prev_cursor: null,
      total: 3,
      total_is_capped: false,
      status_counts: statusCounts({ all: 3, awaiting_acceptance: 3 }),
    })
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
      // The first line, by the names it was bought under.
      lead_item: { title: 'Kurta suruwal', variant_label: '', photo: null },
      total: npr(110000),
      not_supplied: null,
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
    assert.equal(second.body.meta.limit, 2)
    assert.isNull(second.body.meta.next_cursor)
    assert.isString(second.body.meta.prev_cursor)
  })

  test('T-ORD-016 an empty shop answers an empty list', async ({ assert }) => {
    const { shop, owner } = await sellerShop()
    const response = await send(owner, 'GET', listPath(shop.slug))
    assert.equal(response.status, 200, response.text)
    assert.deepEqual(response.body, {
      data: [],
      meta: {
        limit: 25,
        next_cursor: null,
        prev_cursor: null,
        total: 0,
        total_is_capped: false,
        status_counts: statusCounts({}),
      },
    })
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

  test('T-ORD-016 due_asc pages one at a time through two shop orders with the same deadline, neither lost nor repeated', async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const due = hoursFromNow(10)
    const older = await orderOf(shop.shopId, hoursAgo(2), { acceptanceDueAt: due })
    const newer = await orderOf(shop.shopId, hoursAgo(1), { acceptanceDueAt: due })
    const later = await orderOf(shop.shopId, hoursAgo(3), { acceptanceDueAt: hoursFromNow(20) })
    const tab = `${listPath(shop.slug)}?status=awaiting_acceptance&limit=1`

    const seen: string[] = []
    let cursor: string | null = null
    for (let page = 1; page <= 4; page += 1) {
      const path: string = cursor === null ? tab : `${tab}&cursor=${encodeURIComponent(cursor)}`
      const response = await send(owner, 'GET', path)
      assert.equal(response.status, 200, response.text)
      seen.push(...numbersOf(response.body))
      cursor = response.body.meta.next_cursor
      if (cursor === null) break
    }
    // The equal deadlines in the order of their IDs (the tie-break), then the later one; each once.
    const tied = [older.shopOrder, newer.shopOrder]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((shopOrder) => shopOrder.number)
    assert.deepEqual(seen, [...tied, later.shopOrder.number])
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

  test('T-ORD-016 LATE_SQL is late from placed_at plus n periods of 24 hours exactly, not a minute before, and counts a same-day promise as one day [T-ORD-010]', async ({
    assert,
  }) => {
    const { shop } = await sellerShop()
    const placedAt = new Date('2026-11-01T06:00:00.000Z')
    const threeDays = await orderOf(shop.shopId, placedAt, { estMaxDays: 3 })
    const sameDay = await orderOf(shop.shopId, placedAt, { estMaxDays: 0 })
    const at = (hours: number, minutes = 0) =>
      new Date(placedAt.getTime() + hours * HOUR + minutes * MINUTE)

    // The flag on each row, and the rows the `late=true` condition keeps, at `now`.
    const read = async (now: Date) => {
      const filters = { shopId: shop.shopId, sort: 'created_desc' as const, limit: 25, seek: null }
      const all = await shopOrderList({ ...filters, now })
      const late = await shopOrderList({ ...filters, late: true, now })
      return {
        flags: Object.fromEntries(all.items.map((item) => [item.number, item.late])),
        late: late.items.map((item) => item.number),
      }
    }
    const three = threeDays.shopOrder.number
    const same = sameDay.shopOrder.number

    const beforeThree = await read(at(72, -1))
    assert.isFalse(beforeThree.flags[three])
    assert.notInclude(beforeThree.late, three)
    const onThree = await read(at(72))
    assert.isTrue(onThree.flags[three])
    assert.include(onThree.late, three)

    // `est_max_days_snapshot = 0`: one day, so not late when placed, late 24 hours after.
    const placed = await read(placedAt)
    assert.isFalse(placed.flags[same])
    const beforeDay = await read(at(24, -1))
    assert.isFalse(beforeDay.flags[same])
    assert.notInclude(beforeDay.late, same)
    const onDay = await read(at(24))
    assert.isTrue(onDay.flags[same])
    assert.include(onDay.late, same)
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
    // Every day from 2000 to the year 9999 is taken.
    assert.lengthOf(await between('to=9999-12-31'), 4)
    assert.lengthOf(await between('from=2000-01-01&to=9999-12-31'), 4)
  })

  test('T-ORD-016 listShopOrders refuses {label} with 400 INVALID_QUERY_PARAMETER')
    .with([
      { label: 'an unknown parameter', query: 'search=tee', field: 'search' },
      { label: 'an unknown status', query: 'status=paused', field: 'status' },
      { label: 'a repeated status', query: 'status=accepted&status=completed', field: 'status' },
      { label: 'a late that is not a boolean', query: 'late=yes', field: 'late' },
      { label: 'a 13th month', query: 'from=2026-13-01', field: 'from' },
      { label: 'a 30 February', query: 'from=2026-02-30', field: 'from' },
      { label: 'a date in another shape', query: 'to=11/01/2026', field: 'to' },
      { label: 'a to before from', query: 'from=2026-11-02&to=2026-11-01', field: 'to' },
      { label: 'a year before 2000', query: 'from=0050-01-01', field: 'from' },
      { label: 'the last day of 1999', query: 'to=1999-12-31', field: 'to' },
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

  test('T-ORD-016 a recipient name that does not decrypt leaves its row listed, name_initial null [T-SEC-033]', async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const sound = await orderOf(shop.shopId, hoursAgo(1))
    const broken = await orderOf(shop.shopId, hoursAgo(2))
    // The phone's ciphertext in the name's place: the CHECK's shape, another member's AAD.
    await db.rawQuery(
      `UPDATE orders SET shipping_address = jsonb_set(shipping_address, '{recipient_name_enc}', shipping_address -> 'recipient_phone_enc') WHERE id = ?`,
      [broken.id]
    )
    const response = await send(owner, 'GET', listPath(shop.slug))
    assert.equal(response.status, 200, response.text)
    assert.deepEqual(numbersOf(response.body), [sound.shopOrder.number, broken.shopOrder.number])
    assert.deepEqual(response.body.data[0].recipient_masked, SNAPSHOT_MASKED)
    assert.deepEqual(response.body.data[1].recipient_masked, {
      ...SNAPSHOT_MASKED,
      name_initial: null,
    })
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

  test("T-ORD-111 getShopOrder answers the recipient's delivery pin with the address, and an order without one has null", async ({
    assert,
  }) => {
    const location = { latitude: 27.715412, longitude: 85.312178, accuracy_m: 14 }
    const placed = await placedGuestOrder()
    const address = async () => {
      const view = await sellerShopOrderView(placed.w.shop.shopId, `${placed.number}-1`)
      return shopOrderSellerJson(view!, { mayViewContact: true }).recipient?.address
    }
    const unpinned = await address()
    assert.isNull(unpinned?.location)
    await db.rawQuery(
      `UPDATE orders SET shipping_address = jsonb_set(shipping_address, '{location_pin_enc}', to_jsonb(?::text)) WHERE number = ?`,
      [
        encryptField(JSON.stringify(location), 'orders.shipping_address.location_pin_enc'),
        placed.number,
      ]
    )
    const pinned = await address()
    assert.deepEqual(pinned?.location, location)
  })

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

    // The seller's timeline: this shop order's own `shop` and `customer` events (04a §11.4).
    const timeline = events.filter(
      (event) =>
        event.shop_order_id === shopOrder.id && ['shop', 'customer'].includes(event.visibility)
    )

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
        est_min_days: shopOrder.est_min_days_snapshot,
        est_max_days: shopOrder.est_max_days_snapshot,
        deliver_by: new Date(
          new Date(order.placed_at).getTime() +
            Math.max(shopOrder.est_max_days_snapshot, 1) * 86_400_000
        ).toISOString(),
        items: lines.map((line) => ({
          id: line.id,
          title: line.product_title_snapshot,
          variant_label: line.variant_label_snapshot,
          sku: line.sku_snapshot,
          quantity: line.quantity,
          rejected_quantity: 0,
          shipped_quantity: null,
          unit_price: npr(Number(line.unit_price_minor)),
          line_total: npr(Number(line.line_total_minor)),
          // The cart's products have no photo.
          photo: null,
        })),
        shipping_fee: npr(Number(shopOrder.shipping_fee_minor)),
        total: npr(PLACED_TOTAL),
        customer_note: 'Please ring the bell twice.',
        payment: { method: 'cod', status: 'awaiting_collection', amount_due: npr(PLACED_TOTAL) },
        shipment: null,
        timeline: timeline.map((event) => ({
          type: event.type,
          at: new Date(event.created_at).toISOString(),
          by: 'customer',
        })),
        verification: {
          status: 'pending',
          method: null,
          verified_at: null,
          phone_confirmation_required: true,
        },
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
            location: null,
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
    // `order.placed` is the order's own event (`shop_order_id` null): never on the seller's timeline.
    assert.deepEqual(
      timeline.map((event) => event.type),
      ['shop_order.placed']
    )

    // Never the account or the email (07 §5.2 rule 3), nor an ID but the order's own lines',
    // which the return to origin names (R1-S part 6d-ii).
    const keys = keysOf(response.body)
    assert.lengthOf(
      keys.filter((key) => key === 'id'),
      lines.length
    )
    for (const hidden of [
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
      ['a NUL, which PostgreSQL refuses', '%00'],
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

  test('T-ORD-016 each line shows the photo kept with it when it was bought', async ({
    assert,
  }) => {
    const { shop, owner } = await sellerShop()
    const customer = await insertUser()
    const photo = (name: string) => `https://media.example/${name}.jpg`
    const order = await insertAccountOrder(customer, [shop.shopId], {
      placedAt: hoursAgo(5),
      imageUrl: photo('first'),
    })
    const [{ id, number }] = order.shopOrders
    const ref = { id, number, orderId: order.id, shopId: shop.shopId, customerUserId: customer }
    await insertOrderLine(ref, { sku_snapshot: 'KS-002' })
    await insertOrderLine(ref, { sku_snapshot: 'KS-003', image_url_snapshot: photo('third') })

    const response = await send(owner, 'GET', orderPath(shop.slug, number))
    assert.equal(response.status, 200, response.text)
    assert.deepEqual(
      response.body.data.items.map((item: { sku: string; photo: unknown }) => [
        item.sku,
        item.photo,
      ]),
      [
        ['KS-001', { src: photo('first'), srcset: '' }],
        ['KS-002', null],
        ['KS-003', { src: photo('third'), srcset: '' }],
      ]
    )
  })

  test("T-ORD-016 the live shipment, the shop order's own lines, and its timeline: its own shop and customer events, never the order's own, internal ones or another shop order's", async ({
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
      at: Date,
      actorType = 'system'
    ) => ({
      order_id: order.id,
      shop_order_id: shopOrderId,
      type,
      visibility,
      data: JSON.stringify({}),
      actor_type: actorType,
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
        event(ours.id, 'shipment.shipped', 'customer', hoursAgo(2), 'provider'),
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
      courier_reference: null,
      cancel_requested_at: null,
      cancel_requested_by: null,
      cancellation_recordable: false,
      booking_failure: null,
    })
    const types = data.timeline.map((entry: { type: string }) => entry.type)
    assert.deepEqual(types, ['shop_order.placed', 'shop_order.accepted', 'shipment.shipped'])
    // Who recorded each, never which person.
    assert.deepEqual(
      data.timeline.map((entry: { by: string }) => entry.by),
      ['dripnepal', 'dripnepal', 'courier']
    )
    // The order-level `order.placed` (`shop_order_id` null) is not the shop order's (04a §11.4).
    assert.notInclude(types, 'order.placed')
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
      location: null,
    },
  }

  test(
    'T-SEC-033 an open shop order shows the recipient and the note to the {role}; the viewer gets the masked form and no note [AC-J12-02, T-SEC-030]'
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
      await noteOn(waiting.id)
      await noteOn(accepted.id)
      for (const number of [waiting.shopOrder.number, accepted.shopOrder.number]) {
        const response = await send(browser, 'GET', orderPath(shop.slug, number))
        assert.equal(response.status, 200, response.text)
        assert.deepEqual(
          response.body.data.recipient,
          unmasked ? SNAPSHOT_RECIPIENT_JSON : null,
          number
        )
        // The customer's note follows the recipient's rule (07 §5.2).
        assert.equal(response.body.data.customer_note, unmasked ? NOTE : null, number)
        assert.deepEqual(response.body.data.recipient_masked, SNAPSHOT_MASKED)
        if (!unmasked) {
          const text = JSON.stringify(response.body)
          for (const hidden of [
            SNAPSHOT_RECIPIENT.name,
            SNAPSHOT_RECIPIENT.area,
            SNAPSHOT_RECIPIENT.landmark,
            NOTE,
          ]) {
            assert.notInclude(text, hidden)
          }
        }
      }
    })

  test('T-SEC-033 a catalog_editor, without shop.orders.view, gets 403 on both operations, whatever the query string [T-SEC-030]', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const editor = await signIn(await addMember(shop.shopId, 'catalog_editor'))
    const own = await orderOf(shop.shopId, hoursAgo(1))
    const detail = orderPath(shop.slug, own.shopOrder.number)
    // The permission is checked before the query parameters, so `?x=1` is 403, not 400.
    for (const path of [
      listPath(shop.slug),
      detail,
      `${listPath(shop.slug)}?x=1`,
      `${detail}?x=1`,
    ]) {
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
      await noteOn(ended.id)
      const response = await send(owner, 'GET', orderPath(shop.slug, ended.shopOrder.number))
      assert.equal(response.status, 200, response.text)
      assert.deepEqual(response.body.data.recipient, unmasked ? SNAPSHOT_RECIPIENT_JSON : null)
      assert.equal(response.body.data.customer_note, unmasked ? NOTE : null)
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
