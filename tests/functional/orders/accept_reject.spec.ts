import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { bookCourierShipment } from '#modules/orders/actions/book_courier_shipment'
import { trackedOrder } from '#modules/orders/queries'
import { deriveOrderStatus } from '#modules/orders/domain/derive_order_status'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import { world } from '#tests/support/catalog'
import {
  PLACE,
  PLACED_TOTAL,
  addLine,
  call,
  cartOfUser,
  customer,
  forgetMade,
  insertAccountOrder,
  orderLines,
  placeBody,
  placedAccountOrder,
  placedGuestOrder,
  savedAddress,
  tee,
} from '#tests/support/checkout'
import { courierWorld } from '#tests/support/courier'
import { key, send, signIn } from '#tests/support/courier_http'
import { queued, useJobBoss } from '#tests/support/jobs'
import { insertUser } from '#tests/support/schema_rows'
import { addMember, createOwnerShop, setShopStatus } from '#tests/support/shops'
import { publishedPlain } from '#tests/support/storefront_products'

/*
 * `acceptShopOrder` and `rejectShopOrder` over the JSON API (`POST /api/v1/seller/
 * shops/{shopSlug}/orders/{shopOrderNumber}/accept` and `…/reject`; 06 §13.5, §7;
 * 05 §3.6, §6.1, §6.5, §5.5; 02 J-12 steps 4 and 5, AC-J12-03, AC-J12-05, AC-J12-10,
 * AC-J12-12, AC-J12-14; 01 AC-FR-ORD-003-1 to -3; R1-S part 6b-i). The order of most
 * tests is the real `placeOrder`'s (`placedGuestOrder`: the tee shop's black M twice
 * and white M once, 399700 to pay by COD, its stock reserved), so what an acceptance
 * or a rejection changes is measured on what checkout wrote. The concurrent race is
 * tests/concurrency/orders/accept_reject_race.spec.ts, the emails
 * tests/functional/notifications/shop_order_emails.spec.ts, `deriveOrderStatus`
 * tests/unit/orders/derive_order_status.spec.ts.
 *
 * - T-ORD-017, `acceptShopOrder`: the shop order `accepted` with its time, one
 *   `pending` shipment, the parent `in_progress`, the `shop_order.accepted` event the
 *   customer sees and the parent's `order.status_changed`, the audit row, one
 *   `notifications.dispatch` job in the same transaction, the answer member by member
 *   (never a recipient); the key is required; the same key replays the stored answer,
 *   another key answers 409 with the current status; an order already rejected is 409;
 *   a body member is 422 `unknown_field`, a query parameter 400.
 * - T-ORD-017 with T-ORD-004 (the COD part), `rejectShopOrder` with `scope: "all"`:
 *   the shop order `rejected` with its reason and time, every line's `rejected_quantity`
 *   its quantity, the COD payment `cancelled` with its amount unchanged, every
 *   reservation `released` by one `release` movement each and the stock projection
 *   given back with `on_hand` unchanged, no shipment, the parent `cancelled`, the event
 *   with the reason and the note, an audit row with the reason and never the note, the
 *   dispatch job; each reason; from `accepted` while the shipment is `pending` or
 *   `packed` (a late rejection, the event's `from`) and 409 once it has shipped or a
 *   courier booking exists; `scope: "items"` is 422 `not_available` (01 §5.5); the
 *   other validation answers.
 * - T-ORD-009, a two-shop order: the parent's status is `deriveOrderStatus` of its shop
 *   orders after every action, written with its event only when it changes.
 * - T-SEC-001, T-SEC-030, T-SEC-031: another shop's order and an unknown number answer
 *   one 404 body, a shop order that never reached `awaiting_acceptance` is 404, a
 *   non-member gets 404, a `viewer` and a `catalog_editor` get 403, the owner, a manager
 *   and an `order_fulfiller` may process; a `frozen` shop and a shop that is not
 *   `active` are 403 `SHOP_NOT_ACTIVE`, a `fulfill_existing` shop may process.
 *
 * Each test's shop is its own, signed in as its owner. The limiter store commits on
 * its own connection, so each test deletes the keys its guests made (`forgetMade`,
 * docs/10 §3.3).
 */

const base = (slug: string, number: string) => `/api/v1/seller/shops/${slug}/orders/${number}`
const acceptPath = (slug: string, number: string) => `${base(slug, number)}/accept`
const rejectPath = (slug: string, number: string) => `${base(slug, number)}/reject`

const REJECT_WHOLE = { scope: 'all', reason: 'out_of_stock' }
const withKey = () => ({ 'Idempotency-Key': key() })

// A problem body without its `request_id`, which differs per request.
const withoutRequestId = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([member]) => member !== 'request_id'))

type Placed = Awaited<ReturnType<typeof placedGuestOrder>>

// The guest order of the tee shop, as `placeOrder` left it, with its shop order's number.
async function placed() {
  const order = await placedGuestOrder()
  return { ...order, shopOrderNumber: `${order.number}-1`, slug: order.w.shop.slug }
}

