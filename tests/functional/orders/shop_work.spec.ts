import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { missingCodStep } from '#modules/orders/domain/cod_outcome'
import { PARCEL_STEPS, type ParcelStep } from '#modules/orders/domain/parcel_step'
import { SHIPMENT_STATUSES, type ShipmentStatus } from '#modules/orders/domain/shipment_status'
import { shopWork, type ShopWorkKind } from '#modules/orders/queries'
import { insertAccountOrder } from '#tests/support/checkout'
import { send, signIn } from '#tests/support/courier_http'
import {
  insertCourierAccount,
  insertPickupAddress,
  insertShop,
  insertUser,
} from '#tests/support/schema_rows'
import { createOwnerShop } from '#tests/support/shops'

/*
 * The work that waits for a shop (docs/01 FR-SHOP-017, proposed; 06 §6.3 `listShopOrders`; vendor
 * workspace part V2), on real rows.
 *
 * - T-ORD-118: which orders each `parcel` step and `cod_missing` find, on both paths of a parcel;
 *   that every count of the work list is the total of the list it opens; since when the oldest
 *   waits; and that another shop's orders are in none of them (T-SEC-001).
 */
type Path = 'manual' | 'courier'
type Courier = { accountId: string; addressId: string }
type CodStatus = 'awaiting_collection' | 'collected' | 'not_collected'

// The statuses each path can have (04a §11.5 `shipments_path_check`).
const ON_PATH: Record<Path, ShipmentStatus[]> = {
  manual: SHIPMENT_STATUSES.filter(
    (status) =>
      ![
        'booking_requested',
        'booked',
        'booking_failed',
        'needs_reconciliation',
        'out_for_delivery',
        'cancelled',
      ].includes(status)
  ),
  courier: SHIPMENT_STATUSES.filter((status) => status !== 'pending' && status !== 'packed'),
}

const EXPECTED: Record<ParcelStep, ShipmentStatus[]> = {
  to_pack: ['pending'],
  ready_for_pickup: ['packed', 'booking_requested', 'booked'],
  booking_problem: ['booking_failed', 'needs_reconciliation'],
  on_the_way: ['shipped', 'out_for_delivery'],
  delivery_failed: ['delivery_failed'],
  returning: ['returning'],
}

const HANDED_OVER: ReadonlySet<ShipmentStatus> = new Set([
  'shipped',
  'out_for_delivery',
  'delivered',
  'delivery_failed',
  'returning',
  'returned_to_origin',
])
const NOT_BOOKED: ReadonlySet<ShipmentStatus> = new Set([
  'booking_requested',
  'booking_failed',
  'needs_reconciliation',
  'cancelled',
])

const at = (time: string) => new Date(`2026-12-10T${time}:00Z`)

let references = 0

// The columns a parcel in `status` has (the CHECKs of 04a §11.5).
function parcelRow(status: ShipmentStatus, path: Path, courier: Courier, number: string) {
  references += 1
  const handedOver = HANDED_OVER.has(status)
  return {
    status,
    ...(path === 'courier'
      ? {
          logistics_account_id: courier.accountId,
          pickup_address_id: courier.addressId,
          merchant_reference: `${number}-S1`,
          cod_amount_minor: 110000,
          ...(NOT_BOOKED.has(status)
            ? {}
            : { external_shipment_id: `WORK-X${references}`, booked_at: at('05:00') }),
        }
      : {}),
    ...(handedOver
      ? { shipped_at: at('06:00'), courier_name: 'Test Courier', attempt_count: 1 }
      : {}),
    ...(status === 'delivered'
      ? { delivered_at: at('08:00'), return_window_ends_at: new Date('2026-12-20T08:00:00Z') }
      : {}),
    ...(status === 'cancelled' ? { cancelled_at: at('07:00') } : {}),
  }
}

