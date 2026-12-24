import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { courierWorld, type CourierWorld } from '#tests/support/courier'
import { key, send, signIn } from '#tests/support/courier_http'
import { useJobBoss } from '#tests/support/jobs'
import { addMember, createOwnerShop } from '#tests/support/shops'

/*
 * `recordCodCollection` over the JSON API (`POST /api/v1/seller/shops/{shopSlug}/orders/
 * {shopOrderNumber}/cod-collection`; 06 §13.5; 05 §6.5, §6.3, §8.9; 01 FR-FUL-002,
 * FR-PAY-001; 02 J-13; R1-S part 6d-ii). The world is `courierWorld({ mode: 'manual' })`:
 * an accepted COD shop order of Rs 1,100 (110000 paisa) with a `pending` manual shipment,
 * moved through `recordFulfillmentEvent` as each test needs.
 *
 * - T-PAY-011: `collected` with the whole amount while the parcel has shipped or was
 *   delivered (captured in full, allocation included; the customer's event, the audit row
 *   with the note as its reason, `next_steps`); a different amount, a missing one, or one
 *   with `not_collected` is 422; `collected` before shipment and `not_collected` while a
 *   delivery failed or the parcel is on its way out are 409; `not_collected` on the way back
 *   or after a delivery (the shop's own event); the same outcome again changes nothing,
 *   the other one is 409; a shop order the return to origin cancelled refuses a change.
 * - T-FUL-004: delivered and collected in either order, nothing posted to the ledger in
 *   R1-S; once collected, only `delivered` follows.
 * - T-SEC-001, T-SEC-003, T-SEC-030: another shop's order is 404, a viewer 403, the key
 *   is required and the body is an allowlist.
 */

const DUE = 110000
const NOTE = 'Courier handed over the cash at the branch'

const base = (world: CourierWorld) =>
  `/api/v1/seller/shops/${world.slug}/orders/${world.shopOrder.number}`

const withKey = () => ({ 'Idempotency-Key': key() })

const SHIPPED = { event: 'shipped', courier_name: 'Sajilo Courier' }

async function codWorld() {
  const world = await courierWorld({ mode: 'manual' })
  const owner = await signIn(world.ownerId)
  const tryStep = (body: Record<string, unknown>) =>
    send(owner, 'POST', `${base(world)}/fulfillment-events`, body, withKey())
  // A setup step: it must be recorded, or the test would check the wrong state.
  const step = async (body: Record<string, unknown>) => {
    const response = await tryStep(body)
    if (response.status !== 200) throw new Error(`setup step failed: ${response.text}`)
    return response
  }
  const cash = (body: Record<string, unknown>, headers: Record<string, string> = withKey()) =>
    send(owner, 'POST', `${base(world)}/cod-collection`, body, headers)
  return { world, owner, step, tryStep, cash }
}

async function paymentOf(world: CourierWorld) {
  return db.from('payments').where('id', world.paymentId).firstOrFail()
}

async function statusOf(world: CourierWorld) {
  const payment = await paymentOf(world)
  return payment.status as string
}

async function eventsOf(world: CourierWorld, type: string) {
  return db.from('order_events').where({ shop_order_id: world.shopOrder.id, type })
}

async function ledgerCount(world: CourierWorld) {
  const rows = await db.from('ledger_entries').where('shop_order_id', world.shopOrder.id)
  return rows.length
}

