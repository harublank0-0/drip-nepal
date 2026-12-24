import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import {
  accepted,
  guestOrderValues,
  insertGuestOrder,
  insertLocation,
  insertOrder,
  insertOrderLine,
  insertShop,
  insertShopOrder,
  insertUser,
  insertVariant,
  orderValues,
  phoneHash,
  refused,
  shippingAddress,
  shopOrderValues,
  type Row,
} from '#tests/support/schema_rows'

/*
 * T-ORD-109 (docs/10 §6.6, note 35): the OD-57 verification columns of
 * `orders` (docs/04a §11.1). `orders_verification_check` keeps the flag
 * consistent (INV-33), and `orders_guard` lets staff change the verification
 * columns while every snapshot column stays as placed (INV-08).
 *
 * Every expected refusal runs in its own savepoint and asserts the SQLSTATE
 * and, where PostgreSQL reports one, the constraint name.
 */
test.group('T-ORD-109 orders verification columns', () => {
  test('T-ORD-109 orders_verification_check refuses an inconsistent flag with 23514', async ({
    assert,
  }) => {
    await insertLocation()
    const customerUserId = await insertUser()

    // Each consistent state is accepted, so the refusals below are about the flag alone.
    const valid: Row[] = [
      {},
      {
        verification_status: 'verified',
        verification_method: 'phone_call',
        verified_at: db.raw('now()'),
      },
      { verification_status: 'review_required', verification_method: 'manual' },
      {
        verification_status: 'failed',
        verification_method: 'sms_otp',
        verification_notes: 'No answer on three calls.',
      },
    ]
    for (const values of valid) {
      await db.table('orders').insert(orderValues(customerUserId, values))
    }

    const cases: [string, Row][] = [
      [
        'verified_at without verified',
        {
          verification_status: 'review_required',
          verification_method: 'phone_call',
          verified_at: db.raw('now()'),
        },
      ],
      ['verified_at while pending', { verified_at: db.raw('now()') }],
      [
        'verified without verified_at',
        { verification_status: 'verified', verification_method: 'manual' },
      ],
      ['a method while pending', { verification_method: 'phone_call' }],
      [
        'no method after a check (verified)',
        { verification_status: 'verified', verified_at: db.raw('now()') },
      ],
      ['no method after a check (review_required)', { verification_status: 'review_required' }],
      ['no method after a check (failed)', { verification_status: 'failed' }],
      ['an unknown status', { verification_status: 'checked', verification_method: 'manual' }],
      ['an unknown method', { verification_status: 'failed', verification_method: 'email' }],
      ['a note over 500 characters', { verification_notes: 'x'.repeat(501) }],
    ]
    for (const [label, values] of cases) {
      await refused(
        assert,
        (trx) => trx.table('orders').insert(orderValues(customerUserId, values)),
        { code: '23514', constraint: 'orders_verification_check' },
        label
      )
    }
  })

  test('T-ORD-109 the verification columns pass orders_guard; snapshot columns give P0001', async ({
    assert,
  }) => {
    const order = await insertOrder()

    // Staff mark the order for review, then verify it: orders_guard lets both through.
    await db.from('orders').where('id', order.id).update({
      verification_status: 'review_required',
      verification_method: 'phone_call',
      verification_notes: 'Recipient asked to call back.',
    })
    await db
      .from('orders')
      .where('id', order.id)
      .update({
        verification_status: 'verified',
        verified_at: db.raw('now()'),
      })
    const row = await db.from('orders').where('id', order.id).firstOrFail()
    assert.equal(row.verification_status, 'verified')
    assert.equal(row.verification_method, 'phone_call')
    assert.isNotNull(row.verified_at)

    const cases: [string, Row][] = [
      ['the amounts as placed', { items_subtotal_minor: 90000, grand_total_minor: 100000 }],
      ['the payment method', { payment_method: 'esewa' }],
      ['the order number', { number: 'DN-ZZZZZZZ' }],
      ['the customer', { customer_user_id: await insertUser() }],
      ['the placement time', { placed_at: db.raw(`placed_at - interval '1 day'`) }],
    ]
    for (const [label, values] of cases) {
      await refused(
        assert,
        (trx) => trx.from('orders').where('id', order.id).update(values),
        { code: 'P0001', message: /on orders only .* may change/ },
        label
      )
    }
  })
})