async function sellerShop() {
  const shop = await createOwnerShop()
  const owner = await signIn(shop.ownerId)
  const customerId = await insertUser()
  const courier = {
    accountId: await insertCourierAccount(shop.shopId),
    addressId: await insertPickupAddress(shop.shopId),
  }
  const ask = (query: Record<string, string>) =>
    send(owner, 'GET', `/api/v1/seller/shops/${shop.slug}/orders?${new URLSearchParams(query)}`)

  const list = async (query: Record<string, string>) => {
    const response = await ask({ limit: '100', ...query })
    if (response.status !== 200) throw new Error(`listShopOrders answered ${response.text}`)
    const rows = response.body.data as { number: string }[]
    return {
      numbers: rows.map((row) => row.number).toSorted(),
      total: response.body.meta.total as number,
    }
  }

  const numbersOf = async (query: Record<string, string>) => {
    const { numbers } = await list(query)
    return numbers
  }

  // An accepted order with its parcel; the COD payment awaits collection unless told.
  const accepted = async (
    status: ShipmentStatus,
    path: Path,
    options: { cod?: CodStatus; placedAt?: Date } = {}
  ) => {
    const placedAt = options.placedAt ?? at('03:00')
    const order = await insertAccountOrder(customerId, [shop.shopId], { placedAt })
    const [shopOrder] = order.shopOrders
    await db
      .from('shop_orders')
      .where('id', shopOrder.id)
      .update({ status: 'accepted', accepted_at: at('04:00') })
    if (options.cod && options.cod !== 'awaiting_collection') {
      await db
        .from('payments')
        .where('shop_order_id', shopOrder.id)
        .update({
          status: options.cod,
          ...(options.cod === 'collected'
            ? { captured_minor: db.raw('amount_minor'), captured_at: at('09:00') }
            : {}),
        })
    }
    const [shipment] = await db
      .table('shipments')
      .insert({
        shop_order_id: shopOrder.id,
        shop_id: shop.shopId,
        ...parcelRow(status, path, courier, shopOrder.number),
      })
      .returning('id')
    return { ...shopOrder, shipmentId: shipment.id as string }
  }

  const event = (shipmentId: string, name: ShipmentStatus, occurredAt: Date) =>
    db.table('shipment_events').insert({
      shipment_id: shipmentId,
      shop_id: shop.shopId,
      event: name,
      status: name,
      actor_type: 'shop_member',
      actor_user_id: shop.ownerId,
      occurred_at: occurredAt,
      ...(name === 'delivery_failed' ? { reason_code: 'other' } : {}),
    })
  return { shop, customerId, ask, list, numbersOf, accepted, event }
}

async function workOf(shopId: string) {
  const work = await shopWork(shopId)
  const items = new Map(work.items.map((item) => [item.kind, item]))
  return {
    order: work.items.map((item) => item.kind),
    count: (kind: ShopWorkKind) => items.get(kind)!.count.count,
    since: (kind: ShopWorkKind) => items.get(kind)!.since,
    confirmBy: work.confirmBy,
  }
}

// The filters that a kind of work opens the orders list with.
const OPENS: Record<ShopWorkKind, Record<string, string>> = {
  to_confirm: { status: 'awaiting_acceptance' },
  delivery_failed: { status: 'accepted', parcel: 'delivery_failed' },
  booking_problem: { status: 'accepted', parcel: 'booking_problem' },
  ready_for_pickup: { status: 'accepted', parcel: 'ready_for_pickup' },
  to_pack: { status: 'accepted', parcel: 'to_pack' },
  cod_missing: { status: 'accepted', cod_missing: 'true' },
  returning: { status: 'accepted', parcel: 'returning' },
}

