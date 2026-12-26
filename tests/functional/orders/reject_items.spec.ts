import { listedTotalMinor } from '#shared/ui/listed_total'
import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { appUrl } from '#config/app'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { dispatchNotification } from '#modules/notifications/jobs/dispatch'
import { sendEmail } from '#modules/notifications/jobs/send_email'
import type { JobEnvelope, JobPayloads } from '#modules/platform/jobs'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import { formatNPR } from '#shared/format/money'
import { PLACED_TOTAL, call, forgetMade, placedAccountOrder } from '#tests/support/checkout'
import { key, send } from '#tests/support/courier_http'
import { captureEmails } from '#tests/support/email'
import { queued, useJobBoss } from '#tests/support/jobs'

/*
 * `rejectShopOrder` with `scope: "items"` over the JSON API (06 §13.5; 05 §3.6, §5.5, §8.7; 02
 * J-12 step 6, AC-J12-06, AC-J12-17; 01 AC-FR-ORD-003-3; 12 §9 "Order handling"). The order is the
 * real `placeOrder`'s, of a signed-in customer: the tee shop's black M twice (259800) and white M
 * once (129900), 399700 to pay by COD with the delivery fee, its stock reserved.
 *
 * - T-ORD-003: rejecting one of two units, or a whole line, sets `rejected_quantity`, accepts the
 *   rest with one `pending` shipment, lowers the COD payment and its allocation by the units'
 *   amount and not by the delivery fee, splits or releases the line's reservation with one
 *   `release` movement and `on_hand` unchanged, and records the events, the audit rows and one
 *   email job; what is kept is what ships and what the customer's page asks for; a second
 *   rejection after the acceptance takes off the next unit; the email names what was taken off,
 *   what still comes and its cash, and never the note.
 * - T-ORD-004 (the COD part): items that cover every unit left are a whole rejection.
 * - The refusals write nothing: an unknown line and another order's are 404 (T-SEC-001 case (c)),
 *   too many units, a line named twice and no items are 422, a shipped parcel is 409.
 */

const BLACK = 129900
const FEE = 10000
const NOTE = 'One had a torn sleeve'
type Dispatch = JobPayloads['notifications.dispatch'] & JobEnvelope
type Send = JobPayloads['notifications.send_email'] & JobEnvelope

async function placed() {
  const order = await placedAccountOrder()
  const shopOrder = await db.from('shop_orders').where('number', `${order.number}-1`).firstOrFail()
  const lines = await db.from('order_items').where('shop_order_id', shopOrder.id)
  const line = (variantId: string) =>
    lines.find((one) => one.variant_id === variantId)!.id as string
  return {
    ...order,
    shopOrderId: shopOrder.id as string,
    version: shopOrder.version as number,
    base: `/api/v1/seller/shops/${order.w.shop.slug}/orders/${order.number}-1`,
    black: line(order.bm),
    white: line(order.wm),
  }
}
type Placed = Awaited<ReturnType<typeof placed>>

const post = (
  order: Placed,
  path: string,
  body?: Record<string, unknown>,
  idempotencyKey = key()
) =>
  send(order.w.owner, 'POST', `${order.base}/${path}`, body, { 'Idempotency-Key': idempotencyKey })

const some = (items: [string, number][], rest: Record<string, unknown> = {}) => ({
  scope: 'items',
  reason: 'out_of_stock',
  items: items.map(([id, quantity]) => ({ order_item_id: id, quantity })),
  ...rest,
})