/*
 * T-ORD-110 (docs/10 §6.6; R1-S part 4d-i, docs/04a §11.1, §11.2, docs/00
 * A-60): the columns, constraints and index that let a guest place a COD
 * order without an account, and the fee source of a shop order.
 *
 * - `orders.customer_user_id` is nullable; `contact_phone_hash` is the 32-byte
 *   blind index of the recipient phone. `orders_customer_check` needs an
 *   account, a phone hash, or the end-of-retention redaction (which nulls the
 *   recipient phone and the hash together).
 * - `orders_recipient_present_check` also applies to a guest without an email.
 * - `orders_guard` lets the redaction null `contact_phone_hash` and refuses
 *   every other snapshot column.
 * - `shop_orders.shipping_fee_source` has two values and no default, and is
 *   written at insert only.
 * - `orders_cod_open_phone_idx` serves the per-phone COD limit.
 */

// The `shipping_address` snapshot with each of `members` set to JSON null, as the redaction does.
const addressWithout = (...members: string[]) =>
  JSON.stringify({
    ...JSON.parse(shippingAddress()),
    ...Object.fromEntries(members.map((member) => [member, null])),
  })

// The members the retention redaction nulls (docs/04 §19.3): every personal member, keys kept.
const REDACTED_MEMBERS = [
  'recipient_name_enc',
  'recipient_phone_enc',
  'recipient_phone_last4',
  'area_tole_enc',
  'street_landmark_enc',
]