test.group('T-ORD-118 the parcels at each step', () => {
  test('T-ORD-118 every status of a parcel is at one step or at none, on both paths, and each count is its list', async ({
    assert,
  }) => {
    const w = await sellerShop()
    const numbers = new Map<ShipmentStatus, string[]>()
    for (const path of ['manual', 'courier'] as const) {
      for (const status of ON_PATH[path]) {
        const order = await w.accepted(status, path)
        numbers.set(status, [...(numbers.get(status) ?? []), order.number])
      }
    }
    const placedAt = at('02:00')
    await insertAccountOrder(w.customerId, [w.shop.shopId], { placedAt })
    await insertAccountOrder(w.customerId, [w.shop.shopId], { placedAt })

    for (const step of PARCEL_STEPS) {
      const found = await w.list({ parcel: step })
      const expected = EXPECTED[step].flatMap((status) => numbers.get(status)!).toSorted()
      assert.deepEqual(found.numbers, expected, step)
      assert.equal(found.total, expected.length, step)
    }

    const work = await workOf(w.shop.shopId)
    for (const [kind, query] of Object.entries(OPENS)) {
      const { total } = await w.list(query)
      assert.isAbove(total, 0, kind)
      assert.equal(work.count(kind as ShopWorkKind), total, kind)
    }
  })

  test('T-ORD-118 a finished order has no step, whatever its parcel says', async ({ assert }) => {
    const w = await sellerShop()
    const order = await w.accepted('shipped', 'manual', { cod: 'collected' })
    assert.deepEqual(await w.numbersOf({ parcel: 'on_the_way' }), [order.number])
    await db
      .from('shop_orders')
      .where('id', order.id)
      .update({ status: 'completed', completed_at: at('10:00') })
    assert.deepEqual(await w.numbersOf({ parcel: 'on_the_way' }), [])
    assert.deepEqual(await w.numbersOf({ cod_missing: 'true' }), [])
  })

  test("T-ORD-118 no other shop's order is counted or listed, nor one that is not paid yet [T-SEC-001]", async ({
    assert,
  }) => {
    const w = await sellerShop()
    const other = await sellerShop()
    await other.accepted('pending', 'manual')
    await other.accepted('delivered', 'courier')
    const unpaid = await insertAccountOrder(w.customerId, [w.shop.shopId, await insertShop()], {
      placedAt: at('03:00'),
    })
    await db
      .from('shop_orders')
      .where('order_id', unpaid.id)
      .update({ status: 'awaiting_payment', acceptance_due_at: null })

    const work = await workOf(w.shop.shopId)
    for (const [kind, query] of Object.entries(OPENS)) {
      const { total } = await w.list(query)
      assert.deepEqual([work.count(kind as ShopWorkKind), total], [0, 0], kind)
    }
    assert.isNull(work.confirmBy)
    assert.isNull(work.since('to_pack'))
  })
})

test.group('T-ORD-118 the cash that is not recorded', () => {
  test('T-ORD-118 cod_missing finds what `missingCodStep` calls missing, and nothing else', async ({
    assert,
  }) => {
    const w = await sellerShop()
    const missing: string[] = []
    let settled = 0
    for (const path of ['manual', 'courier'] as const) {
      for (const status of ON_PATH[path]) {
        for (const cod of ['awaiting_collection', 'collected', 'not_collected'] as const) {
          const order = await w.accepted(status, path, { cod })
          const step = missingCodStep({
            shopOrderStatus: 'accepted',
            shipmentStatus: status,
            codStatus: cod,
            courierPath: path === 'courier',
          })
          if (step === null) settled += 1
          else missing.push(order.number)
        }
      }
    }
    assert.isAbove(missing.length, 2)
    assert.isAbove(settled, 10)
    const found = await w.list({ cod_missing: 'true' })
    assert.deepEqual(found.numbers, missing.toSorted())
  })
})