async function rowsOf(order: Placed & { shopOrderNumber: string }) {
  const shopOrder = await db
    .from('shop_orders')
    .where('number', order.shopOrderNumber)
    .firstOrFail()
  const parent = await db.from('orders').where('number', order.number).firstOrFail()
  const payment = await db.from('payments').where('shop_order_id', shopOrder.id).firstOrFail()
  const shipments = await db.from('shipments').where('shop_order_id', shopOrder.id)
  const lines = await db
    .from('order_items')
    .where('shop_order_id', shopOrder.id)
    .orderBy('created_at')
    .orderBy('id')
  const reservations = await db
    .from('inventory_reservations')
    .where('order_id', parent.id)
    .orderBy('id')
  const events = await db.from('order_events').where('order_id', parent.id).orderBy('id')
  return { shopOrder, parent, payment, shipments, lines, reservations, events }
}

async function stockOf(variantId: string) {
  return db.from('inventory_items').where('variant_id', variantId).firstOrFail()
}

async function reservedOf(variantId: string) {
  const stock = await stockOf(variantId)
  return Number(stock.reserved)
}

async function onHandOf(variantId: string) {
  const stock = await stockOf(variantId)
  return Number(stock.on_hand)
}

// The `notifications.dispatch` jobs of `event` for the shop order, sent in the test's transaction.
async function dispatchedFor(event: string, shopOrderId: string) {
  const jobs = await queued<{ event: string; shop_order_id?: string }>('notifications.dispatch')
  return jobs
    .map((job) => job.data)
    .filter((job) => job.event === event && job.shop_order_id === shopOrderId)
}

// The shop order's current status.
async function statusOf(order: Placed & { shopOrderNumber: string }) {
  const rows = await rowsOf(order)
  return rows.shopOrder.status as string
}

// How many `catalog.refresh_listing` jobs name the product, sent so far in the test's transaction.
async function refreshesOf(productId: string) {
  const jobs = await queued<{ product_id: string }>('catalog.refresh_listing')
  return jobs.filter((job) => job.data.product_id === productId).length
}

const auditOf = (shopOrderId: string, action: string) =>
  db.from('audit_logs').where({ subject_id: shopOrderId, action })

function useChecks(group: { setup: (fn: () => Promise<void>) => void }) {
  group.setup(async () => {
    await useJobBoss()
  })
}