test.group('T-PAY-011 recordCodCollection', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test('T-PAY-011 collected while shipped: captured in full, the customer sees it, the note is the audit reason', async ({
    assert,
  }) => {
    const { world, step, cash } = await codWorld()
    await step(SHIPPED)
    const response = await cash({ outcome: 'collected', amount_minor: DUE, note: NOTE })
    assert.equal(response.status, 200, response.text)
    assert.deepEqual(response.body.data.payment, {
      method: 'cod',
      status: 'collected',
      amount_minor: DUE,
      captured_minor: DUE,
    })
    assert.deepEqual(response.body.data.next_steps, ['mark_delivered'])
    const payment = await paymentOf(world)
    assert.equal(Number(payment.captured_minor), DUE)
    assert.isNotNull(payment.captured_at)
    const allocation = await db
      .from('payment_allocations')
      .where('payment_id', world.paymentId)
      .firstOrFail()
    assert.equal(Number(allocation.captured_minor), DUE)
    const events = await eventsOf(world, 'payment.cod_collected')
    assert.lengthOf(events, 1)
    assert.equal(events[0].visibility, 'customer')
    assert.deepEqual(events[0].data, {
      from: 'awaiting_collection',
      to: 'collected',
      amount_minor: DUE,
    })
    const audits = await db
      .from('audit_logs')
      .where({ subject_id: world.paymentId, action: 'payment.cod_collect' })
    assert.lengthOf(audits, 1)
    assert.equal(audits[0].reason, NOTE)
    assert.isFalse(JSON.stringify(events[0].data).includes(NOTE))
    assert.isFalse(JSON.stringify(response.body).includes(NOTE))
  })

  test('T-FUL-004 collected then delivered, and delivered then collected, post nothing in R1-S', async ({
    assert,
  }) => {
    const first = await codWorld()
    await first.step(SHIPPED)
    const cashed = await first.cash({ outcome: 'collected', amount_minor: DUE })
    assert.equal(cashed.status, 200)
    const failed = await first.tryStep({ event: 'delivery_failed', failure_reason: 'refused' })
    assert.equal(failed.status, 409)
    const delivered = await first.step({ event: 'delivered' })
    assert.equal(delivered.status, 200)
    assert.equal(await ledgerCount(first.world), 0)

    const second = await codWorld()
    await second.step(SHIPPED)
    const deliveredFirst = await second.step({ event: 'delivered' })
    assert.deepEqual(deliveredFirst.body.data.next_steps, ['record_cod_collection'])
    const collected = await second.cash({ outcome: 'collected', amount_minor: DUE })
    assert.equal(collected.status, 200, collected.text)
    assert.deepEqual(collected.body.data.next_steps, [])
    assert.equal(await ledgerCount(second.world), 0)
  })

  test('T-PAY-011 {name} is 422 on amount_minor, and nothing changes (AC-J13-04)')
    .with([
      {
        name: 'a part of the amount',
        body: { outcome: 'collected', amount_minor: 100000 },
        code: 'amount_mismatch',
        // In rupees, as the shop reads money, never in paisa (08 §5.11).
        message:
          'Record the whole amount due, NPR\u00a01,100. A part payment is handled by DripNepal.',
      },
      { name: 'collected with no amount', body: { outcome: 'collected' }, code: 'required' },
      {
        name: 'not collected with an amount',
        body: { outcome: 'not_collected', amount_minor: DUE },
        code: 'not_allowed',
      },
    ])
    .run(async ({ assert }, row) => {
      const { world, step, cash } = await codWorld()
      await step(SHIPPED)
      const response = await cash(row.body)
      assert.equal(response.status, 422, response.text)
      assert.equal(response.body.errors[0].field, 'amount_minor')
      assert.equal(response.body.errors[0].code, row.code)
      if (row.message) assert.equal(response.body.errors[0].message, row.message)
      assert.equal(await statusOf(world), 'awaiting_collection')
    })

  test('T-PAY-011 {name} is 409, and nothing changes')
    .with([
      {
        name: 'collected before the parcel shipped',
        before: [],
        body: { outcome: 'collected', amount_minor: DUE },
      },
      {
        name: 'not collected while the parcel is out',
        before: [SHIPPED],
        body: { outcome: 'not_collected' },
      },
      {
        name: 'not collected while a delivery failed',
        before: [SHIPPED, { event: 'delivery_failed', failure_reason: 'customer_unreachable' }],
        body: { outcome: 'not_collected' },
      },
    ])
    .run(async ({ assert }, row) => {
      const { world, step, cash } = await codWorld()
      for (const body of row.before) await step(body)
      const response = await cash(row.body)
      assert.equal(response.status, 409, response.text)
      assert.equal(response.body.code, 'INVALID_STATE_TRANSITION')
      assert.equal(response.body.current_status, 'awaiting_collection')
      assert.equal(await statusOf(world), 'awaiting_collection')
    })

  test('T-PAY-011 not collected on the way back is the shop’s own event, and the return leaves it', async ({
    assert,
  }) => {
    const { world, step, cash } = await codWorld()
    await step(SHIPPED)
    await step({ event: 'delivery_failed', failure_reason: 'refused' })
    await step({ event: 'returning' })
    const response = await cash({ outcome: 'not_collected', note: NOTE })
    assert.equal(response.status, 200, response.text)
    assert.equal(await statusOf(world), 'not_collected')
    const events = await eventsOf(world, 'payment.cod_not_collected')
    assert.lengthOf(events, 1)
    assert.equal(events[0].visibility, 'shop')
    const back = await step({
      event: 'returned_to_origin',
      items: [{ order_item_id: world.itemId, restock_quantity: 2 }],
    })
    assert.equal(back.status, 200, back.text)
    assert.equal(await statusOf(world), 'not_collected')
  })

  test('T-PAY-011 not collected after a delivery is a dispute: recorded, the order stays accepted', async ({
    assert,
  }) => {
    const { world, step, cash } = await codWorld()
    await step(SHIPPED)
    await step({ event: 'delivered' })
    const response = await cash({ outcome: 'not_collected' })
    assert.equal(response.status, 200, response.text)
    assert.equal(await statusOf(world), 'not_collected')
    assert.equal(response.body.data.shop_order.status, 'accepted')
  })

  test('T-PAY-011 the same outcome again changes nothing, the other one is 409', async ({
    assert,
  }) => {
    const { world, step, cash } = await codWorld()
    await step(SHIPPED)
    await cash({ outcome: 'collected', amount_minor: DUE })
    const again = await cash({ outcome: 'collected', amount_minor: DUE })
    assert.equal(again.status, 200, again.text)
    assert.lengthOf(await eventsOf(world, 'payment.cod_collected'), 1)
    const other = await cash({ outcome: 'not_collected' })
    assert.equal(other.status, 409)
    assert.equal(other.body.current_status, 'collected')
    assert.equal(await statusOf(world), 'collected')
  })

  test('T-PAY-011 the same key replays the answer and records once', async ({ assert }) => {
    const { world, step, cash } = await codWorld()
    await step(SHIPPED)
    const headers = withKey()
    const first = await cash({ outcome: 'collected', amount_minor: DUE }, headers)
    const again = await cash({ outcome: 'collected', amount_minor: DUE }, headers)
    assert.deepEqual(again.body, first.body)
    assert.equal(again.headers.get('idempotency-replayed'), 'true')
    assert.lengthOf(await eventsOf(world, 'payment.cod_collected'), 1)
  })

  test('T-PAY-011 after the return to origin cancelled the order, collected is 409', async ({
    assert,
  }) => {
    const { world, step, cash } = await codWorld()
    await step(SHIPPED)
    await step({ event: 'delivery_failed', failure_reason: 'refused' })
    await step({ event: 'returning' })
    await step({
      event: 'returned_to_origin',
      items: [{ order_item_id: world.itemId, restock_quantity: 2 }],
    })
    const response = await cash({ outcome: 'collected', amount_minor: DUE })
    assert.equal(response.status, 409, response.text)
    assert.equal(await statusOf(world), 'not_collected')
    const same = await cash({ outcome: 'not_collected' })
    assert.equal(same.status, 200, same.text)
  })
})