test.group('T-ORD-110 guest orders', () => {
  test('T-ORD-110 a guest order with a phone hash, a recipient and no email inserts', async ({
    assert,
  }) => {
    const guest = await insertGuestOrder()
    const row = await db.from('orders').where('id', guest.id).firstOrFail()
    assert.isNull(row.customer_user_id)
    assert.isNull(row.customer_email_snapshot)
    assert.isTrue(phoneHash().equals(row.contact_phone_hash))

    // The other states the new columns allow.
    const customerUserId = await insertUser()
    const valid: [string, Row][] = [
      [
        'a guest who also gave an email',
        guestOrderValues({ customer_email_snapshot: 'guest@example.com' }),
      ],
      [
        'a signed-in order with its recipient phone hash',
        orderValues(customerUserId, { contact_phone_hash: phoneHash(9) }),
      ],
      ['a signed-in order without a phone hash', orderValues(customerUserId)],
      [
        'an anonymised signed-in order (no email, no hash)',
        orderValues(customerUserId, { customer_email_snapshot: null }),
      ],
    ]
    for (const [label, values] of valid) {
      await accepted(assert, (trx) => trx.table('orders').insert(values), label)
    }
  })

  test('T-ORD-110 orders_customer_check refuses an order with neither an account nor a phone hash', async ({
    assert,
  }) => {
    await insertLocation()
    const cases: [string, Row][] = [
      ['no account, no hash, an email', orderValues(null)],
      ['no account, no hash, no email', orderValues(null, { customer_email_snapshot: null })],
    ]
    for (const [label, values] of cases) {
      await refused(
        assert,
        (trx) => trx.table('orders').insert(values),
        { code: '23514', constraint: 'orders_customer_check' },
        label
      )
    }
  })

  test('T-ORD-110 orders_contact_phone_hash_check refuses a hash that is not 32 bytes', async ({
    assert,
  }) => {
    await insertLocation()
    const customerUserId = await insertUser()
    const cases: [string, Row][] = [
      [
        'a 31-byte hash on a guest order',
        guestOrderValues({ contact_phone_hash: Buffer.alloc(31) }),
      ],
      [
        'a 33-byte hash on a guest order',
        guestOrderValues({ contact_phone_hash: Buffer.alloc(33) }),
      ],
      ['an empty hash on a guest order', guestOrderValues({ contact_phone_hash: Buffer.alloc(0) })],
      [
        'a 31-byte hash on a signed-in order',
        orderValues(customerUserId, { contact_phone_hash: Buffer.alloc(31) }),
      ],
    ]
    for (const [label, values] of cases) {
      await refused(
        assert,
        (trx) => trx.table('orders').insert(values),
        { code: '23514', constraint: 'orders_contact_phone_hash_check' },
        label
      )
    }
  })

  test('T-ORD-110 orders_recipient_present_check refuses a guest order without its recipient', async ({
    assert,
  }) => {
    await insertLocation()
    const cases: [string, Row][] = [
      [
        'a guest order without the recipient phone',
        guestOrderValues({ shipping_address: addressWithout('recipient_phone_enc') }),
      ],
      [
        'a guest order without the recipient name',
        guestOrderValues({ shipping_address: addressWithout('recipient_name_enc') }),
      ],
      [
        'a guest order with an email but without the recipient phone',
        guestOrderValues({
          customer_email_snapshot: 'guest@example.com',
          shipping_address: addressWithout('recipient_phone_enc'),
        }),
      ],
      [
        'an account order with a phone hash, no email and no recipient phone',
        orderValues(await insertUser(), {
          customer_email_snapshot: null,
          contact_phone_hash: phoneHash(),
          shipping_address: addressWithout('recipient_phone_enc'),
        }),
      ],
    ]
    for (const [label, values] of cases) {
      await refused(
        assert,
        (trx) => trx.table('orders').insert(values),
        { code: '23514', constraint: 'orders_recipient_present_check' },
        label
      )
    }
  })

  test('T-ORD-110 a guest order can have no return request and no support case, as returns and complaints are handled by hand in R1-S', async ({
    assert,
  }) => {
    const order = await insertGuestOrder()
    const shopId = await insertShop()
    const [shopOrder] = await db
      .table('shop_orders')
      .insert(shopOrderValues(order.id, shopId, `${order.number}-1`))
      .returning('id')
    const someone = await insertUser()
    // The composite key (order_id, requested_by_user_id) finds no order whose customer is that user.
    await refused(
      assert,
      (trx) =>
        trx.table('return_requests').insert({
          number: `RT-${order.number.slice(3)}`,
          order_id: order.id,
          shop_order_id: shopOrder.id,
          shop_id: shopId,
          requested_by_user_id: someone,
          reason_code: 'size_issue',
        }),
      { code: '23503', constraint: 'return_requests_customer_fkey' },
      'a return request for a guest order'
    )
    const caseRow = (customerUserId: string | null) => ({
      number: `SC-${order.number.slice(3)}`,
      category: 'other',
      subject: 'Parcel not received',
      due_at: db.raw(`now() + interval '15 days'`),
      order_id: order.id,
      customer_user_id: customerUserId,
    })
    await refused(
      assert,
      (trx) => trx.table('support_cases').insert(caseRow(null)),
      { code: '23514', constraint: 'support_cases_links_check' },
      'a support case about a guest order without a customer'
    )
    await refused(
      assert,
      (trx) => trx.table('support_cases').insert(caseRow(someone)),
      { code: '23503', constraint: 'support_cases_order_customer_fkey' },
      'a support case about a guest order naming some user'
    )
  })

  test('T-ORD-110 the retention redaction of a guest order passes orders_guard; other columns give P0001', async ({
    assert,
  }) => {
    const guest = await insertGuestOrder({ customer_email_snapshot: 'guest@example.com' })

    // The recipient phone is the guest's only identity, so the hash cannot go while it stays.
    await refused(
      assert,
      (trx) => trx.from('orders').where('id', guest.id).update({ contact_phone_hash: null }),
      { code: '23514', constraint: 'orders_customer_check' },
      'the hash nulled alone'
    )
    await refused(
      assert,
      (trx) =>
        trx
          .from('orders')
          .where('id', guest.id)
          .update({ customer_email_snapshot: null, contact_phone_hash: null }),
      { code: '23514', constraint: 'orders_customer_check' },
      'the email and the hash nulled, the recipient kept'
    )

    // The redaction: the personal members, the email and the hash, together.
    await db
      .from('orders')
      .where('id', guest.id)
      .update({
        shipping_address: addressWithout(...REDACTED_MEMBERS),
        customer_email_snapshot: null,
        contact_phone_hash: null,
      })
    const row = await db.from('orders').where('id', guest.id).firstOrFail()
    assert.isNull(row.customer_user_id)
    assert.isNull(row.customer_email_snapshot)
    assert.isNull(row.contact_phone_hash)
    assert.isNull(row.shipping_address.recipient_phone_enc)
    assert.isNull(row.shipping_address.recipient_name_enc)
    assert.equal(row.shipping_address.district_code, '306')

    // Every other column stays as placed, redacted or not.
    const cases: [string, Row][] = [
      ['the customer', { customer_user_id: await insertUser() }],
      ['the amounts as placed', { items_subtotal_minor: 90000, grand_total_minor: 100000 }],
      ['the payment method', { payment_method: 'esewa' }],
      ['the order number', { number: 'DN-ZZZZZZZ' }],
      ['the placement time', { placed_at: db.raw(`placed_at - interval '1 day'`) }],
    ]
    for (const [label, values] of cases) {
      await refused(
        assert,
        (trx) => trx.from('orders').where('id', guest.id).update(values),
        { code: 'P0001', message: /on orders only .* may change/ },
        label
      )
    }
  })

  test('T-ORD-110 shop_orders.shipping_fee_source takes two values and has no default', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    for (const source of ['courier_rate', 'zone_rate']) {
      const shopOrder = await insertShopOrder(shopId, { shipping_fee_source: source })
      const row = await db.from('shop_orders').where('id', shopOrder.id).firstOrFail()
      assert.equal(row.shipping_fee_source, source)
    }

    const order = await insertOrder()
    const values = (extra: Row) => shopOrderValues(order.id, shopId, `${order.number}-1`, extra)
    for (const source of ['flat_rate', '', 'Courier_Rate', 'ZONE_RATE']) {
      await refused(
        assert,
        (trx) => trx.table('shop_orders').insert(values({ shipping_fee_source: source })),
        { code: '23514', constraint: 'shop_orders_shipping_fee_source_check' },
        `the source '${source}'`
      )
    }

    // NOT NULL and no default: an insert that does not say where the fee came from fails.
    const withoutSource: Record<string, unknown> = { ...values({}) }
    delete withoutSource.shipping_fee_source
    await refused(
      assert,
      (trx) => trx.table('shop_orders').insert(withoutSource),
      { code: '23502', message: /shipping_fee_source/ },
      'an insert without the column'
    )
    await refused(
      assert,
      (trx) => trx.table('shop_orders').insert(values({ shipping_fee_source: null })),
      { code: '23502', message: /shipping_fee_source/ },
      'an explicit null'
    )
    const { rows } = await db.rawQuery(
      `SELECT is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'shop_orders'
          AND column_name = 'shipping_fee_source'`
    )
    assert.deepEqual(rows, [{ is_nullable: 'NO', column_default: null }])
  })

  test('T-ORD-110 shipping_fee_source is written at insert only: shop_orders_guard gives P0001', async ({
    assert,
  }) => {
    const shopOrder = await insertShopOrder(await insertShop(), {
      shipping_fee_source: 'zone_rate',
    })
    await refused(
      assert,
      (trx) =>
        trx
          .from('shop_orders')
          .where('id', shopOrder.id)
          .update({ shipping_fee_source: 'courier_rate' }),
      { code: 'P0001', message: /on shop_orders only .* may change/ },
      'a change of the fee source'
    )
  })

  test('T-ORD-110 orders_cod_open_phone_idx has its predicate and the account indexes stay', async ({
    assert,
  }) => {
    const { rows } = await db.rawQuery(
      `SELECT indexname, regexp_replace(indexdef, '\\s+', ' ', 'g') AS indexdef
         FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'orders'
          AND indexname IN ('orders_cod_open_phone_idx', 'orders_cod_open_idx',
                            'orders_id_customer_user_id_key')
        ORDER BY indexname`
    )
    const byName = Object.fromEntries(
      (rows as { indexname: string; indexdef: string }[]).map((row) => [
        row.indexname,
        row.indexdef,
      ])
    )
    assert.sameMembers(Object.keys(byName), [
      'orders_cod_open_phone_idx',
      'orders_cod_open_idx',
      'orders_id_customer_user_id_key',
    ])

    const phoneIndex = byName.orders_cod_open_phone_idx
    assert.match(phoneIndex, /USING btree \(contact_phone_hash\)/)
    assert.match(phoneIndex, /payment_method = 'cod'::text/)
    assert.match(phoneIndex, /status = ANY \(ARRAY\['placed'::text, 'in_progress'::text\]\)/)
    assert.match(phoneIndex, /contact_phone_hash IS NOT NULL/)

    // The account index and the foreign-key target are as before.
    assert.match(byName.orders_cod_open_idx, /USING btree \(customer_user_id\)/)
    assert.match(byName.orders_id_customer_user_id_key, /UNIQUE .*\(id, customer_user_id\)/)
  })
})