test.group('T-ORD-017 acceptShopOrder', (group) => {
  useChecks(group)
  group.each.setup(() => {
    resetDeliveryFeeCache()
    resetCheckoutStatusCache()
    return () => {
      resetDeliveryFeeCache()
      resetCheckoutStatusCache()
    }
  })
  group.each.teardown(forgetMade)

  test('T-ORD-017 accepting moves the shop order to accepted, creates the pending shipment, derives the parent, and records the event, the audit row and the email job (AC-J12-03)', async ({
    assert,
  }) => {
    const order = await placed()
    const before = await rowsOf(order)
    assert.equal(before.shipments.length, 0)
    const reservedBefore = before.reservations.map((row) => row.status)
    const refreshesBefore = await refreshesOf(order.made.productId)

    const response = await send(
      order.w.owner,
      'POST',
      acceptPath(order.slug, order.shopOrderNumber),
      undefined,
      withKey()
    )
    assert.equal(response.status, 200, response.text)
    const after = await rowsOf(order)
    assert.deepEqual(response.body, {
      data: {
        number: order.shopOrderNumber,
        order_number: order.number,
        status: 'accepted',
        accepted_at: new Date(after.shopOrder.accepted_at).toISOString(),
        rejected_at: null,
        rejection_reason: null,
        payment: { method: 'cod', status: 'awaiting_collection' },
        shipment_status: 'pending',
        verification: { status: 'pending', method: null, verified_at: null },
      },
    })

    assert.equal(after.shopOrder.status, 'accepted')
    assert.equal(after.shopOrder.version, before.shopOrder.version + 1)
    assert.lengthOf(after.shipments, 1)
    assert.equal(after.shipments[0].status, 'pending')
    assert.equal(after.shipments[0].shop_id, order.w.shop.shopId)
    assert.equal(after.parent.status, 'in_progress')
    // Accepting changes neither the payment nor the stock.
    assert.equal(after.payment.status, 'awaiting_collection')
    assert.deepEqual(
      after.reservations.map((row) => row.status),
      reservedBefore
    )

    const accepted = after.events.filter((event) => event.type === 'shop_order.accepted')
    assert.lengthOf(accepted, 1)
    assert.equal(accepted[0].visibility, 'customer')
    assert.equal(accepted[0].shop_order_id, after.shopOrder.id)
    assert.deepEqual(accepted[0].data, { from: 'awaiting_acceptance', to: 'accepted' })
    assert.equal(accepted[0].actor_type, 'shop_member')
    assert.equal(accepted[0].actor_user_id, order.w.shop.ownerId)
    const status = after.events.filter((event) => event.type === 'order.status_changed')
    assert.lengthOf(status, 1)
    assert.isNull(status[0].shop_order_id)
    assert.equal(status[0].visibility, 'customer')
    assert.deepEqual(status[0].data, { from: 'placed', to: 'in_progress' })

    const audits = await auditOf(after.shopOrder.id, 'shop_order.accept')
    assert.lengthOf(audits, 1)
    assert.equal(audits[0].actor_type, 'shop_member')
    assert.equal(audits[0].actor_user_id, order.w.shop.ownerId)
    assert.equal(audits[0].shop_id, order.w.shop.shopId)
    assert.deepEqual(audits[0].changes, { status: { from: 'awaiting_acceptance', to: 'accepted' } })

    assert.lengthOf(await dispatchedFor('shop_order.accepted', after.shopOrder.id), 1)
    assert.lengthOf(await dispatchedFor('shop_order.rejected', after.shopOrder.id), 0)
    // The reservations stay committed, so the listing needs no refresh.
    assert.equal(await refreshesOf(order.made.productId), refreshesBefore)
    // The answer holds nothing of the recipient (06 §7.5: it is stored with the key).
    assert.notMatch(response.text, /Sita|9841|Thamel|@/)
  })

  test('T-ORD-017 the key is required, and without it nothing changes', async ({ assert }) => {
    const order = await placed()
    const response = await send(
      order.w.owner,
      'POST',
      acceptPath(order.slug, order.shopOrderNumber)
    )
    assert.equal(response.status, 400)
    assert.equal(response.body.code, 'IDEMPOTENCY_KEY_REQUIRED')
    const after = await rowsOf(order)
    assert.equal(after.shopOrder.status, 'awaiting_acceptance')
    assert.lengthOf(after.shipments, 0)
  })

  test('T-ORD-017 the same key replays the stored answer, another key gets 409 with the current status (AC-J12-10)', async ({
    assert,
  }) => {
    const order = await placed()
    const path = acceptPath(order.slug, order.shopOrderNumber)
    const headers = withKey()
    const first = await send(order.w.owner, 'POST', path, undefined, headers)
    assert.equal(first.status, 200, first.text)
    assert.isNull(first.headers.get('idempotency-replayed'))

    const replay = await send(order.w.owner, 'POST', path, undefined, headers)
    assert.equal(replay.status, 200)
    assert.equal(replay.headers.get('idempotency-replayed'), 'true')
    assert.deepEqual(replay.body, first.body)

    const again = await send(order.w.owner, 'POST', path, undefined, withKey())
    assert.equal(again.status, 409)
    assert.equal(again.body.code, 'INVALID_STATE_TRANSITION')
    assert.equal(again.body.current_status, 'accepted')

    const after = await rowsOf(order)
    assert.lengthOf(after.shipments, 1, 'accepted once')
    assert.lengthOf(await dispatchedFor('shop_order.accepted', after.shopOrder.id), 1)
  })

  test('T-ORD-017 a rejected shop order cannot be accepted, and nothing changes', async ({
    assert,
  }) => {
    const order = await placed()
    const rejected = await send(
      order.w.owner,
      'POST',
      rejectPath(order.slug, order.shopOrderNumber),
      REJECT_WHOLE,
      withKey()
    )
    assert.equal(rejected.status, 200, rejected.text)
    const response = await send(
      order.w.owner,
      'POST',
      acceptPath(order.slug, order.shopOrderNumber),
      undefined,
      withKey()
    )
    assert.equal(response.status, 409)
    assert.equal(response.body.code, 'INVALID_STATE_TRANSITION')
    assert.equal(response.body.current_status, 'rejected')
    const after = await rowsOf(order)
    assert.equal(after.shopOrder.status, 'rejected')
    assert.lengthOf(after.shipments, 0)
  })

  test("T-ORD-017 the customer's timelines list the shop order's decision and not the parent's own status change (T-ORD-015)", async ({
    assert,
  }) => {
    const account = await placedAccountOrder()
    const accountNumber = `${account.number}-1`
    const accepted = await send(
      account.w.owner,
      'POST',
      acceptPath(account.w.shop.slug, accountNumber),
      undefined,
      withKey()
    )
    assert.equal(accepted.status, 200, accepted.text)
    // Both events are `customer`-visible and written, for the record (04a §11.4)...
    const written = await db
      .from('order_events')
      .join('orders', 'orders.id', 'order_events.order_id')
      .where('orders.number', account.number)
      .select('order_events.type')
    const types = written.map((row) => row.type as string)
    assert.include(types, 'order.status_changed')
    // ...but the account's order page lists the shop order's own event once, and not the parent's.
    const read = await call(account.client, 'GET', `/api/v1/me/orders/${account.number}`)
    assert.equal(read.status, 200, read.text)
    const timeline = read.body.data.shop_orders[0].timeline.map(
      (event: { type: string }) => event.type
    )
    assert.include(timeline, 'shop_order.accepted')
    assert.notInclude(timeline, 'order.status_changed')

    // The guest's tracking page reads the same events through `trackedOrder`.
    const guest = await placed()
    const guestAccepted = await send(
      guest.w.owner,
      'POST',
      acceptPath(guest.slug, guest.shopOrderNumber),
      undefined,
      withKey()
    )
    assert.equal(guestAccepted.status, 200, guestAccepted.text)
    const tracked = await trackedOrder(guest.number, { customerUserId: null })
    const trackedTypes = (tracked?.events ?? []).map((event) => event.type)
    assert.include(trackedTypes, 'shop_order.accepted')
    assert.notInclude(trackedTypes, 'order.status_changed')
  })

  test('T-ORD-017 a body member is 422 unknown_field and a query parameter 400, before anything is written', async ({
    assert,
  }) => {
    const order = await placed()
    const path = acceptPath(order.slug, order.shopOrderNumber)
    const body = await send(order.w.owner, 'POST', path, { shop_id: 'x' }, withKey())
    assert.equal(body.status, 422)
    assert.equal(body.body.errors[0].code, 'unknown_field')
    const query = await send(order.w.owner, 'POST', `${path}?force=1`, undefined, withKey())
    assert.equal(query.status, 400)
    assert.equal(query.body.code, 'INVALID_QUERY_PARAMETER')
    assert.equal(await statusOf(order), 'awaiting_acceptance')
  })
})

