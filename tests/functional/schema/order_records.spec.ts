import { test } from '@japa/runner'
import { randomBytes, randomUUID } from 'node:crypto'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import db from '@adonisjs/lucid/services/db'
import {
  accepted,
  insertInventoryItem,
  insertLocation,
  insertOrder,
  insertOrderLine,
  insertShop,
  insertShopOrder,
  insertUser,
  orderValues,
  refused,
  shippingAddress,
  shopOrderValues,
  shopValues,
  type Row,
} from '#tests/support/schema_rows'

/*
 * What the database keeps true of an order once it is placed (docs/04a §11.1 to §11.3, §8.2, §8.3;
 * docs/04 §16):
 * - T-ORD-101: amounts and snapshots are written once (INV-08), and the removal counters only grow.
 * - T-ORD-107: one shop order for a shop in an order.
 * - T-ORD-108: every CHECK of `orders`, `shop_orders` and `order_items` fires.
 * - T-INV-101: the deltas, reference and reason of each kind of movement; a restock is written once.
 * - T-INV-102: one open reservation for a line.
 * - T-SHOP-102: a shop is active only with an accepted agreement (INV-18).
 *
 * T-ORD-101 and T-ORD-108 take the columns and the CHECKs from the catalogue, so a new one without
 * an entry here fails. Each refusal runs in its own savepoint, after the same row was accepted.
 */
const NOW = db.raw('now()')
const LATER = db.raw(`now() + interval '1 day'`)

// The columns that may change after an order is placed; every other one is written once.
const MAY_CHANGE: Record<string, string[]> = {
  orders: [
    'status',
    'updated_at',
    'idempotency_key_id',
    // Encrypted or personal: key rotation and the retention redaction (docs/04 §19.2).
    'shipping_address',
    'customer_email_snapshot',
    'customer_note',
    'contact_phone_hash',
    'verification_status',
    'verification_method',
    'verified_at',
    'verification_notes',
  ],
  shop_orders: [
    'status',
    'cancel_reason',
    'rejection_reason',
    'acceptance_due_at',
    'accepted_at',
    'completed_at',
    'cancelled_at',
    'rejected_at',
    'version',
    'updated_at',
  ],
  order_items: ['rejected_quantity', 'cancelled_quantity', 'returned_quantity', 'updated_at'],
}

// Another value of a column's type. The guard runs before every CHECK, so it need not be a valid one.
const OTHER: Record<string, unknown> = {
  'bigint': 987654,
  'integer': 987,
  'smallint': 98,
  'text': 'something else',
  'character': 'USD',
  'boolean': false,
  'uuid': randomUUID(),
  'timestamp with time zone': db.raw(`now() + interval '9 days'`),
  'jsonb': '{}',
  'bytea': randomBytes(32),
}

async function placedLine() {
  const shopOrder = await insertShopOrder(await insertShop())
  const line = await insertOrderLine(shopOrder)
  return { shopOrder, lineId: line.id, variantId: line.variantId }
}

test.group('T-ORD-101 the snapshots of a placed order', () => {
  test('T-ORD-101 every column that is not listed gives P0001 when it changes, in {$self}')
    .with(Object.keys(MAY_CHANGE))
    .run(async ({ assert }, table) => {
      const { shopOrder, lineId } = await placedLine()
      const id = { orders: shopOrder.orderId, shop_orders: shopOrder.id, order_items: lineId }[
        table
      ]!
      const columns: { name: string; type: string }[] = await db
        .from('information_schema.columns')
        .where({ table_schema: 'public', table_name: table })
        .select('column_name as name', 'data_type as type')
      const names = columns.map((column) => column.name)
      assert.isAbove(names.length, 20)
      assert.includeMembers(names, MAY_CHANGE[table])

      for (const { name, type } of columns) {
        assert.property(OTHER, type, `${name}: no other value of type ${type}`)
        const change = (trx: TransactionClientContract) =>
          trx
            .from(table)
            .where('id', id)
            .update({ [name]: OTHER[type] })
        if (!MAY_CHANGE[table].includes(name)) {
          await refused(assert, change, { code: 'P0001', message: /only/ }, `${table}.${name}`)
          continue
        }
        // It may still break a CHECK, but the guard lets it through.
        const code = await db
          .transaction(async (trx) => {
            await change(trx)
          })
          .then(
            () => 'accepted',
            (error: { code: string }) => error.code
          )
        assert.notEqual(code, 'P0001', `${table}.${name}`)
      }
    })

  test('T-ORD-101 a removal counter of a line grows and never goes back', async ({ assert }) => {
    for (const counter of ['rejected_quantity', 'cancelled_quantity', 'returned_quantity']) {
      const { lineId } = await placedLine()
      const set = (trx: TransactionClientContract, quantity: number) =>
        trx
          .from('order_items')
          .where('id', lineId)
          .update({ [counter]: quantity })
      await db.transaction((trx) => set(trx, 1))
      await db.transaction((trx) => set(trx, 2))
      await refused(
        assert,
        (trx) => set(trx, 1),
        { code: 'P0001', message: /can only grow/ },
        counter
      )
    }
  })
})