test.group('T-ORD-118 how long the work has waited', () => {
  test('T-ORD-118 a new order waits since it was placed, and the soonest deadline is told', async ({
    assert,
  }) => {
    const w = await sellerShop()
    const place = (placedAt: Date, acceptanceDueAt: Date) =>
      insertAccountOrder(w.customerId, [w.shop.shopId], { placedAt, acceptanceDueAt })
    // The oldest order is not the one with the soonest deadline.
    await place(at('01:00'), new Date('2026-12-13T01:00:00Z'))
    await place(at('02:00'), new Date('2026-12-12T02:00:00Z'))
    const work = await workOf(w.shop.shopId)
    assert.equal(work.count('to_confirm'), 2)
    assert.deepEqual(work.since('to_confirm'), at('01:00'))
    assert.deepEqual(work.confirmBy, new Date('2026-12-12T02:00:00Z'))
  })

  test('T-ORD-118 a parcel waits since it last came to its status, or since the order was accepted', async ({
    assert,
  }) => {
    const w = await sellerShop()
    await w.accepted('pending', 'manual')
    const failed = await w.accepted('delivery_failed', 'manual')
    await w.event(failed.shipmentId, 'shipped', at('06:00'))
    await w.event(failed.shipmentId, 'delivery_failed', at('07:00'))
    await w.event(failed.shipmentId, 'delivery_failed', at('09:30'))
    // A courier's late report of the way there is not the failure it waits since.
    await w.event(failed.shipmentId, 'shipped', at('10:00'))
    const later = await w.accepted('delivery_failed', 'manual')
    await w.event(later.shipmentId, 'delivery_failed', at('11:00'))

    const work = await workOf(w.shop.shopId)
    assert.deepEqual(work.since('to_pack'), at('04:00'))
    assert.equal(work.count('delivery_failed'), 2)
    assert.deepEqual(work.since('delivery_failed'), at('09:30'))

    // Cash recorded before the parcel is marked delivered: it waits since the cash, not the way there.
    const paid = await w.accepted('shipped', 'manual', { cod: 'collected' })
    await w.event(paid.shipmentId, 'shipped', at('06:00'))
    const withCash = await workOf(w.shop.shopId)
    assert.equal(withCash.count('cod_missing'), 1)
    assert.deepEqual(withCash.since('cod_missing'), at('09:00'))
    // The most pressing first: the page shows them as they come.
    assert.deepEqual(work.order, [
      'to_confirm',
      'delivery_failed',
      'booking_problem',
      'ready_for_pickup',
      'to_pack',
      'cod_missing',
      'returning',
    ])
  })
})

test.group('T-ORD-118 the two filters in the address', () => {
  test('T-ORD-118 {label} is refused')
    .with([
      { label: 'a step that is none', field: 'parcel', value: 'delivered' },
      { label: 'an empty step', field: 'parcel', value: '' },
      { label: 'cod_missing=false', field: 'cod_missing', value: 'false' },
    ])
    .run(async ({ assert }, { field, value }) => {
      const w = await sellerShop()
      const refused = await w.ask({ [field]: value })
      assert.equal(refused.status, 400, refused.text)
      assert.equal(refused.body.code, 'INVALID_QUERY_PARAMETER')
      assert.equal(refused.body.errors[0].field, field)
    })

  test('T-ORD-118 a cursor belongs to the filters it was made with', async ({ assert }) => {
    const w = await sellerShop()
    for (let n = 0; n < 2; n++) await w.accepted('pending', 'manual')
    const page = await w.ask({ parcel: 'to_pack', limit: '1' })
    const cursor = String(page.body.meta.next_cursor)
    const next = await w.ask({ parcel: 'to_pack', limit: '1', cursor })
    assert.equal(next.status, 200, next.text)
    assert.notEqual(next.body.data[0].number, page.body.data[0].number)
    const others: Record<string, string>[] = [
      { parcel: 'returning' },
      {},
      { parcel: 'to_pack', cod_missing: 'true' },
    ]
    for (const other of others) {
      const refused = await w.ask({ ...other, limit: '1', cursor })
      assert.equal(refused.status, 400, JSON.stringify(other))
      assert.equal(refused.body.errors[0].field, 'cursor')
    }
  })
})