test.group('T-ORD-017 rejectShopOrder and T-ORD-004 the COD part', (group) => {
  useChecks(group)
  group.each.setup(() => {
    resetDeliveryFeeCache()
    resetCheckoutStatusCache()
    return () => {
      resetDeliveryFeeCache()
      resetCheckoutStatusCache()
    }
  })
  group.each.teardown(forgetMade)

  test('T-ORD-017 rejecting the whole order rejects every unit, cancels the COD payment, releases the stock with release movements, cancels the parent, and records the event, the audit row and the email job (AC-J12-05)', async ({
    assert,
  }) => {
    const order = await placed()
    const before = await rowsOf(order)
    const variants = [order.bm, order.wm]
    const reservedBefore = await Promise.all(variants.map(reservedOf))
    const onHandBefore = await Promise.all(variants.map(onHandOf))
    const refreshesBefore = await refreshesOf(order.made.productId)
    const note = 'Sold the last pair in the shop'

    const response = await send(
      order.w.owner,
      'POST',
      rejectPath(order.slug, order.shopOrderNumber),
      { scope: 'all', reason: 'cannot_fulfil', note },
      withKey()
    )
    assert.equal(response.status, 200, response.text)
    const after = await rowsOf(order)
    assert.deepEqual(response.body, {
      data: {
        number: order.shopOrderNumber,
        order_number: order.number,
        status: 'rejected',
        accepted_at: null,
        rejected_at: new Date(after.shopOrder.rejected_at).toISOString(),
        rejection_reason: 'cannot_fulfil',
        payment: { method: 'cod', status: 'cancelled' },
        shipment_status: null,
        verification: { status: 'pending', method: null, verified_at: null },
      },
    })

    assert.equal(after.shopOrder.status, 'rejected')
    assert.equal(after.shopOrder.rejection_reason, 'cannot_fulfil')
    assert.isNull(after.shopOrder.accepted_at)
    assert.equal(after.shopOrder.version, before.shopOrder.version + 1)
    assert.lengthOf(after.shipments, 0)
    for (const line of after.lines) assert.equal(line.rejected_quantity, line.quantity)
    // The COD amount is the placed total, which only an item-level rejection would lower.
    assert.equal(after.payment.status, 'cancelled')
    assert.equal(Number(after.payment.amount_minor), PLACED_TOTAL)
    assert.equal(Number(after.payment.captured_minor), 0)
    assert.equal(after.parent.status, 'cancelled')

    // Every reservation is released by one `release` movement, and the stock is given back.
    assert.lengthOf(after.reservations, 2)
    for (const reservation of after.reservations) {
      assert.equal(reservation.status, 'released')
      assert.isNotNull(reservation.resolved_at)
    }
    const released = await db
      .from('inventory_movements')
      .whereIn(
        'reference_id',
        after.reservations.map((row) => row.id)
      )
      .where('kind', 'release')
    assert.lengthOf(released, 2)
    for (const movement of released) {
      assert.equal(movement.reason_code, 'rejected_by_shop')
      assert.equal(movement.on_hand_delta, 0)
      assert.equal(movement.reference_type, 'inventory_reservation')
      assert.equal(movement.actor_user_id, order.w.shop.ownerId)
      const reservation = after.reservations.find((row) => row.id === movement.reference_id)!
      assert.equal(movement.reserved_delta, -reservation.quantity)
    }
    assert.deepEqual(await Promise.all(variants.map(reservedOf)), [
      reservedBefore[0] - 2,
      reservedBefore[1] - 1,
    ])
    assert.deepEqual(await Promise.all(variants.map(onHandOf)), onHandBefore)

    const rejected = after.events.filter((event) => event.type === 'shop_order.rejected')
    assert.lengthOf(rejected, 1)
    assert.equal(rejected[0].visibility, 'customer')
    assert.deepEqual(rejected[0].data, {
      from: 'awaiting_acceptance',
      to: 'rejected',
      reason: 'cannot_fulfil',
      note,
    })
    const status = after.events.filter((event) => event.type === 'order.status_changed')
    assert.lengthOf(status, 1)
    assert.deepEqual(status[0].data, { from: 'placed', to: 'cancelled' })

    const audits = await auditOf(after.shopOrder.id, 'shop_order.reject')
    assert.lengthOf(audits, 1)
    assert.deepEqual(audits[0].changes, {
      status: { from: 'awaiting_acceptance', to: 'rejected' },
      rejection_reason: 'cannot_fulfil',
    })
    assert.notInclude(JSON.stringify(audits[0]), 'last pair')

    assert.lengthOf(await dispatchedFor('shop_order.rejected', after.shopOrder.id), 1)
    // The released units are for sale again, so the product's listing is refreshed, once for the
    // product whatever the number of its variants in the order (05 §4.7).
    assert.equal(await refreshesOf(order.made.productId), refreshesBefore + 1)
    assert.notMatch(response.text, /last pair|Sita|9841|Thamel/)
  })

  test('T-ORD-017 each of the four reasons is stored, and a blank note is no note')
    .with([
      { reason: 'out_of_stock', note: undefined },
      { reason: 'cannot_fulfil', note: null },
      { reason: 'pricing_error', note: '   ' },
      { reason: 'other', note: 'Sorry' },
    ])
    .run(async ({ assert }, { reason, note }) => {
      const order = await placed()
      const response = await send(
        order.w.owner,
        'POST',
        rejectPath(order.slug, order.shopOrderNumber),
        { scope: 'all', reason, ...(note === undefined ? {} : { note }) },
        withKey()
      )
      assert.equal(response.status, 200, response.text)
      assert.equal(response.body.data.rejection_reason, reason)
      const after = await rowsOf(order)
      assert.equal(after.shopOrder.rejection_reason, reason)
      const event = after.events.find((row) => row.type === 'shop_order.rejected')!
      assert.deepEqual(
        event.data,
        note === 'Sorry'
          ? { from: 'awaiting_acceptance', to: 'rejected', reason, note }
          : { from: 'awaiting_acceptance', to: 'rejected', reason }
      )
    })

  test('T-ORD-017 the same key replays, another key gets 409, and the stock is released once (AC-J12-10)', async ({
    assert,
  }) => {
    const order = await placed()
    const path = rejectPath(order.slug, order.shopOrderNumber)
    const reservedBefore = await reservedOf(order.bm)
    const headers = withKey()
    const first = await send(order.w.owner, 'POST', path, REJECT_WHOLE, headers)
    assert.equal(first.status, 200, first.text)
    const replay = await send(order.w.owner, 'POST', path, REJECT_WHOLE, headers)
    assert.equal(replay.status, 200)
    assert.equal(replay.headers.get('idempotency-replayed'), 'true')
    assert.deepEqual(replay.body, first.body)
    // The key is that of one request: other reason, same key.
    const reused = await send(
      order.w.owner,
      'POST',
      path,
      { scope: 'all', reason: 'other' },
      headers
    )
    assert.equal(reused.status, 422)
    assert.equal(reused.body.code, 'IDEMPOTENCY_KEY_REUSED')

    const again = await send(order.w.owner, 'POST', path, REJECT_WHOLE, withKey())
    assert.equal(again.status, 409)
    assert.equal(again.body.code, 'INVALID_STATE_TRANSITION')
    assert.equal(again.body.current_status, 'rejected')
    assert.equal(await reservedOf(order.bm), reservedBefore - 2)
    const after = await rowsOf(order)
    assert.lengthOf(await dispatchedFor('shop_order.rejected', after.shopOrder.id), 1)
  })

  test(
    'T-ORD-017 an accepted shop order whose shipment is pending or packed can still be rejected, as a late rejection (AC-J12-14)'
  )
    .with([{ shipment: 'pending' }, { shipment: 'packed' }])
    .run(async ({ assert }, { shipment }) => {
      const order = await placed()
      const accept = await send(
        order.w.owner,
        'POST',
        acceptPath(order.slug, order.shopOrderNumber),
        undefined,
        withKey()
      )
      assert.equal(accept.status, 200, accept.text)
      const accepted = await rowsOf(order)
      await db
        .from('shipments')
        .where('shop_order_id', accepted.shopOrder.id)
        .update({ status: shipment })

      const response = await send(
        order.w.owner,
        'POST',
        rejectPath(order.slug, order.shopOrderNumber),
        { scope: 'all', reason: 'out_of_stock' },
        withKey()
      )
      assert.equal(response.status, 200, response.text)
      assert.equal(response.body.data.status, 'rejected')
      // A manual shipment keeps its last state; its shop order's end shows it as cancelled (05 §6.3).
      assert.equal(response.body.data.shipment_status, shipment)
      const after = await rowsOf(order)
      assert.equal(after.shopOrder.status, 'rejected')
      assert.isNotNull(after.shopOrder.accepted_at)
      assert.equal(after.payment.status, 'cancelled')
      assert.equal(after.parent.status, 'cancelled')
      for (const reservation of after.reservations) assert.equal(reservation.status, 'released')
      const event = after.events.find((row) => row.type === 'shop_order.rejected')!
      assert.equal((event.data as { from: string }).from, 'accepted')
    })

  test('T-ORD-017 a shop order whose parcel has left cannot be rejected: 409, nothing changes (AC-J12-14)', async ({
    assert,
  }) => {
    const order = await placed()
    await send(
      order.w.owner,
      'POST',
      acceptPath(order.slug, order.shopOrderNumber),
      undefined,
      withKey()
    )
    const accepted = await rowsOf(order)
    await db.from('shipments').where('shop_order_id', accepted.shopOrder.id).update({
      status: 'shipped',
      shipped_at: new Date(),
      courier_name: 'Own rider',
      attempt_count: 1,
    })
    const reservedBefore = await reservedOf(order.bm)

    const response = await send(
      order.w.owner,
      'POST',
      rejectPath(order.slug, order.shopOrderNumber),
      REJECT_WHOLE,
      withKey()
    )
    assert.equal(response.status, 409)
    assert.equal(response.body.code, 'INVALID_STATE_TRANSITION')
    // `current_status` is the shop order's (06 §5.1); the shipment is why, in the detail.
    assert.equal(response.body.current_status, 'accepted')
    assert.include(response.body.detail, 'already shipped')
    const after = await rowsOf(order)
    assert.equal(after.shopOrder.status, 'accepted')
    assert.equal(after.payment.status, 'awaiting_collection')
    assert.equal(await reservedOf(order.bm), reservedBefore)
    assert.lengthOf(await dispatchedFor('shop_order.rejected', after.shopOrder.id), 0)
  })

  test(
    'T-ORD-017 a courier parcel cannot be rejected: before its pickup the advice is to cancel the booking, after it the parcel has shipped (05 §6.3)'
  )
    .with([
      { state: 'booking_requested', advice: 'Cancel the courier booking' },
      { state: 'booked', advice: 'Cancel the courier booking' },
      { state: 'shipped', advice: 'already shipped' },
    ])
    .run(async ({ assert }, { state, advice }) => {
      const courier = await courierWorld()
      await bookCourierShipment(
        {
          shopId: courier.shopId,
          shopOrderNumber: courier.shopOrder.number,
          accountId: courier.accountId,
          pickupAddressId: courier.addressId,
          serviceCode: 'Door2Door',
          originBranchId: courier.originBranchId,
          destinationBranchId: courier.destinationBranchId,
        },
        {
          actor: {
            type: 'shop_member',
            userId: courier.ownerId,
            role: `shop:${courier.shopId}:owner`,
            requestId: null,
          },
          idempotency: null,
          present: (shipment) => shipment,
        }
      )
      // The courier's later answers, written as the booking job and the pickup will write them.
      if (state !== 'booking_requested') {
        await db
          .from('shipments')
          .where('shop_order_id', courier.shopOrder.id)
          .update({
            status: state,
            external_shipment_id: '9001',
            booked_at: new Date(),
            ...(state === 'shipped' ? { shipped_at: new Date(), attempt_count: 1 } : {}),
          })
      }
      const owner = await signIn(courier.ownerId)
      const response = await send(
        owner,
        'POST',
        rejectPath(courier.slug, courier.shopOrder.number),
        REJECT_WHOLE,
        withKey()
      )
      assert.equal(response.status, 409)
      assert.equal(response.body.code, 'INVALID_STATE_TRANSITION')
      // The shop order's status, not the shipment's (06 §5.1); the shipment is why, in the detail.
      assert.equal(response.body.current_status, 'accepted')
      assert.include(response.body.detail, advice)
      const row = await db.from('shop_orders').where('id', courier.shopOrder.id).firstOrFail()
      assert.equal(row.status, 'accepted')
    })

  test('T-ORD-017 scope "items" is 422 not_available, items with scope "all" is 422 not_allowed, and the other bad bodies are refused before anything is written', async ({
    assert,
  }) => {
    const order = await placed()
    const path = rejectPath(order.slug, order.shopOrderNumber)
    const bad = async (body: Record<string, unknown> | undefined) =>
      send(order.w.owner, 'POST', path, body, withKey())
    const rows = await rowsOf(order)
    const line = rows.lines[0]

    const items = await bad({
      scope: 'items',
      reason: 'out_of_stock',
      items: [{ order_item_id: line.id, quantity: 1 }],
    })
    assert.equal(items.status, 422)
    assert.equal(items.body.code, 'VALIDATION_FAILED')
    assert.equal(items.body.errors[0].field, 'scope')
    assert.equal(items.body.errors[0].code, 'not_available')

    const stray = await bad({
      scope: 'all',
      reason: 'out_of_stock',
      items: [{ order_item_id: line.id, quantity: 1 }],
    })
    assert.equal(stray.status, 422)
    assert.equal(stray.body.errors[0].field, 'items')
    assert.equal(stray.body.errors[0].code, 'not_allowed')

    for (const [body, field] of [
      [{ scope: 'all' }, 'reason'],
      [{ reason: 'out_of_stock' }, 'scope'],
      [{ scope: 'all', reason: 'changed_mind' }, 'reason'],
      [{ scope: 'some', reason: 'out_of_stock' }, 'scope'],
      [{ scope: 'all', reason: 'out_of_stock', note: 'x'.repeat(501) }, 'note'],
      // Half an emoji: the note goes into a jsonb column, which refuses it.
      [{ scope: 'all', reason: 'out_of_stock', note: 'Sorry \ud83d' }, 'note'],
    ] as const) {
      const response = await bad(body)
      assert.equal(response.status, 422, JSON.stringify(body))
      assert.equal(response.body.errors[0].field, field, JSON.stringify(body))
    }
    const unknown = await bad({ ...REJECT_WHOLE, shop_id: order.w.shop.shopId })
    assert.equal(unknown.status, 422)
    assert.equal(unknown.body.errors[0].code, 'unknown_field')
    const query = await send(order.w.owner, 'POST', `${path}?x=1`, REJECT_WHOLE, withKey())
    assert.equal(query.status, 400)

    const after = await rowsOf(order)
    assert.equal(after.shopOrder.status, 'awaiting_acceptance')
    assert.equal(after.payment.status, 'awaiting_collection')
  })
})