async function rowsOf(order: Placed) {
  const byOrder = { shop_order_id: order.shopOrderId }
  const items = await db.from('order_items').where(byOrder)
  const reservations = await db
    .from('inventory_reservations')
    .whereIn('order_item_id', [order.black, order.white])
    .orderBy('id')
  const stock = await db.from('inventory_items').whereIn('variant_id', [order.bm, order.wm])
  const payment = await db.from('payments').where(byOrder).firstOrFail()
  return {
    shopOrder: await db.from('shop_orders').where('id', order.shopOrderId).firstOrFail(),
    parent: await db.from('orders').where('number', order.number).firstOrFail(),
    rejected: (id: string) => items.find((item) => item.id === id)!.rejected_quantity as number,
    reservationsOf: (id: string) =>
      reservations
        .filter((row) => row.order_item_id === id)
        .map((row) => `${row.status} ${row.quantity}`),
    reservations,
    stockOf: (id: string) => {
      const row = stock.find((one) => one.variant_id === id)!
      return { onHand: Number(row.on_hand), reserved: Number(row.reserved) }
    },
    payment,
    allocation: await db.from('payment_allocations').where('payment_id', payment.id).firstOrFail(),
    shipments: await db.from('shipments').where(byOrder),
    events: await db.from('order_events').where(byOrder).orderBy('id'),
    releases: await db
      .from('inventory_movements')
      .where('kind', 'release')
      .whereIn(
        'reference_id',
        reservations.map((row) => row.id)
      ),
    audits: await db.from('audit_logs').where('subject_id', order.shopOrderId).orderBy('id'),
  }
}

async function dispatchesOf(order: Placed) {
  const jobs = await queued<Dispatch>('notifications.dispatch')
  return jobs
    .map((job) => job.data)
    .filter((data) => 'shop_order_id' in data && data.shop_order_id === order.shopOrderId)
    .filter((data) => data.event !== 'shop_order.placed')
}

// Dispatches the job and sends its one email; answers how the send ended.
async function deliver(event: Dispatch) {
  const outcome = await dispatchNotification(event)
  if (outcome.kind !== 'queued') throw new Error(`dispatch gave ${outcome.kind}`)
  const jobs = await queued<Send>('notifications.send_email')
  return sendEmail(jobs.find((job) => job.data.delivery_id === outcome.deliveryId)!.data)
}