test.group('T-ORD-107 one shop order for a shop in an order', () => {
  test('T-ORD-107 a second shop order of the same shop gives 23505, another shop’s is accepted', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const first = await insertShopOrder(shopId)
    const second = first.number.replace(/-1$/, '-2')
    await accepted(
      assert,
      async (trx) =>
        trx.table('shop_orders').insert(shopOrderValues(first.orderId, await insertShop(), second)),
      'another shop'
    )
    await refused(
      assert,
      (trx) => trx.table('shop_orders').insert(shopOrderValues(first.orderId, shopId, second)),
      { code: '23505', constraint: 'shop_orders_order_shop_key' },
      'the same shop'
    )
  })
})

const address = (change: Row) =>
  JSON.stringify({ ...JSON.parse(shippingAddress()), ...(change as Record<string, unknown>) })

// For each CHECK, changes to a valid row that break it and no CHECK that is tested before it.
const BREAKS: Record<string, Record<string, Row[]>> = {
  orders: {
    orders_amounts_check: [
      { discount_total_minor: 100001, grand_total_minor: 9999 },
      { discount_total_minor: -1, grand_total_minor: 110001 },
      { shipping_total_minor: -1, grand_total_minor: 99999 },
      { items_subtotal_minor: -1, grand_total_minor: 9999 },
    ],
    orders_cod_status_check: [{ status: 'awaiting_payment' }],
    orders_contact_phone_hash_check: [{ contact_phone_hash: randomBytes(31) }],
    orders_currency_check: [{ currency: 'USD' }],
    orders_customer_check: [{ customer_user_id: null }],
    orders_customer_note_check: [{ customer_note: 'x'.repeat(501) }],
    orders_number_check: [{ number: 'DN-ILOU123' }, { number: 'DN-123456' }],
    orders_payment_method_check: [{ payment_method: 'card' }],
    orders_purchase_channel_check: [{ purchase_channel: 'direct' }, { purchase_channel: '' }],
    orders_recipient_present_check: [
      { shipping_address: address({ recipient_name_enc: null }) },
      { shipping_address: address({ recipient_phone_enc: null }) },
    ],
    orders_request_id_check: [{ request_id: 'short' }],
    orders_shipping_address_check: [
      { shipping_address: address({ district_code: '307' }) },
      { shipping_address: address({ ward_no: undefined }) },
      { shipping_address: '[]', customer_email_snapshot: null },
    ],
    orders_shipping_address_enc_check: [
      { shipping_address: address({ recipient_name_enc: 'Sita Sharma' }) },
      { shipping_address: address({ recipient_phone_enc: '9812345678' }) },
      { shipping_address: address({ area_tole_enc: 'Thamel' }) },
      { shipping_address: address({ street_landmark_enc: 'Near the temple' }) },
    ],
    orders_shipping_address_location_pin_check: [
      { shipping_address: address({ location_pin_enc: '27.7172,85.3240' }) },
    ],
    orders_status_check: [{ status: 'paid' }],
    orders_totals_check: [{ grand_total_minor: 110001 }, { grand_total_minor: 100000 }],
    orders_verification_check: [
      { verification_status: 'verified' },
      { verification_status: 'review_required', verification_method: 'post' },
    ],
  },
  shop_orders: {
    shop_orders_acceptance_due_check: [{ acceptance_due_at: null }],
    shop_orders_accepted_check: [{ status: 'accepted' }],
    shop_orders_amounts_check: [
      { commission_total_minor: 100001 },
      { commission_total_minor: -1 },
      { discount_minor: 100001, total_minor: 9999 },
      { shipping_fee_minor: -1, total_minor: 99999 },
    ],
    shop_orders_cancel_reason_check: [
      { status: 'cancelled', cancel_reason: 'no_reason', cancelled_at: NOW },
    ],
    shop_orders_cancelled_check: [
      { status: 'cancelled' },
      { cancel_reason: 'customer_cancelled', cancelled_at: NOW },
    ],
    shop_orders_completed_check: [{ status: 'completed', accepted_at: NOW }, { completed_at: NOW }],
    shop_orders_currency_check: [{ currency: 'USD' }],
    shop_orders_estimate_check: [{ est_min_days_snapshot: 4 }, { est_min_days_snapshot: -1 }],
    shop_orders_number_check: [{ number: 'DN-0000000-0' }],
    shop_orders_rejected_check: [
      { status: 'rejected' },
      { rejection_reason: 'other', rejected_at: NOW },
    ],
    shop_orders_rejection_reason_check: [
      { status: 'rejected', rejection_reason: 'because', rejected_at: NOW },
    ],
    shop_orders_return_policy_snapshot_check: [
      { return_policy_snapshot: '' },
      { return_policy_snapshot: 'x'.repeat(5001) },
    ],
    shop_orders_shipping_fee_source_check: [{ shipping_fee_source: 'guess' }],
    shop_orders_status_check: [{ status: 'paid' }],
    shop_orders_totals_check: [{ total_minor: 110001 }, { total_minor: 100000 }],
  },
  order_items: {
    order_items_commission_check: [
      { commission_minor: 100001 },
      { commission_minor: -1 },
      { commission_rate_bp: 10001 },
    ],
    order_items_currency_check: [{ currency: 'USD' }],
    order_items_discount_check: [
      { discount_minor: -1, line_total_minor: 100001 },
      { discount_minor: 100001, line_total_minor: -1 },
    ],
    order_items_prices_check: [{ compare_at_price_minor_snapshot: 50000 }],
    order_items_quantity_check: [
      { quantity: 0, line_subtotal_minor: 0, line_total_minor: 0, commission_minor: 0 },
    ],
    order_items_removed_check: [
      { rejected_quantity: 3 },
      { rejected_quantity: 1, cancelled_quantity: 1, returned_quantity: 1 },
      { returned_quantity: -1 },
    ],
    order_items_snapshot_check: [
      { product_title_snapshot: '' },
      { image_url_snapshot: 'http://example.com/a.jpg' },
    ],
    order_items_subtotal_check: [{ line_subtotal_minor: 100001, line_total_minor: 100001 }],
    order_items_tax_check: [{ tax_rate_bp: 10001 }, { tax_minor: -1 }, { tax_minor: 100001 }],
    order_items_total_check: [
      { line_total_minor: 99999 },
      { tax_inclusive: false, tax_minor: 100 },
    ],
    order_items_warranty_snapshot_check: [
      { warranty_snapshot: '' },
      { warranty_snapshot: 'x'.repeat(1001) },
    ],
  },
}