test.group('T-SEC-001 T-SEC-030 T-SEC-031 who may process an order', (group) => {
  useChecks(group)
  group.each.setup(() => {
    resetDeliveryFeeCache()
    resetCheckoutStatusCache()
    return () => {
      resetDeliveryFeeCache()
      resetCheckoutStatusCache()
    }
  })
  group.each.teardown(forgetMade)

  test('T-SEC-030 a {role} may accept an order of the shop')
    .with([{ role: 'manager' }, { role: 'order_fulfiller' }])
    .run(async ({ assert }, { role }) => {
      const order = await placed()
      const member = await signIn(await addMember(order.w.shop.shopId, role))
      const response = await send(
        member,
        'POST',
        acceptPath(order.slug, order.shopOrderNumber),
        undefined,
        withKey()
      )
      assert.equal(response.status, 200, response.text)
      assert.equal(response.body.data.status, 'accepted')
      const rows = await rowsOf(order)
      const audits = await auditOf(rows.shopOrder.id, 'shop_order.accept')
      assert.equal(audits[0].actor_role, `shop:${order.w.shop.shopId}:${role}`)
    })

  test(
    'T-SEC-030 a {role} gets 403 FORBIDDEN for accepting and rejecting, and nothing changes (AC-J09-04)'
  )
    .with([{ role: 'viewer' }, { role: 'catalog_editor' }])
    .run(async ({ assert }, { role }) => {
      const order = await placed()
      const member = await signIn(await addMember(order.w.shop.shopId, role))
      const accept = await send(
        member,
        'POST',
        acceptPath(order.slug, order.shopOrderNumber),
        undefined,
        withKey()
      )
      const reject = await send(
        member,
        'POST',
        rejectPath(order.slug, order.shopOrderNumber),
        REJECT_WHOLE,
        withKey()
      )
      assert.equal(accept.status, 403)
      assert.equal(accept.body.code, 'FORBIDDEN')
      assert.equal(reject.status, 403)
      assert.equal(reject.body.code, 'FORBIDDEN')
      const after = await rowsOf(order)
      assert.equal(after.shopOrder.status, 'awaiting_acceptance')
      assert.lengthOf(after.shipments, 0)
    })

  test("T-SEC-001 another shop's order, an unknown number and a non-member all answer 404 with one body, and the order is untouched", async ({
    assert,
  }) => {
    const order = await placed()
    const other = await createOwnerShop()
    const stranger = await signIn(other.ownerId)
    const unknown = await send(
      stranger,
      'POST',
      acceptPath(other.slug, `${order.number}-9`),
      undefined,
      withKey()
    )
    assert.equal(unknown.status, 404)
    for (const [path, body] of [
      [acceptPath(other.slug, order.shopOrderNumber), undefined],
      [rejectPath(other.slug, order.shopOrderNumber), REJECT_WHOLE],
    ] as const) {
      const response = await send(stranger, 'POST', path, body, withKey())
      assert.equal(response.status, 404, path)
      assert.equal(response.body.code, 'NOT_FOUND')
      assert.deepEqual(withoutRequestId(response.body), withoutRequestId(unknown.body))
    }
    // The other shop's owner, under this shop's slug: not a member, so the slug is unknown too.
    const notMember = await send(
      stranger,
      'POST',
      acceptPath(order.slug, order.shopOrderNumber),
      undefined,
      withKey()
    )
    assert.equal(notMember.status, 404)
    const after = await rowsOf(order)
    assert.equal(after.shopOrder.status, 'awaiting_acceptance')
    assert.lengthOf(after.shipments, 0)
  })

  test('T-SEC-001 a shop order that never reached awaiting_acceptance is 404 (07 §5.2 rule 0)', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await signIn(shop.ownerId)
    const order = await insertAccountOrder(await insertUser(), [shop.shopId], {
      placedAt: new Date(),
    })
    const shopOrder = order.shopOrders[0]
    await db
      .from('shop_orders')
      .where('id', shopOrder.id)
      .update({ status: 'awaiting_payment', acceptance_due_at: null })
    for (const [path, body] of [
      [acceptPath(shop.slug, shopOrder.number), undefined],
      [rejectPath(shop.slug, shopOrder.number), REJECT_WHOLE],
    ] as const) {
      const response = await send(owner, 'POST', path, body, withKey())
      assert.equal(response.status, 404, path)
      assert.equal(response.body.code, 'NOT_FOUND')
    }
    const row = await db.from('shop_orders').where('id', shopOrder.id).firstOrFail()
    assert.equal(row.status, 'awaiting_payment')
  })

  test('T-SEC-031 a shop that is {status} refuses processing with 403 SHOP_NOT_ACTIVE')
    .with([
      { status: 'suspended' as const, mode: 'frozen' as const },
      { status: 'pending_review' as const, mode: null },
      { status: 'rejected' as const, mode: null },
      { status: 'closed' as const, mode: null },
    ])
    .run(async ({ assert }, { status, mode }) => {
      const order = await placed()
      await setShopStatus(order.w.shop.shopId, status, mode)
      for (const [path, body] of [
        [acceptPath(order.slug, order.shopOrderNumber), undefined],
        [rejectPath(order.slug, order.shopOrderNumber), REJECT_WHOLE],
      ] as const) {
        const response = await send(order.w.owner, 'POST', path, body, withKey())
        assert.equal(response.status, 403, `${status} ${path}`)
        assert.equal(response.body.code, 'SHOP_NOT_ACTIVE')
      }
      assert.equal(await statusOf(order), 'awaiting_acceptance')
    })

  test('T-SEC-031 a shop suspended in fulfill_existing mode keeps processing the orders it has (AC-J12-12)', async ({
    assert,
  }) => {
    const order = await placed()
    await setShopStatus(order.w.shop.shopId, 'suspended', 'fulfill_existing')
    const response = await send(
      order.w.owner,
      'POST',
      acceptPath(order.slug, order.shopOrderNumber),
      undefined,
      withKey()
    )
    assert.equal(response.status, 200, response.text)
    assert.equal(await statusOf(order), 'accepted')
  })
})