/*
 * T-ORD-115 (docs/04a §11.2, §11.3; 01 REG-07): the terms an order was placed
 * under, `shop_orders.return_policy_snapshot` and `order_items.warranty_snapshot`:
 * null for an order placed before the columns, else within the length of the
 * text they copy, and written at insert only.
 */
test.group('T-ORD-115 the terms kept with an order', () => {
  test('T-ORD-115 the terms may be missing, and are as long as the texts they copy at most', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const older = await insertShopOrder(shopId)
    await insertOrderLine(older)
    const row = await db.from('shop_orders').where('id', older.id).firstOrFail()
    assert.isNull(row.return_policy_snapshot)

    const longest = await insertShopOrder(shopId, { return_policy_snapshot: 'य'.repeat(5000) })
    await insertOrderLine(longest, { warranty_snapshot: 'य'.repeat(1000) })

    const order = await insertOrder()
    for (const text of ['', 'x'.repeat(5001)]) {
      await refused(
        assert,
        (trx) =>
          trx.table('shop_orders').insert(
            shopOrderValues(order.id, shopId, `${order.number}-1`, {
              return_policy_snapshot: text,
            })
          ),
        { code: '23514', constraint: 'shop_orders_return_policy_snapshot_check' },
        `return terms of ${text.length} characters`
      )
    }
    const line = await db.from('order_items').where('shop_order_id', longest.id).firstOrFail()
    const copy = Object.fromEntries(Object.entries(line).filter(([name]) => name !== 'id'))
    const { productId, variantId } = await insertVariant(shopId)
    for (const text of ['', 'x'.repeat(1001)]) {
      await refused(
        assert,
        (trx) =>
          trx.table('order_items').insert({
            ...copy,
            variant_id: variantId,
            product_id: productId,
            warranty_snapshot: text,
          }),
        { code: '23514', constraint: 'order_items_warranty_snapshot_check' },
        `a warranty of ${text.length} characters`
      )
    }
  })

  test('T-ORD-115 the terms are written at insert only: both guards give P0001', async ({
    assert,
  }) => {
    const shopOrder = await insertShopOrder(await insertShop(), {
      return_policy_snapshot: 'Return within 7 days.',
    })
    await insertOrderLine(shopOrder, { warranty_snapshot: 'No warranty' })
    await refused(
      assert,
      (trx) =>
        trx
          .from('shop_orders')
          .where('id', shopOrder.id)
          .update({ return_policy_snapshot: 'No returns' }),
      { code: 'P0001', message: /on shop_orders only .* may change/ },
      'a change of the return terms'
    )
    await refused(
      assert,
      (trx) =>
        trx
          .from('order_items')
          .where('shop_order_id', shopOrder.id)
          .update({ warranty_snapshot: 'Lifetime' }),
      { code: 'P0001', message: /on order_items only .* may change/ },
      'a change of the warranty'
    )
  })
})