test.group('T-ORD-108 every CHECK of an order fires', () => {
  test('T-ORD-108 each CHECK of {$self} refuses the row that breaks it with 23514')
    .with(Object.keys(BREAKS))
    .run(async ({ assert }, table) => {
      const checks = await db
        .from('pg_constraint')
        .where('contype', 'c')
        .whereRaw('conrelid = ?::regclass', [table])
        .select('conname')
      assert.sameMembers(
        checks.map((check) => check.conname),
        Object.keys(BREAKS[table]),
        'every CHECK of the catalogue has a case'
      )

      // A valid row of the table, as columns.
      await insertLocation()
      const { shopOrder, lineId } = await placedLine()
      let valid: () => Row
      if (table === 'orders') {
        const customerUserId = await insertUser()
        valid = () => orderValues(customerUserId)
      } else if (table === 'shop_orders') {
        const { id, number } = await insertOrder()
        valid = () => shopOrderValues(id, shopOrder.shopId, `${number}-1`)
      } else {
        const line = await db.from('order_items').where('id', lineId).firstOrFail()
        delete line.id
        await db.from('order_items').where('id', lineId).delete()
        valid = () => line
      }
      await accepted(assert, (trx) => trx.table(table).insert(valid()), 'the valid row')

      for (const [constraint, rows] of Object.entries(BREAKS[table])) {
        for (const [index, values] of rows.entries()) {
          await refused(
            assert,
            (trx) => trx.table(table).insert({ ...valid(), ...values }),
            { code: '23514', constraint },
            `${constraint} ${index + 1}`
          )
        }
      }
    })
})