// A signed-in customer places the tee shop's two lines and a watch of a second shop: the tee shop's
// parcel is `-1`, the second shop's `-2`.
async function twoShopOrder() {
  const t = await tee()
  const second = await world()
  const plain = await publishedPlain(second, { priceMinor: 350000, onHand: 5 })
  const { user, client } = await customer()
  const bmLine = await addLine(client, t.bm, 2)
  const wmLine = await addLine(client, t.wm, 1)
  const plLine = await addLine(client, plain.variants.get('PL')!, 1)
  await orderLines([bmLine, wmLine, plLine])
  const addressId = await savedAddress(client)
  const cart = await cartOfUser(user.id)
  const response = await call(client, 'POST', PLACE, placeBody(addressId, 759700, cart.version), {
    'Idempotency-Key': key(),
  })
  if (response.status !== 201) throw new Error(`placeOrder answered ${response.status}`)
  return { number: response.body.data.number as string, first: t.w, second }
}

// The parent order's status, and what `deriveOrderStatus` makes of its shop orders' statuses now.
async function parentAndDerived(number: string) {
  const parent = await db.from('orders').where('number', number).firstOrFail()
  const shopOrders = await db.from('shop_orders').where('order_id', parent.id)
  return {
    stored: parent.status as string,
    derived: deriveOrderStatus(shopOrders.map((row) => row.status)) as string,
    events: await db
      .from('order_events')
      .where({ order_id: parent.id, type: 'order.status_changed' })
      .orderBy('id'),
  }
}