test.group('T-ORD-003 rejecting some items', (group) => {
  let emails: ReturnType<typeof captureEmails>
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    resetDeliveryFeeCache()
    resetCheckoutStatusCache()
    emails = captureEmails()
    return () => {
      emails.restore()
      resetDeliveryFeeCache()
      resetCheckoutStatusCache()
    }
  })
  group.each.teardown(forgetMade)

  test('T-ORD-003 rejecting one of two units accepts the rest, lowers the cash by that unit, splits its reservation and records it (AC-J12-06)', async ({
    assert,
  }) => {
    const order = await placed()
    const before = await rowsOf(order)
    const idempotencyKey = key()
    const body = some([[order.black, 1]], { note: NOTE })
    const response = await post(order, 'reject', body, idempotencyKey)
    assert.equal(response.status, 200, response.text)
    assert.include(response.body.data, {
      status: 'accepted',
      rejected_at: null,
      rejection_reason: null,
      shipment_status: 'pending',
    })
    assert.notInclude(response.text, 'torn')

    const after = await rowsOf(order)
    assert.deepEqual([after.rejected(order.black), after.rejected(order.white)], [1, 0])
    assert.equal(after.shopOrder.status, 'accepted')
    assert.isNotNull(after.shopOrder.accepted_at)
    assert.equal(after.shopOrder.version, order.version + 1)
    assert.equal(Number(after.shopOrder.total_minor), PLACED_TOTAL, 'the snapshot stays')
    assert.equal(after.parent.status, 'in_progress')
    assert.lengthOf(after.shipments, 1)

    // The delivery fee is unchanged, so only the unit's own amount comes off.
    assert.equal(after.payment.status, 'awaiting_collection')
    assert.equal(Number(after.payment.amount_minor), PLACED_TOTAL - BLACK)
    assert.equal(Number(after.allocation.amount_minor), PLACED_TOTAL - BLACK)

    assert.deepEqual(after.reservationsOf(order.black), ['released 2', 'committed 1'])
    assert.deepEqual(after.reservationsOf(order.white), ['committed 1'])
    assert.deepEqual(after.stockOf(order.bm), {
      onHand: before.stockOf(order.bm).onHand,
      reserved: before.stockOf(order.bm).reserved - 1,
    })
    assert.deepEqual(after.stockOf(order.wm), before.stockOf(order.wm))
    assert.lengthOf(after.releases, 1)
    assert.include(after.releases[0], {
      reserved_delta: -1,
      on_hand_delta: 0,
      reason_code: 'rejected_by_shop',
    })

    const items = [{ order_item_id: order.black, quantity: 1 }]
    assert.deepEqual(
      after.events.map((event) => event.type).filter((type) => type !== 'shop_order.placed'),
      ['shop_order.items_rejected', 'shop_order.accepted']
    )
    const event = after.events.find((one) => one.type === 'shop_order.items_rejected')!
    assert.equal(event.visibility, 'customer')
    assert.deepEqual(event.data, { items, reason: 'out_of_stock', note: NOTE })
    assert.deepEqual(
      after.audits.map((audit) => audit.action),
      ['shop_order.reject_items', 'shop_order.accept']
    )
    assert.deepEqual(after.audits[0].changes, {
      items,
      reason: 'out_of_stock',
      cod_amount_minor: { from: PLACED_TOTAL, to: PLACED_TOTAL - BLACK },
    })
    // One email says both: no "accepted" one beside it.
    const jobs = await dispatchesOf(order)
    assert.deepEqual(
      jobs.map((job) => job.event),
      ['shop_order.items_rejected']
    )

    const replay = await post(order, 'reject', body, idempotencyKey)
    assert.equal(replay.headers.get('idempotency-replayed'), 'true')
    const other = await post(order, 'reject', some([[order.black, 2]]), idempotencyKey)
    assert.equal(other.body.code, 'IDEMPOTENCY_KEY_REUSED')
    const still = await rowsOf(order)
    assert.equal(still.rejected(order.black), 1, 'rejected once')
  })

  test('T-ORD-003 a line rejected in full keeps no reservation, and the other line ships alone (AC-J12-17)', async ({
    assert,
  }) => {
    const order = await placed()
    const before = await rowsOf(order)
    const response = await post(order, 'reject', some([[order.black, 2]]))
    assert.equal(response.status, 200, response.text)
    const after = await rowsOf(order)
    assert.deepEqual(after.reservationsOf(order.black), ['released 2'])
    assert.equal(Number(after.payment.amount_minor), BLACK + FEE)

    const shipped = await post(order, 'fulfillment-events', {
      event: 'shipped',
      courier_name: 'Own rider',
    })
    assert.equal(shipped.status, 200, shipped.text)
    const sent = await db
      .from('shipment_items')
      .where('shop_order_id', order.shopOrderId)
      .select('order_item_id', 'quantity')
    assert.deepEqual(sent, [{ order_item_id: order.white, quantity: 1 }])
    for (const event of ['delivered', 'cod']) {
      const step =
        event === 'cod'
          ? await post(order, 'cod-collection', { outcome: 'collected', amount_minor: BLACK + FEE })
          : await post(order, 'fulfillment-events', { event })
      assert.equal(step.status, 200, step.text)
    }
    // Paid, and the customer still reads what the parcel cost.
    const mine = await call(order.client, 'GET', `/api/v1/me/orders/${order.number}`)
    const [paid] = mine.body.data.shop_orders
    assert.equal(paid.payment.status, 'collected')
    assert.equal(paid.not_supplied.amount_minor, 2 * BLACK)
    const end = await rowsOf(order)
    assert.deepEqual(end.reservationsOf(order.white), ['consumed 1'])
    assert.deepEqual(end.stockOf(order.bm), {
      onHand: before.stockOf(order.bm).onHand,
      reserved: before.stockOf(order.bm).reserved - 2,
    })

    const late = await post(order, 'reject', some([[order.white, 1]]))
    assert.equal(late.status, 409)
    assert.include(late.body.detail, 'already shipped')
  })

  test('T-ORD-003 T-ORD-004 more can be rejected from an accepted order, and the last units reject it whole', async ({
    assert,
  }) => {
    const order = await placed()
    await post(order, 'accept')
    const packed = await post(order, 'fulfillment-events', { event: 'packed' })
    assert.equal(packed.status, 200, packed.text)
    const first = await post(order, 'reject', some([[order.black, 1]]))
    const second = await post(order, 'reject', some([[order.black, 1]]))
    assert.deepEqual([first.status, second.status], [200, 200], second.text)
    const middle = await rowsOf(order)
    assert.equal(middle.shopOrder.status, 'accepted')
    assert.lengthOf(middle.shipments, 1)
    assert.deepEqual(middle.reservationsOf(order.black), ['released 2', 'released 1'])
    assert.equal(Number(middle.payment.amount_minor), BLACK + FEE)
    assert.lengthOf(
      middle.events.filter((event) => event.type === 'shop_order.accepted'),
      1
    )

    const last = await post(order, 'reject', some([[order.white, 1]], { reason: 'cannot_fulfil' }))
    assert.equal(last.status, 200, last.text)
    assert.include(last.body.data, { status: 'rejected', rejection_reason: 'cannot_fulfil' })
    const end = await rowsOf(order)
    assert.equal(end.payment.status, 'cancelled')
    assert.equal(end.parent.status, 'cancelled')
    assert.deepEqual(end.reservationsOf(order.white), ['released 1'])
    const jobs = await dispatchesOf(order)
    assert.deepEqual(jobs.map((job) => job.event).sort(), [
      'shop_order.accepted',
      'shop_order.items_rejected',
      'shop_order.items_rejected',
      'shop_order.rejected',
    ])
    // Each rejection of items is an event of its own; both are overtaken by the whole one.
    const partial = jobs.filter((job) => job.event === 'shop_order.items_rejected')
    for (const job of partial) {
      assert.deepEqual(await deliver(job), { kind: 'failed', reason: 'superseded' })
    }
    assert.lengthOf(emails.fake.sent, 0)
  })

  test('T-ORD-003 cancelling the rest gives back only what was kept', async ({ assert }) => {
    const order = await placed()
    const before = await rowsOf(order)
    await post(order, 'reject', some([[order.black, 1]]))
    const cancelled = await call(
      order.client,
      'POST',
      `/api/v1/me/orders/${order.number}/shop-orders/${order.number}-1/cancel`,
      { reason: 'changed_mind' },
      { 'Idempotency-Key': key() }
    )
    assert.equal(cancelled.status, 200, cancelled.text)
    const after = await rowsOf(order)
    assert.equal(after.shopOrder.status, 'cancelled')
    assert.deepEqual(after.reservationsOf(order.black), ['released 2', 'released 1'])
    assert.equal(after.stockOf(order.bm).reserved, before.stockOf(order.bm).reserved - 2)
    assert.equal(after.stockOf(order.wm).reserved, before.stockOf(order.wm).reserved - 1)
  })

  test("T-ORD-003 T-NOT-003 the email names what was taken off, what still comes and its cash, never the note, and the customer's and the seller's pages agree", async ({
    assert,
  }) => {
    const order = await placed()
    await post(order, 'reject', some([[order.black, 2]], { note: NOTE }))
    const [job] = await dispatchesOf(order)
    const outcome = await deliver(job)
    assert.equal(outcome.kind, 'sent')
    const [message] = emails.fake.sent
    assert.equal(message.to, order.user.email)
    assert.equal(message.template, 'shop_order.items_rejected.customer')
    assert.include(message.subject, order.number)
    const [off, comes] = message.text.split('What is still coming')
    assert.include(off, '2 x Organic cotton crew tee\n  Colour: Black / Size: M')
    assert.include(off, "The shop's reason: it is out of stock.")
    assert.notInclude(off, 'White')
    assert.include(comes, `1 x Organic cotton crew tee: ${formatNPR(BLACK)}`)
    assert.include(comes, 'Colour: White / Size: M')
    assert.notInclude(comes, 'Black')
    assert.include(comes, `To pay when this parcel arrives: ${formatNPR(BLACK + FEE)}`)
    for (const part of [message.text, message.html]) {
      assert.notInclude(part, 'torn')
      assert.include(part, new URL(`/account/orders/${order.number}`, appUrl).toString())
    }
    assert.deepEqual(await dispatchNotification(job), { kind: 'duplicate' })

    const mine = await call(order.client, 'GET', `/api/v1/me/orders/${order.number}`)
    const [parcel] = mine.body.data.shop_orders
    assert.equal(parcel.payment.amount_due.amount_minor, BLACK + FEE)
    const rejected = parcel.items.map(
      (item: { rejected_quantity: number }) => item.rejected_quantity
    )
    assert.sameMembers(rejected, [2, 0])
    const queue = await send(
      order.w.owner,
      'GET',
      `/api/v1/seller/shops/${order.w.shop.slug}/orders?status=accepted`
    )
    // The list leads with a line that is still sent, and counts what is.
    assert.equal(queue.body.data[0].item_count, 1)
    assert.include(queue.body.data[0].lead_item.variant_label, 'White')

    // Both lists take off what the order's own page does, and keep the total as placed beside it.
    const listed = await call(order.client, 'GET', '/api/v1/me/orders')
    const [row] = listed.body.data
    assert.equal(row.grand_total.amount_minor, PLACED_TOTAL)
    assert.deepEqual(row.not_supplied, parcel.not_supplied)
    assert.equal(listedTotalMinor(row.grand_total, row.not_supplied), BLACK + FEE)
    const [sold] = queue.body.data
    assert.equal(sold.total.amount_minor, PLACED_TOTAL)
    assert.equal(listedTotalMinor(sold.total, sold.not_supplied), BLACK + FEE)
  })

  test('T-ORD-003 T-SEC-001 the refusals write nothing', async ({ assert }) => {
    const order = await placed()
    const foreign = await placed()
    for (const id of [randomUUID(), foreign.black]) {
      const missing = await post(
        order,
        'reject',
        some([
          [order.white, 1],
          [id, 1],
        ])
      )
      assert.equal(missing.status, 404)
      assert.equal(missing.body.code, 'NOT_FOUND')
    }
    for (const [body, field, code] of [
      [some([[order.black, 3]]), 'items.0.quantity', 'max'],
      [
        some([
          [order.black, 1],
          [order.black, 1],
        ]),
        'items.1.order_item_id',
        'duplicate',
      ],
      [some([]), 'items', 'required'],
      [{ scope: 'items', reason: 'out_of_stock' }, 'items', 'required'],
      [
        {
          scope: 'items',
          reason: 'other',
          items: [{ order_item_id: order.black, quantity: 1, amount_minor: 1 }],
        },
        'items.0.amount_minor',
        'unknown_field',
      ],
      [some([[order.black, 0]]), 'items.0.quantity', null],
      [some([[order.black, 1.5]]), 'items.0.quantity', null],
      [some([['not-an-id', 1]]), 'items.0.order_item_id', null],
      [some([[order.black, 1]], { reason: undefined }), 'reason', null],
    ] as const) {
      const response = await post(order, 'reject', body)
      assert.equal(response.status, 422, JSON.stringify(body))
      assert.equal(response.body.errors[0].field, field)
      if (code !== null) assert.equal(response.body.errors[0].code, code)
    }
    const after = await rowsOf(order)
    assert.equal(after.shopOrder.status, 'awaiting_acceptance')
    assert.equal(Number(after.payment.amount_minor), PLACED_TOTAL)
    assert.deepEqual(after.reservationsOf(order.black), ['committed 2'])
    assert.lengthOf(await dispatchesOf(order), 0)
  })
})