test.group('T-INV-102 one open reservation for a line', () => {
  test('T-INV-102 a second held or committed reservation gives 23505, until the first is closed', async ({
    assert,
  }) => {
    const { shopOrder, lineId, variantId } = await placedLine()
    await insertInventoryItem(shopOrder.shopId, variantId, { on_hand: 5, reserved: 2 })
    const reservation = (values: Row = {}): Row => ({
      order_id: shopOrder.orderId,
      order_item_id: lineId,
      shop_id: shopOrder.shopId,
      variant_id: variantId,
      quantity: 2,
      status: 'committed',
      ...values,
    })
    const [first] = await db.table('inventory_reservations').insert(reservation()).returning('id')
    for (const values of [{}, { status: 'held', expires_at: LATER }]) {
      await refused(
        assert,
        (trx) => trx.table('inventory_reservations').insert(reservation(values)),
        { code: '23505', constraint: 'inventory_reservations_open_item_key' },
        JSON.stringify(values)
      )
    }
    await db
      .from('inventory_reservations')
      .where('id', first.id)
      .update({ status: 'released', resolved_at: NOW })
    await accepted(
      assert,
      (trx) => trx.table('inventory_reservations').insert(reservation()),
      'after the release'
    )
  })
})

// A valid movement of each kind: its deltas, reference and reason (docs/04a §8.3).
const MOVEMENTS: Record<string, Row> = {
  reserve: { deltas: [0, 2], reference_type: 'inventory_reservation', reason_code: 'checkout' },
  release: { deltas: [0, -2], reference_type: 'inventory_reservation', reason_code: 'cancelled' },
  commit: { deltas: [0, 0], reference_type: 'inventory_reservation', reason_code: 'paid' },
  ship: { deltas: [-2, -2], reference_type: 'shipment', reason_code: 'shipped' },
  return_restock: { deltas: [2, 0], reference_type: 'return_request', reason_code: 'returned' },
  rto_restock: { deltas: [2, 0], reference_type: 'shipment', reason_code: 'returned' },
  adjustment: { deltas: [-1, 0], reference_type: 'request', reason_code: 'damaged' },
  stocktake: { deltas: [0, 0], reference_type: 'request', reason_code: 'stocktake' },
  correction: { deltas: [3, -1], reference_type: 'audit_log', reason_code: 'drift_repair' },
}
// Deltas that a kind must refuse. A correction may write any.
const WRONG_DELTAS: Record<string, [number, number][]> = {
  reserve: [
    [0, -2],
    [0, 0],
    [1, 2],
  ],
  release: [
    [0, 2],
    [0, 0],
    [2, -2],
  ],
  commit: [
    [0, 1],
    [-1, 0],
  ],
  ship: [
    [-2, 0],
    [-2, -1],
    [2, 2],
    [0, 0],
  ],
  return_restock: [
    [-2, 0],
    [2, 2],
    [0, 0],
  ],
  rto_restock: [
    [-2, 0],
    [2, 2],
    [0, 0],
  ],
  adjustment: [
    [0, 0],
    [1, 1],
  ],
  stocktake: [[0, 1]],
  correction: [],
}