test.group('T-SEC recordCodCollection access and input', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test("T-SEC-001 another shop's order answers 404", async ({ assert }) => {
    const { world, step } = await codWorld()
    await step(SHIPPED)
    const other = await createOwnerShop()
    const stranger = await signIn(other.ownerId)
    const response = await send(
      stranger,
      'POST',
      `/api/v1/seller/shops/${other.slug}/orders/${world.shopOrder.number}/cod-collection`,
      { outcome: 'collected', amount_minor: DUE },
      withKey()
    )
    assert.equal(response.status, 404)
    assert.equal(await statusOf(world), 'awaiting_collection')
  })

  test('T-SEC-030 a viewer gets 403', async ({ assert }) => {
    const { world, step } = await codWorld()
    await step(SHIPPED)
    const viewer = await signIn(await addMember(world.shopId, 'viewer'))
    const response = await send(
      viewer,
      'POST',
      `${base(world)}/cod-collection`,
      { outcome: 'collected', amount_minor: DUE },
      withKey()
    )
    assert.equal(response.status, 403)
    assert.equal(response.body.code, 'FORBIDDEN')
  })

  test('T-SEC-003 an unknown member is 422 and the key is required', async ({ assert }) => {
    const { world, step, cash } = await codWorld()
    await step(SHIPPED)
    const extra = await cash({ outcome: 'collected', amount_minor: DUE, captured_minor: DUE })
    assert.equal(extra.status, 422)
    assert.equal(extra.body.errors[0].code, 'unknown_field')
    const keyless = await cash({ outcome: 'collected', amount_minor: DUE }, {})
    assert.equal(keyless.body.code, 'IDEMPOTENCY_KEY_REQUIRED')
    assert.equal(await statusOf(world), 'awaiting_collection')
  })
})