test.group('T-ORD-009 the parent order follows its shop orders', (group) => {
  useChecks(group)
  group.each.setup(() => {
    resetDeliveryFeeCache()
    resetCheckoutStatusCache()
    return () => {
      resetDeliveryFeeCache()
      resetCheckoutStatusCache()
    }
  })
  group.each.teardown(forgetMade)

  test('T-ORD-009 one shop rejecting leaves the parent placed, the other accepting makes it in_progress, and each stored status is the derived one', async ({
    assert,
  }) => {
    const two = await twoShopOrder()
    const first = `${two.number}-1`
    const secondNumber = `${two.number}-2`

    const rejected = await send(
      two.first.owner,
      'POST',
      rejectPath(two.first.shop.slug, first),
      REJECT_WHOLE,
      withKey()
    )
    assert.equal(rejected.status, 200, rejected.text)
    const afterReject = await parentAndDerived(two.number)
    assert.equal(afterReject.stored, 'placed')
    assert.equal(afterReject.stored, afterReject.derived)
    assert.lengthOf(afterReject.events, 0, 'unchanged, so no event')

    const accepted = await send(
      two.second.owner,
      'POST',
      acceptPath(two.second.shop.slug, secondNumber),
      undefined,
      withKey()
    )
    assert.equal(accepted.status, 200, accepted.text)
    const afterAccept = await parentAndDerived(two.number)
    assert.equal(afterAccept.stored, 'in_progress')
    assert.equal(afterAccept.stored, afterAccept.derived)
    assert.deepEqual(
      afterAccept.events.map((event) => event.data),
      [{ from: 'placed', to: 'in_progress' }]
    )
  })

  test('T-ORD-009 both shops rejecting makes the parent cancelled, with one event', async ({
    assert,
  }) => {
    const two = await twoShopOrder()
    for (const [owner, slug, number] of [
      [two.first.owner, two.first.shop.slug, `${two.number}-1`],
      [two.second.owner, two.second.shop.slug, `${two.number}-2`],
    ] as const) {
      const response = await send(owner, 'POST', rejectPath(slug, number), REJECT_WHOLE, withKey())
      assert.equal(response.status, 200, response.text)
      const state = await parentAndDerived(two.number)
      assert.equal(state.stored, state.derived)
    }
    const end = await parentAndDerived(two.number)
    assert.equal(end.stored, 'cancelled')
    assert.deepEqual(
      end.events.map((event) => event.data),
      [{ from: 'placed', to: 'cancelled' }]
    )
  })
})