test.group('T-INV-101 the stock journal', () => {
  test('T-INV-101 a movement has the deltas, the reference and the reason of its kind, and a restock is written once', async ({
    assert,
  }) => {
    const { shopOrder, variantId } = await placedLine()
    await insertInventoryItem(shopOrder.shopId, variantId, { on_hand: 5, reserved: 2 })
    const movement = (kind: string, values: Row = {}): Row => {
      const { deltas, ...rest } = MOVEMENTS[kind]
      const [onHand, reserved] = deltas as [number, number]
      return {
        shop_id: shopOrder.shopId,
        variant_id: variantId,
        kind,
        on_hand_delta: onHand,
        reserved_delta: reserved,
        reference_id: randomUUID(),
        ...rest,
        ...values,
      }
    }
    const insert = (row: Row) => (trx: TransactionClientContract) =>
      trx.table('inventory_movements').insert(row)

    for (const kind of Object.keys(MOVEMENTS)) {
      await accepted(assert, insert(movement(kind)), kind)
      for (const [onHand, reserved] of WRONG_DELTAS[kind]) {
        await refused(
          assert,
          insert(movement(kind, { on_hand_delta: onHand, reserved_delta: reserved })),
          { code: '23514', constraint: 'inventory_movements_deltas_check' },
          `${kind} ${onHand}/${reserved}`
        )
      }
      const wrongType = kind === 'ship' ? 'request' : 'shipment'
      if (kind !== 'rto_restock') {
        await refused(
          assert,
          insert(movement(kind, { reference_type: wrongType })),
          { code: '23514', constraint: 'inventory_movements_reference_check' },
          `${kind} of a ${wrongType}`
        )
      }
    }
    for (const [kind, reason] of [
      ['adjustment', 'stocktake'],
      ['stocktake', 'damaged'],
      ['correction', 'damaged'],
      ['reserve', 'Not A Code'],
    ]) {
      await refused(
        assert,
        insert(movement(kind, { reason_code: reason })),
        { code: '23514', constraint: 'inventory_movements_reason_code_check' },
        `${kind} for ${reason}`
      )
    }

    // Once for a reference, variant and kind; the shop's own counts have no such limit.
    const reference = randomUUID()
    for (const kind of Object.keys(MOVEMENTS)) {
      const row = movement(kind, { reference_id: reference })
      await db.table('inventory_movements').insert(row)
      if (['adjustment', 'stocktake', 'correction'].includes(kind)) {
        await accepted(assert, insert(row), `${kind} again`)
      } else {
        await refused(
          assert,
          insert(row),
          { code: '23505', constraint: 'inventory_movements_reference_once_key' },
          `${kind} again`
        )
      }
    }
  })
})

test.group('T-SHOP-102 an active shop has its agreement', () => {
  test('T-SHOP-102 a shop cannot be made active, or inserted active, before its owner accepted the agreement', async ({
    assert,
  }) => {
    const ownerId = await insertUser()
    const approval: Row = { status: 'active', approved_at: NOW, approved_by: await insertUser() }
    const [shop] = await db.table('shops').insert(shopValues(ownerId)).returning('id')
    const activate = (trx: TransactionClientContract) =>
      trx.from('shops').where('id', shop.id).update(approval)
    const missing = { code: '23514', constraint: 'shops_agreement_required' }
    await refused(assert, activate, missing, 'no agreement')
    await refused(
      assert,
      (trx) => trx.table('shops').insert({ ...shopValues(ownerId), ...approval }),
      missing,
      'inserted active'
    )
    await db.table('shop_agreements').insert({
      shop_id: shop.id,
      agreement_version: '2026-01-01',
      accepted_by_user_id: ownerId,
      ip_hash: randomBytes(32),
      request_id: randomUUID(),
    })
    await accepted(assert, activate, 'with the agreement')
    await refused(
      assert,
      (trx) => trx.from('shops').where('id', shop.id).update({ status: 'active' }),
      { code: '23514' },
      'active without its approval'
    )
  })
})
